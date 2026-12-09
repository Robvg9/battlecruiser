\set ON_ERROR_STOP on
-- Disposable auth DB only. Minimal table shapes and synthetic rows; real LIVE RPC bodies below.
CREATE TABLE public.conversaciones(id uuid primary key,tipo text);
CREATE TABLE public.participantes_conversacion(conversacion_id uuid,usuario_id uuid,ultimo_leido_en timestamptz,primary key(conversacion_id,usuario_id));
CREATE TABLE public.mensajes(id uuid primary key,conversacion_id uuid,usuario_id uuid,usuario_nombre text,contenido text,estado text,creado_en timestamptz);
CREATE TABLE public.turnos(id uuid primary key,estado text,almacen_id uuid,apertura_real timestamptz,fecha date,usuario_nombre text,usuario_id uuid,actualizado_en timestamptz);
CREATE TABLE public.turno_sesiones(id uuid primary key,almacen_id uuid,estado text,bloque text,fecha date,numero_dia integer);
CREATE TABLE public.turno_tramos(id uuid primary key,turno_sesion_id uuid,turno_id uuid,usuario_id uuid,estado text,inicio_at timestamptz,created_at timestamptz);
CREATE TABLE public.cuadres(id uuid,turno_id uuid,estado text,dinero_esperado numeric,dinero_declarado numeric,diferencia numeric);
CREATE TABLE public.productos(id uuid primary key,nombre text,unidad text);
CREATE TABLE public.turno_jornada_cambios_precio(id uuid,turno_sesion_id uuid,producto_id uuid,precio_anterior numeric,precio_nuevo numeric,costo_anterior numeric,costo_nuevo numeric,unidades_vendidas_precio_anterior numeric,estado text,creado_en timestamptz,comentario text);
CREATE FUNCTION public.bc7_jornada_saldos_operativos(uuid) RETURNS TABLE(producto_id uuid,cantidad_actual numeric) LANGUAGE sql AS $$SELECT id,10::numeric FROM public.productos$$;
INSERT INTO public.conversaciones VALUES ('60000000-0000-4000-8000-000000000001','PRIVADA'),('60000000-0000-4000-8000-000000000002','GENERAL'),('60000000-0000-4000-8000-000000000003','PRIVADA');
INSERT INTO public.participantes_conversacion(conversacion_id,usuario_id) SELECT '60000000-0000-4000-8000-000000000001',id FROM public.usuarios;
INSERT INTO public.mensajes VALUES(gen_random_uuid(),'60000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','QA','synthetic','ENVIADO',now());
INSERT INTO public.permisos SELECT id,'comunicacion','ver',nombre='owner' FROM public.roles;
INSERT INTO public.productos VALUES('60000000-0000-4000-8000-000000000004','QA','u');
DO $$DECLARE u record; t uuid; s uuid; BEGIN
 FOR u IN SELECT id FROM public.usuarios LOOP
  t:=gen_random_uuid(); s:=gen_random_uuid();
  INSERT INTO public.turnos VALUES(t,'ABIERTO','30000000-0000-4000-8000-000000000001',now(),current_date,'QA',u.id,now());
  INSERT INTO public.turno_sesiones VALUES(s,'30000000-0000-4000-8000-000000000001','EN_CURSO','JORNADA',current_date,1);
  INSERT INTO public.turno_tramos VALUES(gen_random_uuid(),s,t,u.id,'ACTIVO',now(),now());
  INSERT INTO public.turno_jornada_cambios_precio VALUES(gen_random_uuid(),s,'60000000-0000-4000-8000-000000000004',10,20,5,6,0,'PENDIENTE_CONTEO',now(),'QA');
 END LOOP;
