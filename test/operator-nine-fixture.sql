-- Independent disposable PostgreSQL fixture. No real accounts or data.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE SCHEMA auth;
CREATE SCHEMA private;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
CREATE FUNCTION public.tiene_permiso(text,text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce(current_setting('test.admin',true),'')='yes' OR ($1='productos' AND $2='crear' AND current_setting('test.buy',true)='yes') $$;
CREATE TABLE public.usuarios(id uuid PRIMARY KEY,nombre text);
CREATE TABLE public.almacenes(id uuid PRIMARY KEY,nombre text,tipo text);
CREATE TABLE public.productos(id uuid PRIMARY KEY,nombre text,activo boolean,archivado_at timestamptz,archivado_por uuid,motivo_archivo text,inventario_mixto boolean DEFAULT false,producto_padre_id uuid);
CREATE TABLE public.productos_archivo_historial(id uuid DEFAULT gen_random_uuid(),producto_id uuid,accion text,motivo text,actor_id uuid);
CREATE TABLE public.compras(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),almacen_id uuid,proveedor text,fecha timestamptz,usuario_id uuid,usuario_nombre text,total numeric,idempotency_key uuid UNIQUE);
CREATE TABLE public.lotes_compra(id uuid DEFAULT gen_random_uuid(),producto_id uuid,almacen_id uuid,cantidad_inicial numeric,cantidad_restante numeric,costo_unitario numeric,fecha_compra timestamptz,origen text,usuario_id uuid,compra_id uuid);
CREATE TABLE public.stock(producto_id uuid,almacen_id uuid,cantidad numeric,minimo numeric,updated_at timestamptz,PRIMARY KEY(producto_id,almacen_id));
CREATE TABLE private.operaciones_idempotencia(idempotency_key uuid PRIMARY KEY,usuario_id uuid,tipo_operacion text,payload_hash text,resultado_id uuid);
CREATE TABLE public.presentaciones(id uuid PRIMARY KEY,activo boolean);
CREATE TABLE public.producto_presentaciones(producto_id uuid,presentacion_id uuid,activo boolean,factor numeric);
CREATE TABLE public.turnos(id uuid PRIMARY KEY,estado text,estado_maestro text,fecha date,cierre_real timestamptz,dias_turno int,actualizado_en timestamptz);
CREATE TABLE public.turno_jornada_programacion(id uuid PRIMARY KEY,turno_id uuid,almacen_id uuid,numero_dia int,fecha date,fecha_fin date,trabaja boolean,responsable_id uuid,hora_fin_prevista time,zona_horaria text,estado text,actualizado_en timestamptz,actualizado_por uuid);
CREATE TABLE public.turno_sesiones(id uuid PRIMARY KEY,turno_id uuid,almacen_id uuid,numero_dia int,bloque text,fecha date,estado text,jornada_programacion_id uuid,cierre_forzado boolean DEFAULT false,cierre_operativo_at timestamptz,corte_operativo_at timestamptz,cierre_operativo_origen text,cierre_operativo_por uuid,cierre_operativo_motivo text,updated_at timestamptz);
CREATE TABLE public.turno_asignaciones(turno_sesion_id uuid,usuario_id uuid,retirado_at timestamptz);
CREATE TABLE public.turno_tramos(id uuid PRIMARY KEY,turno_sesion_id uuid,turno_id uuid,usuario_id uuid,estado text,inicio_at timestamptz,fin_at timestamptz);
CREATE UNIQUE INDEX one_active_tranche ON public.turno_tramos(turno_sesion_id) WHERE estado='ACTIVO';
CREATE TABLE public.turno_jornada_inventario_cortes(turno_sesion_id uuid,tipo text,estado text);
CREATE TABLE public.turno_declaraciones(turno_sesion_id uuid);
CREATE TABLE public.turno_jornada_conteos_caja(turno_sesion_id uuid);
CREATE TABLE public.bc_nomina_salarios(turno_id uuid,snapshot jsonb);
CREATE TABLE public.turno_jornada_inventario_entregas(origen_sesion_id uuid,destino_sesion_id uuid,almacen_id uuid,fecha_destino date,estado text);
CREATE TABLE public.turno_jornada_confirmaciones(turno_sesion_id uuid,gastos_completado boolean,reinversiones_completado boolean,bajas_completado boolean);
CREATE TABLE public.turno_jornada_reprogramacion_idempotencia(actor_user_id uuid,idempotency_key uuid,turno_id uuid,payload jsonb,resultado jsonb,PRIMARY KEY(actor_user_id,idempotency_key));
CREATE TABLE public.turno_jornada_eventos(almacen_id uuid,programacion_id uuid,actor_user_id uuid,tipo text,motivo text,estado_antes jsonb,estado_despues jsonb);
CREATE TABLE public.turno_eventos(turno_id uuid,actor_user_id uuid,tipo text,payload jsonb);
CREATE OR REPLACE FUNCTION public.bc5_guard_jornada_assignment_conflicts()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_fin date:=coalesce(NEW.fecha_fin,NEW.fecha);
  v_dia date;