END$$;
-- LIVE pre-patch MD5 4978603fba38777669897df554a146fb
CREATE OR REPLACE FUNCTION public._es_participante(p_conversacion_id uuid, p_usuario_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ DECLARE tipo text; BEGIN SELECT c.tipo INTO tipo FROM public.conversaciones c WHERE c.id=p_conversacion_id; IF tipo IS NULL THEN RETURN false; END IF; IF tipo='GENERAL' THEN RETURN public.tiene_permiso('comunicacion','ver'); END IF; RETURN EXISTS(SELECT 1 FROM public.participantes_conversacion pc WHERE pc.conversacion_id=p_conversacion_id AND pc.usuario_id=p_usuario_id); END; $function$;

-- LIVE pre-patch MD5 571ff43d9da380ee6254d90b9b9197f9
CREATE OR REPLACE FUNCTION public.bc7_mis_cambios_precio_pendientes()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'sesion_id',s.id,
    'fecha',s.fecha,
    'almacen_id',s.almacen_id,
    'cambios',pending.rows
  ) ORDER BY s.fecha,s.numero_dia),'[]'::jsonb)
  FROM public.turno_sesiones s
  JOIN public.turno_tramos tr
    ON tr.turno_sesion_id=s.id
   AND tr.usuario_id=auth.uid()
   AND tr.estado='ACTIVO'
  JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object(
      'id',c.id,
      'producto_id',c.producto_id,
      'nombre',p.nombre,
      'unidad',p.unidad,
      'precio_anterior',c.precio_anterior,
      'precio_nuevo',c.precio_nuevo,
      'costo_anterior',c.costo_anterior,
      'costo_nuevo',c.costo_nuevo,
      'stock_sistema',coalesce((
        SELECT balance.cantidad_actual
        FROM public.bc7_jornada_saldos_operativos(s.id) balance
        WHERE balance.producto_id=c.producto_id
      ),0),
      'unidades_vendidas_precio_anterior_previas',coalesce((
        SELECT sum(previous_change.unidades_vendidas_precio_anterior)
        FROM public.turno_jornada_cambios_precio previous_change
        WHERE previous_change.turno_sesion_id=s.id
          AND previous_change.producto_id=c.producto_id
          AND previous_change.estado='APLICADO'
      ),0),
      'creado_en',c.creado_en,
      'comentario',c.comentario
    ) ORDER BY p.nombre,c.creado_en) rows
    FROM public.turno_jornada_cambios_precio c
    JOIN public.productos p ON p.id=c.producto_id
    WHERE c.turno_sesion_id=s.id AND c.estado='PENDIENTE_CONTEO'
  ) pending ON pending.rows IS NOT NULL
  WHERE auth.uid() IS NOT NULL
    AND s.bloque='JORNADA' AND s.estado='EN_CURSO'
    AND tr.usuario_id=auth.uid() AND tr.estado='ACTIVO';
$function$;

-- LIVE pre-patch MD5 3c8718c5e969104743e398ad3b8298d5
CREATE OR REPLACE FUNCTION public.listar_mensajes_conversacion(p_conversacion_id uuid, p_limite integer DEFAULT 100, p_offset integer DEFAULT 0)
 RETURNS TABLE(id uuid, usuario_id uuid, usuario_nombre text, contenido text, estado text, creado_en timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ DECLARE uid uuid:=auth.uid(); BEGIN IF uid IS NULL OR NOT public._es_participante(p_conversacion_id,uid) THEN RAISE EXCEPTION 'No tenés acceso a esta conversación.' USING ERRCODE='42501'; END IF; IF p_limite IS NULL OR p_limite>500 OR p_limite<1 THEN p_limite:=100; END IF; IF p_offset IS NULL OR p_offset<0 THEN p_offset:=0; END IF; RETURN QUERY SELECT m.id,m.usuario_id,m.usuario_nombre,m.contenido,m.estado,m.creado_en FROM public.mensajes m WHERE m.conversacion_id=p_conversacion_id ORDER BY m.creado_en ASC LIMIT p_limite OFFSET p_offset; END; $function$;

-- LIVE pre-patch MD5 dd6a88bd0fa5c5c1cafe93738c4437e7
CREATE OR REPLACE FUNCTION public.marcar_conversacion_leida(p_conversacion_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ DECLARE uid uuid:=auth.uid(); BEGIN IF uid IS NULL OR NOT public._es_participante(p_conversacion_id,uid) THEN RAISE EXCEPTION 'No tenés acceso a esta conversación.' USING ERRCODE='42501'; END IF; INSERT INTO public.participantes_conversacion(conversacion_id,usuario_id,ultimo_leido_en) VALUES(p_conversacion_id,uid,now()) ON CONFLICT(conversacion_id,usuario_id) DO UPDATE SET ultimo_leido_en=now(); END; $function$;

-- LIVE pre-patch MD5 994bed510684ae035668366b3c813618
CREATE OR REPLACE FUNCTION public.turno_actual_usuario()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_turno_id public.turnos.id%type;
  v_estado public.turnos.estado%type;
  v_almacen_id public.turnos.almacen_id%type;
  v_apertura_real public.turnos.apertura_real%type;
  v_turno_fecha public.turnos.fecha%type;
  v_usuario_nombre public.turnos.usuario_nombre%type;
  v_turno_sesion_id public.turno_sesiones.id%type;
  v_tramo_id public.turno_tramos.id%type;
  v_numero_dia public.turno_sesiones.numero_dia%type;
  v_bloque public.turno_sesiones.bloque%type;
  v_c jsonb;
  v_hay_tramo boolean := false;
begin
  if v_uid is null then
    raise exception 'No hay sesión activa.';
  end if;

  -- Fuente de verdad moderna: solo el tramo ACTIVO del usuario en una sesión EN_CURSO.
  -- Se usan variables escalares tipadas para que el caso "sin filas" nunca consulte
  -- un RECORD no asignado.
  select trm.id,
         trm.turno_sesion_id,
         trm.turno_id,
         ts.numero_dia,
         ts.bloque,
         ts.fecha
    into v_tramo_id,
         v_turno_sesion_id,
         v_turno_id,
         v_numero_dia,
         v_bloque,
         v_turno_fecha
    from public.turno_tramos trm
    join public.turno_sesiones ts on ts.id = trm.turno_sesion_id
   where trm.usuario_id = v_uid
     and trm.estado = 'ACTIVO'
     and ts.estado = 'EN_CURSO'
   order by trm.inicio_at desc nulls last, trm.created_at desc nulls last
   limit 1;

  v_hay_tramo := found;

  if v_hay_tramo then
    select t.id,
           t.estado,
           t.almacen_id,
           t.apertura_real,
           t.fecha,
           t.usuario_nombre
      into v_turno_id,
           v_estado,
           v_almacen_id,
           v_apertura_real,
           v_turno_fecha,
           v_usuario_nombre
      from public.turnos t
     where t.id = v_turno_id
       and t.estado = 'ABIERTO'
     limit 1;
  end if;

  -- Compatibilidad legacy: si no hay turno moderno utilizable, conservar el comportamiento anterior.
  if v_estado is null then
    v_tramo_id := null;
    v_turno_sesion_id := null;
    v_numero_dia := null;
    v_bloque := null;
    select t.id,
           t.estado,
           t.almacen_id,
           t.apertura_real,
           t.fecha,
           t.usuario_nombre
      into v_turno_id,
           v_estado,
           v_almacen_id,
           v_apertura_real,
           v_turno_fecha,
           v_usuario_nombre
      from public.turnos t
     where t.usuario_id = v_uid
       and t.estado = 'ABIERTO'
     order by t.apertura_real desc nulls last, t.actualizado_en desc nulls last
     limit 1;
  end if;

  if v_turno_id is null or v_estado is null then
    return null;
  end if;

  select jsonb_build_object(
    'id', cu.id,
    'estado', cu.estado,
    'dinero_esperado', cu.dinero_esperado,
    'dinero_declarado', cu.dinero_declarado,
    'diferencia', cu.diferencia
  ) into v_c
  from public.cuadres cu
  where cu.turno_id = v_turno_id
  limit 1;

  return jsonb_build_object(
    'id', v_turno_id,
    'estado', v_estado,
    'almacen_id', v_almacen_id,
    'apertura_real', v_apertura_real,
    'fecha', v_turno_fecha,
    'usuario_nombre', coalesce(v_usuario_nombre, ''),
    'cuadre', v_c,
    'turno_sesion_id', v_turno_sesion_id,
    'tramo_id', v_tramo_id,
    'numero_dia', v_numero_dia,
    'bloque', v_bloque
  );
end;
$function$;
REVOKE EXECUTE ON FUNCTION public._es_participante(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public._es_participante(uuid,uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.bc7_mis_cambios_precio_pendientes() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bc7_mis_cambios_precio_pendientes() TO service_role,authenticated;
REVOKE EXECUTE ON FUNCTION public.listar_mensajes_conversacion(uuid,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.listar_mensajes_conversacion(uuid,integer,integer) TO service_role,authenticated;
REVOKE EXECUTE ON FUNCTION public.marcar_conversacion_leida(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.marcar_conversacion_leida(uuid) TO service_role,authenticated;
REVOKE EXECUTE ON FUNCTION public.turno_actual_usuario() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.turno_actual_usuario() TO service_role,authenticated;