BEGIN
  IF NEW.estado='PROGRAMADA' AND NEW.trabaja AND NEW.responsable_id IS NOT NULL THEN
    FOR v_dia IN
      SELECT dia::date FROM generate_series(NEW.fecha::timestamp,v_fin::timestamp,interval '1 day') AS dias(dia)
    LOOP
      PERFORM pg_advisory_xact_lock(hashtextextended('bc5-responsable:'||NEW.responsable_id::text||':'||v_dia::text,0));
      PERFORM pg_advisory_xact_lock(hashtextextended('bc5-almacen:'||NEW.almacen_id::text||':'||v_dia::text,0));
    END LOOP;
    IF EXISTS (
      SELECT 1 FROM public.turno_jornada_programacion p
      WHERE p.id IS DISTINCT FROM NEW.id AND p.responsable_id=NEW.responsable_id
        AND p.fecha<=v_fin AND coalesce(p.fecha_fin,p.fecha)>=NEW.fecha
        AND p.estado='PROGRAMADA' AND p.trabaja
    ) THEN
      RAISE EXCEPTION 'La persona ya tiene otra jornada programada que se solapa con este período.' USING ERRCODE='23505';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.turno_jornada_programacion p
      WHERE p.id IS DISTINCT FROM NEW.id AND p.almacen_id=NEW.almacen_id
        AND p.fecha<=v_fin AND coalesce(p.fecha_fin,p.fecha)>=NEW.fecha
        AND p.estado='PROGRAMADA' AND p.trabaja
    ) THEN
      RAISE EXCEPTION 'El almacén ya tiene otra jornada programada que se solapa con este período.' USING ERRCODE='23505';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.turno_sesiones s
      JOIN public.turno_asignaciones a ON a.turno_sesion_id=s.id
      JOIN public.turnos t ON t.id=s.turno_id
      WHERE s.fecha BETWEEN NEW.fecha AND v_fin
        AND s.jornada_programacion_id IS NULL
        AND s.estado NOT IN ('COMPLETADA','CANCELADA')
        AND a.usuario_id=NEW.responsable_id AND a.retirado_at IS NULL
        AND coalesce(t.estado_maestro,t.estado) NOT IN ('CERRADO','CANCELADO')
    ) THEN
      RAISE EXCEPTION 'La persona tiene una asignación legacy pendiente dentro del período; reconcíliela primero.' USING ERRCODE='23505';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.bc7_guard_jornada_inventory()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NEW.bloque='JORNADA' AND NEW.jornada_programacion_id IS NOT NULL
     AND OLD.estado IS DISTINCT FROM NEW.estado THEN
    IF NEW.estado='EN_CURSO' AND OLD.estado IN ('PENDIENTE','PROGRAMADA') THEN
      IF NOT EXISTS (
        SELECT 1 FROM public.turno_jornada_inventario_cortes c
        WHERE c.turno_sesion_id=NEW.id AND c.tipo='INICIAL' AND c.estado='CONFIRMADO'
      ) THEN
        RAISE EXCEPTION 'Antes de abrir la jornada debes confirmar el inventario inicial.' USING ERRCODE='23514';
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.turno_jornada_inventario_entregas e
        WHERE (e.destino_sesion_id=NEW.id OR (e.destino_sesion_id IS NULL
          AND e.almacen_id=NEW.almacen_id AND e.fecha_destino=NEW.fecha
          AND e.estado='PENDIENTE_PROGRAMACION')) AND e.estado<>'ACEPTADA'
      ) THEN
        RAISE EXCEPTION 'La entrega de inventario tiene una diferencia o recepción pendiente de decisión del dueño.' USING ERRCODE='23514';
      END IF;
    ELSIF NEW.estado='COMPLETADA' AND OLD.estado='EN_CURSO' THEN
      IF NEW.cierre_forzado IS TRUE
         AND auth.uid() IS NOT NULL
         AND public.bc_actor_is_admin()
         AND EXISTS (
           SELECT 1 FROM public.turno_eventos e
           WHERE e.turno_id=NEW.turno_id
             AND e.actor_user_id=auth.uid()
             AND e.tipo='TURNO_CIERRE_FORZADO_ADMIN'
             AND e.payload->>'cierre_jornada_forzado_sin_conteo_final'='true'
             AND coalesce(e.payload->'sesiones_en_curso_ids','[]'::jsonb) ? NEW.id::text
         ) THEN
        NULL;
      ELSIF NOT EXISTS (
        SELECT 1 FROM public.turno_jornada_inventario_cortes c
        WHERE c.turno_sesion_id=NEW.id AND c.tipo='FINAL' AND c.estado='CONFIRMADO'
      ) THEN
        RAISE EXCEPTION 'Antes de cerrar la jornada debes confirmar el inventario final.' USING ERRCODE='23514';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.bc_actor_is_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT public.tiene_permiso('turnos','editar_any')
      OR public.tiene_permiso('ciclos','editar_any');
$function$;

CREATE OR REPLACE FUNCTION private.bc_apply_stock_purchase_increment(p_producto_id uuid, p_almacen_id uuid, p_cantidad numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_producto_id IS NULL OR p_almacen_id IS NULL OR
     p_cantidad IS NULL OR p_cantidad <= 0 THEN
    RAISE EXCEPTION 'Datos inválidos para aumentar existencias mediante compra.';
  END IF;

  PERFORM set_config('app.bc_purchase_stock_write','on',true);
  INSERT INTO public.stock(producto_id,almacen_id,cantidad,minimo)
  VALUES(p_producto_id,p_almacen_id,p_cantidad,0)
  ON CONFLICT(producto_id,almacen_id)
  DO UPDATE SET
    cantidad=public.stock.cantidad+EXCLUDED.cantidad,
    updated_at=now();
  PERFORM set_config('app.bc_purchase_stock_write','off',true);
END;
$function$;

CREATE OR REPLACE FUNCTION public.bc_producto_restaurar(p_producto_id uuid, p_motivo text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_producto public.productos; v_motivo text:=nullif(left(btrim(coalesce(p_motivo,'')),500),'');
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Debes iniciar sesión.' USING ERRCODE='42501'; END IF;
  IF NOT public.tiene_permiso('productos','editar') THEN RAISE EXCEPTION 'Sin permiso para restaurar productos.' USING ERRCODE='42501'; END IF;
  IF v_motivo IS NULL OR length(v_motivo)<5 THEN RAISE EXCEPTION 'Escribe un motivo de al menos 5 caracteres.' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_producto FROM public.productos WHERE id=p_producto_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Producto no encontrado.' USING ERRCODE='P0002'; END IF;
  IF v_producto.archivado_at IS NULL THEN RETURN v_producto.id; END IF;
  UPDATE public.productos SET activo=true,archivado_at=NULL,archivado_por=NULL,motivo_archivo=NULL WHERE id=v_producto.id;
  INSERT INTO public.productos_archivo_historial(producto_id,accion,motivo,actor_id) VALUES(v_producto.id,'RESTAURADO',v_motivo,auth.uid());
  RETURN v_producto.id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.obtener_conversion_presentacion(p_producto_id uuid, p_presentacion_id uuid, p_cantidad numeric)
 RETURNS TABLE(factor numeric, unidades_base numeric)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_producto_existe boolean;
  v_presentacion_activa boolean;
  v_presentacion_existe boolean;
  v_factor numeric;
begin
  -- Validar cantidad
  if p_cantidad is null or p_cantidad <= 0 then
    raise exception 'cantidad debe ser mayor que cero' using errcode = '22023';
  end if;

  if p_cantidad <> trunc(p_cantidad) then
    raise exception 'cantidad debe ser un numero entero para presentaciones comerciales' using errcode = '22023';
  end if;

  -- Validar producto
  select exists(select 1 from public.productos p where p.id = p_producto_id)
    into v_producto_existe;

  if not v_producto_existe then
    raise exception 'producto inexistente' using errcode = 'P0002';
  end if;

  -- Validar presentacion
  select pr.activo into v_presentacion_activa
  from public.presentaciones pr
  where pr.id = p_presentacion_id;

  if not found then
    raise exception 'presentacion inexistente' using errcode = 'P0002';
  end if;

  if not v_presentacion_activa then
    raise exception 'presentacion inactiva' using errcode = '22023';
  end if;

  -- Validar asociacion producto-presentacion activa
  select pp.factor into v_factor
  from public.producto_presentaciones pp
  where pp.producto_id = p_producto_id
    and pp.presentacion_id = p_presentacion_id
    and pp.activo = true;

  if not found then
    raise exception 'asociacion producto-presentacion inexistente o inactiva' using errcode = 'P0002';
  end if;

  if v_factor is null or v_factor <= 0 then
    raise exception 'factor de conversion invalido' using errcode = '22023';
  end if;

  return query select v_factor as factor, (p_cantidad * v_factor) as unidades_base;
end;
$function$;

CREATE OR REPLACE FUNCTION private.reclamar_idempotencia(p_idempotency_key uuid, p_usuario_id uuid, p_tipo_operacion text, p_payload jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_hash text;
  v_existente private.operaciones_idempotencia%rowtype;
begin
  if p_idempotency_key is null then
    return null;
  end if;
  if p_usuario_id is null then
    raise exception 'No se puede usar idempotencia sin usuario autenticado';
  end if;

  v_hash := md5(coalesce(p_payload, '{}'::jsonb)::text);

  insert into private.operaciones_idempotencia (idempotency_key, usuario_id, tipo_operacion, payload_hash)
  values (p_idempotency_key, p_usuario_id, p_tipo_operacion, v_hash)
  on conflict (idempotency_key) do nothing;

  select * into v_existente
  from private.operaciones_idempotencia
  where idempotency_key = p_idempotency_key;

  if v_existente.usuario_id <> p_usuario_id then
    raise exception 'La clave de idempotencia ya pertenece a otro usuario';
  end if;

  if v_existente.tipo_operacion <> p_tipo_operacion or v_existente.payload_hash <> v_hash then
    raise exception 'La clave de idempotencia fue reutilizada con una operación diferente';
  end if;

  return v_existente.resultado_id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.validar_producto_activo_en_mutacion()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_activo boolean;
BEGIN
  IF auth.uid() IS NULL THEN RETURN NEW; END IF;
  SELECT p.activo INTO v_activo FROM public.productos p WHERE p.id = NEW.producto_id;
  IF v_activo IS DISTINCT FROM true THEN RAISE EXCEPTION 'El producto está inactivo o no existe.' USING ERRCODE = 'P0001'; END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER validate_product BEFORE INSERT ON public.lotes_compra FOR EACH ROW EXECUTE FUNCTION public.validar_producto_activo_en_mutacion();
CREATE TRIGGER no_overlap BEFORE INSERT OR UPDATE OF almacen_id,fecha,fecha_fin,trabaja,responsable_id,estado ON public.turno_jornada_programacion FOR EACH ROW EXECUTE FUNCTION public.bc5_guard_jornada_assignment_conflicts();
CREATE TRIGGER guard_inventory BEFORE UPDATE OF estado ON public.turno_sesiones FOR EACH ROW EXECUTE FUNCTION public.bc7_guard_jornada_inventory();
