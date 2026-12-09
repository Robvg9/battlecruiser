-- Disposable-only compatibility fixture for legacy routines absent from the reduced Step 7 schema.
-- Exact pre-patch LIVE source, 2026-12-09. Do not apply to production.
-- The real legacy routine declares this LIVE composite type. Only mirror its shape in the disposable database.
CREATE TABLE IF NOT EXISTS public.turno_configuracion (
 id boolean,
 duracion_fija_habilitada boolean,
 dias_fijos integer,
 actualizado_por uuid,
 actualizado_en timestamptz
);
SET check_function_bodies=off;
DO $qa$
BEGIN
 IF to_regprocedure('public.bc_cerrar_turno_sesion(uuid)') IS NULL THEN
 EXECUTE $legacy0$CREATE OR REPLACE FUNCTION public.bc_cerrar_turno_sesion(p_turno_sesion_id uuid)
 RETURNS turno_sesiones
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sesion public.turno_sesiones;
  v_tramo public.turno_tramos;
  v_declarado integer;
  v_result public.turno_sesiones;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'No hay sesión activa.' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_sesion
  FROM public.turno_sesiones
  WHERE id=p_turno_sesion_id
  FOR UPDATE;

  IF v_sesion.id IS NULL THEN
    RAISE EXCEPTION 'Sesión no encontrada.';
  END IF;
  IF v_sesion.bloque='JORNADA' THEN
    RAISE EXCEPTION 'Las jornadas deben cerrarse mediante bc5_cerrar_jornada para validar inventario, dinero y liquidación.'
      USING ERRCODE='42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.turno_asignaciones a
    WHERE a.turno_sesion_id=v_sesion.id
      AND a.usuario_id=auth.uid()
      AND a.retirado_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Solo una persona asignada a esta sesión puede cerrarla.';
  END IF;
  IF v_sesion.estado<>'EN_CURSO' THEN
    RAISE EXCEPTION 'La sesión no está en curso.';
  END IF;

  SELECT * INTO v_tramo
  FROM public.turno_tramos
  WHERE turno_sesion_id=v_sesion.id
    AND estado='ACTIVO'
  ORDER BY inicio_at DESC NULLS LAST, created_at DESC NULLS LAST
  LIMIT 1
  FOR UPDATE;

  IF v_tramo.id IS NULL THEN
    RAISE EXCEPTION 'La sesión EN_CURSO no tiene un tramo activo.';
  END IF;

  SELECT count(DISTINCT d.turno_tramo_id)
    INTO v_declarado
  FROM public.turno_declaraciones d
  WHERE d.turno_sesion_id=v_sesion.id;

  IF v_declarado=0 THEN
    RAISE EXCEPTION 'No se puede cerrar: el tramo debe declarar el dinero entregado.';
  END IF;

  UPDATE public.turno_tramos
  SET estado='COMPLETADO',fin_at=now()
  WHERE id=v_tramo.id;

  UPDATE public.turno_sesiones
  SET estado='COMPLETADA',updated_at=now()
  WHERE id=v_sesion.id
  RETURNING * INTO v_result;

  UPDATE public.turnos
  SET estado='CERRADO',cierre_real=now(),actualizado_en=now()
  WHERE id=v_sesion.turno_id AND estado='ABIERTO';

  INSERT INTO public.turno_eventos(turno_id,turno_sesion_id,turno_tramo_id,actor_user_id,tipo)
  VALUES(v_sesion.turno_id,v_sesion.id,v_tramo.id,auth.uid(),'SESION_CERRADA');

  RETURN v_result;
END;
$function$$legacy0$;
 EXECUTE 'REVOKE EXECUTE ON FUNCTION public.bc_cerrar_turno_sesion(uuid) FROM PUBLIC,anon';
 EXECUTE 'GRANT EXECUTE ON FUNCTION public.bc_cerrar_turno_sesion(uuid) TO authenticated,service_role';
 END IF;
 IF to_regprocedure('public.bc_crear_sucesor_turno(uuid,integer)') IS NULL THEN
 EXECUTE $legacy1$CREATE OR REPLACE FUNCTION public.bc_crear_sucesor_turno(p_turno_anterior_id uuid, p_dias integer DEFAULT NULL::integer)
 RETURNS turnos
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare a public.turnos; n public.turnos; cfg public.turno_configuracion; dias integer; receptor uuid; i integer; d date;
begin
  if auth.uid() is null then raise exception 'Usuario no autenticado.' using errcode='42501'; end if;
  select * into a from public.turnos where id=p_turno_anterior_id for update;
  if a.id is null then raise exception 'Turno anterior no encontrado'; end if;
  if exists(select 1 from public.turno_sucesiones s where s.turno_anterior_id=a.id and s.turno_siguiente_id is not null) then raise exception 'El Turno sucesor ya fue creado'; end if;
  if not exists(select 1 from public.turno_sesiones s where s.turno_id=a.id) then raise exception 'El Turno no tiene sesiones'; end if;
  if exists(select 1 from public.turno_sesiones s where s.turno_id=a.id and s.estado not in ('COMPLETADA','CANCELADA')) then raise exception 'Todas las sesiones deben estar completadas o canceladas antes de crear el sucesor'; end if;
  select s.recibido_por into receptor from public.turno_sucesiones s where s.turno_anterior_id=a.id and s.estado in ('CREADO','PENDIENTE_CREACION') order by s.creado_at desc limit 1;
  if receptor is null then raise exception 'No existe receptor autorizado'; end if;
  if not public.bc_actor_is_admin() and receptor<>auth.uid() then raise exception 'Solo el receptor autorizado puede crear el Turno sucesor'; end if;
  select * into cfg from public.turno_configuracion where id=true;
  if cfg.duracion_fija_habilitada then dias:=cfg.dias_fijos; if p_dias is not null and p_dias<>dias then raise exception 'La duración está fijada en % días',dias; end if; else dias:=p_dias; end if;
  if dias is null or dias not between 1 and 31 then raise exception 'El sucesor debe indicar entre 1 y 31 días'; end if;
  insert into public.turnos(usuario_id,usuario_nombre,almacen_id,fecha,estado,creado_por,created_by,estado_maestro,dias_turno) values(receptor,null,a.almacen_id,current_date,'PROGRAMADO',receptor,receptor,'PROGRAMADO',dias) returning * into n;
  for i in 1..dias loop d:=current_date+(i-1); insert into public.turno_sesiones(turno_id,almacen_id,numero_dia,bloque,fecha) values(n.id,n.almacen_id,i,'MANANA',d),(n.id,n.almacen_id,i,'TARDE',d); end loop;
  insert into public.turno_sucesiones(turno_anterior_id,entrega_id,almacen_id,recibido_por,turno_siguiente_id,estado,creado_por)
  select a.id,e.id,a.almacen_id,receptor,n.id,'CREADO',auth.uid() from public.turno_entregas_inventario e where e.turno_id=a.id and e.recibido_por=receptor order by e.recibido_at desc limit 1;
  insert into public.turno_eventos(turno_id,actor_user_id,tipo,payload) values(n.id,receptor,'TURNO_SUcesor_CREADO',jsonb_build_object('turno_anterior_id',a.id,'dias',dias,'duracion_fija',cfg.duracion_fija_habilitada));
  return n;
end;
$function$$legacy1$;
 EXECUTE 'REVOKE EXECUTE ON FUNCTION public.bc_crear_sucesor_turno(uuid,integer) FROM PUBLIC,anon';
 EXECUTE 'GRANT EXECUTE ON FUNCTION public.bc_crear_sucesor_turno(uuid,integer) TO authenticated,service_role';
 END IF;
 IF to_regprocedure('public.bc_declarar_dinero(uuid,numeric)') IS NULL THEN
 EXECUTE $legacy2$CREATE OR REPLACE FUNCTION public.bc_declarar_dinero(p_turno_tramo_id uuid, p_monto numeric)
 RETURNS turno_declaraciones
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  t public.turno_tramos;
  r public.turno_declaraciones;
  v_old_amount numeric;
  v_old_state text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Usuario no autenticado.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO t FROM public.turno_tramos WHERE id=p_turno_tramo_id FOR UPDATE;
  IF t.id IS NULL OR t.estado NOT IN ('ACTIVO','INTERRUMPIDO','COMPLETADO') THEN
    RAISE EXCEPTION 'Tramo inválido';
  END IF;
  IF t.usuario_id<>auth.uid() THEN
    RAISE EXCEPTION 'Solo el operador del tramo puede declarar';
  END IF;
  IF p_monto IS NULL OR p_monto<0 THEN
    RAISE EXCEPTION 'Monto inválido';
  END IF;

  SELECT * INTO r FROM public.turno_declaraciones WHERE turno_tramo_id=t.id FOR UPDATE;
  IF FOUND THEN
    IF r.estado_aprobacion NOT IN ('RECHAZADA','RECTIFICADA') OR r.monto_contado IS NOT NULL THEN
      RAISE EXCEPTION 'Este tramo ya tiene una declaración que no puede sobrescribirse.';
    END IF;
    v_old_amount:=r.monto;
    v_old_state:=r.estado_aprobacion;
    UPDATE public.turno_declaraciones
    SET monto=p_monto,
        estado_aprobacion='ESPERANDO_APROBACION',
        aprobado_por=NULL,aprobado_at=NULL,
        monto_contado=NULL,contado_por=NULL,contado_at=NULL,
        diferencia=NULL,observacion_conteo=NULL
    WHERE id=r.id
    RETURNING * INTO r;
    INSERT INTO public.turno_eventos
      (turno_id,turno_sesion_id,turno_tramo_id,actor_user_id,tipo,payload)
    VALUES
      (t.turno_id,t.turno_sesion_id,t.id,auth.uid(),'DINERO_REDECLARADO',
       jsonb_build_object('declaracion_id',r.id,'monto_anterior',v_old_amount,
         'monto_nuevo',p_monto,'estado_anterior',v_old_state));
  ELSE
    INSERT INTO public.turno_declaraciones
      (turno_id,turno_sesion_id,turno_tramo_id,usuario_id,monto)
    VALUES (t.turno_id,t.turno_sesion_id,t.id,t.usuario_id,p_monto)
    RETURNING * INTO r;
    INSERT INTO public.turno_eventos
      (turno_id,turno_sesion_id,turno_tramo_id,actor_user_id,tipo,payload)
    VALUES
      (t.turno_id,t.turno_sesion_id,t.id,auth.uid(),'DINERO_DECLARADO',
       jsonb_build_object('monto',p_monto));
  END IF;
  RETURN r;
END;
$function$$legacy2$;
 EXECUTE 'REVOKE EXECUTE ON FUNCTION public.bc_declarar_dinero(uuid,numeric) FROM PUBLIC,anon';
 EXECUTE 'GRANT EXECUTE ON FUNCTION public.bc_declarar_dinero(uuid,numeric) TO authenticated,service_role';
 END IF;
 IF to_regprocedure('public.bc_declarar_y_cerrar_turno_sesion(uuid,numeric)') IS NULL THEN
 EXECUTE $legacy3$CREATE OR REPLACE FUNCTION public.bc_declarar_y_cerrar_turno_sesion(p_turno_sesion_id uuid, p_monto numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_uid uuid:=auth.uid(); v_sesion public.turno_sesiones; v_tramo public.turno_tramos; v_existing_monto numeric; v_created boolean:=false; v_declaracion_id uuid;
begin
  if v_uid is null then raise exception 'Usuario no autenticado.' using errcode='42501'; end if;
  if p_monto is null or p_monto<0 then raise exception 'Monto inválido.' using errcode='22023'; end if;
  select * into v_sesion from public.turno_sesiones where id=p_turno_sesion_id for update;
  if v_sesion.id is null then raise exception 'Sesión no encontrada.' using errcode='23503'; end if;
  if v_sesion.estado<>'EN_CURSO' then raise exception 'La sesión no está en curso.' using errcode='P0001'; end if;
  if not exists(select 1 from public.turno_asignaciones a where a.turno_sesion_id=v_sesion.id and a.usuario_id=v_uid and a.retirado_at is null) then raise exception 'Solo la persona asignada a esta sesión puede cerrarla.' using errcode='42501'; end if;
  select * into v_tramo from public.turno_tramos where turno_sesion_id=v_sesion.id and estado='ACTIVO' and usuario_id=v_uid order by inicio_at desc nulls last,created_at desc nulls last limit 1 for update;
  if v_tramo.id is null then raise exception 'La sesión EN_CURSO no tiene un tramo activo propio.' using errcode='P0001'; end if;
  select d.id,d.monto into v_declaracion_id,v_existing_monto from public.turno_declaraciones d where d.turno_tramo_id=v_tramo.id and d.usuario_id=v_uid limit 1;
  if v_declaracion_id is null then
    insert into public.turno_declaraciones(turno_id,turno_sesion_id,turno_tramo_id,usuario_id,monto,estado_aprobacion) values(v_tramo.turno_id,v_tramo.turno_sesion_id,v_tramo.id,v_uid,p_monto,'ESPERANDO_APROBACION') returning id into v_declaracion_id;
    v_created:=true;
    insert into public.turno_eventos(turno_id,turno_sesion_id,turno_tramo_id,actor_user_id,tipo,payload) values(v_tramo.turno_id,v_tramo.turno_sesion_id,v_tramo.id,v_uid,'DINERO_DECLARADO',jsonb_build_object('monto',p_monto,'declaracion_id',v_declaracion_id));
  elsif v_existing_monto<>p_monto then raise exception 'Este tramo ya tiene una declaración de dinero diferente.' using errcode='23514'; end if;
  update public.turno_tramos set estado='COMPLETADO',fin_at=now() where id=v_tramo.id;
  update public.turno_sesiones set estado='COMPLETADA',updated_at=now() where id=v_sesion.id;
  update public.turnos set estado='ABIERTO',estado_maestro='EN_CURSO',cierre_real=null,actualizado_en=now() where id=v_sesion.turno_id;
  insert into public.turno_eventos(turno_id,turno_sesion_id,turno_tramo_id,actor_user_id,tipo,payload) values(v_sesion.turno_id,v_sesion.id,v_tramo.id,v_uid,'SESION_CERRADA',jsonb_build_object('declaracion_creada',v_created,'monto',coalesce(v_existing_monto,p_monto),'declaracion_id',v_declaracion_id));
  return jsonb_build_object('sesion_id',v_sesion.id,'tramo_id',v_tramo.id,'turno_id',v_sesion.turno_id,'estado_sesion','COMPLETADA','estado_tramo','COMPLETADO','estado_turno','EN_CURSO','monto',coalesce(v_existing_monto,p_monto),'declaracion_id',v_declaracion_id,'declaracion_creada',v_created);
end;
$function$$legacy3$;
 EXECUTE 'REVOKE EXECUTE ON FUNCTION public.bc_declarar_y_cerrar_turno_sesion(uuid,numeric) FROM PUBLIC,anon';
 EXECUTE 'GRANT EXECUTE ON FUNCTION public.bc_declarar_y_cerrar_turno_sesion(uuid,numeric) TO authenticated,service_role';
 END IF;
 IF to_regprocedure('public.bc_iniciar_turno_sesion_secuencial(uuid)') IS NULL THEN
 EXECUTE $legacy4$CREATE OR REPLACE FUNCTION public.bc_iniciar_turno_sesion_secuencial(p_turno_sesion_id uuid)
 RETURNS turno_tramos
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  s public.turno_sesiones;
  a public.turno_asignaciones;
  r public.turno_tramos;
  prev public.turno_sesiones;
  active_count integer;
  v_fecha_operativa date := (now() at time zone 'America/Puerto_Rico')::date;
begin
  if auth.uid() is null then
    raise exception 'Usuario no autenticado.' using errcode = '42501';
  end if;

  select * into s from public.turno_sesiones where id = p_turno_sesion_id for update;
  if s.id is null then
    raise exception 'Sesión no encontrada.' using errcode = '23503';
  end if;

  select * into a
  from public.turno_asignaciones
  where turno_sesion_id = s.id and retirado_at is null
  order by asignado_at desc nulls last, created_at desc nulls last
  limit 1;

  if a.id is null then
    raise exception 'La sesión requiere una dependienta asignada antes de comenzar.' using errcode = '42501';
  end if;
  if a.usuario_id <> auth.uid() then
    raise exception 'Solo la dependienta asignada puede iniciar la sesión.' using errcode = '42501';
  end if;

  if s.estado = 'EN_CURSO' then
    select count(*) into active_count from public.turno_tramos where turno_sesion_id = s.id and estado = 'ACTIVO';
    if active_count > 0 then
      return (select t from public.turno_tramos t where t.turno_sesion_id=s.id and t.estado='ACTIVO' order by t.inicio_at desc limit 1);
    end if;
    raise exception 'La sesión está EN_CURSO pero no tiene un tramo activo.' using errcode = 'P0001';
  end if;

  if s.estado not in ('PENDIENTE','PROGRAMADA') then
    raise exception 'La sesión no está disponible para iniciar (estado: %).', s.estado using errcode = 'P0001';
  end if;

  -- A session can start on or after its scheduled date, never before it.
  if s.fecha > v_fecha_operativa then
    raise exception 'Esta sesión todavía no está disponible. Podés abrirla en su fecha programada: %.', s.fecha using errcode = 'P0001';
  end if;

  select * into prev
  from public.turno_sesiones x
  where x.turno_id = s.turno_id
    and x.id <> s.id
    and (x.numero_dia < s.numero_dia
      or (x.numero_dia = s.numero_dia and case when x.bloque='MANANA' then 1 else 2 end < case when s.bloque='MANANA' then 1 else 2 end))
    and x.estado not in ('COMPLETADA','CANCELADA')
  order by x.numero_dia desc,
           case when x.bloque='MANANA' then 1 else 2 end desc
  limit 1;

  if prev.id is not null then
    raise exception 'No podés iniciar esta sesión todavía. Completá antes la sesión anterior (día % · %). Estado actual: %.', prev.numero_dia, prev.bloque, prev.estado using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.turno_sesiones x
    join public.turno_tramos tr on tr.turno_sesion_id=x.id and tr.estado='ACTIVO'
    where x.turno_id=s.turno_id
  ) then
    raise exception 'Ya existe una sesión operativa abierta en este turno.' using errcode = 'P0001';
  end if;

  if exists (
    select 1 from public.turno_tramos tr
    where tr.usuario_id=auth.uid() and tr.estado='ACTIVO'
  ) then
    raise exception 'Ya tenés una sesión operativa abierta.' using errcode = 'P0001';
  end if;

  insert into public.turno_tramos(turno_sesion_id,turno_id,usuario_id,tipo,estado)
  values(s.id,s.turno_id,a.usuario_id,'NORMAL','ACTIVO') returning * into r;

  update public.turno_sesiones set estado='EN_CURSO', updated_at=now() where id=s.id;
  update public.turnos set estado_maestro='EN_CURSO', estado='ABIERTO', apertura_real=coalesce(apertura_real,now()), actualizado_en=now() where id=s.turno_id and estado_maestro='PROGRAMADO';
  insert into public.turno_eventos(turno_id,turno_sesion_id,turno_tramo_id,actor_user_id,tipo) values(s.turno_id,s.id,r.id,auth.uid(),'SESION_INICIADA');
  return r;
end;
$function$$legacy4$;
 EXECUTE 'REVOKE EXECUTE ON FUNCTION public.bc_iniciar_turno_sesion_secuencial(uuid) FROM PUBLIC,anon';
 EXECUTE 'GRANT EXECUTE ON FUNCTION public.bc_iniciar_turno_sesion_secuencial(uuid) TO authenticated,service_role';
 END IF;
 IF to_regprocedure('public.bc_iniciar_turno_sesion(uuid)') IS NULL THEN
 EXECUTE $legacy5$CREATE OR REPLACE FUNCTION public.bc_iniciar_turno_sesion(p_turno_sesion_id uuid)
 RETURNS turno_tramos
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare r public.turno_tramos; a public.turno_asignaciones; s public.turno_sesiones;
begin
  if auth.uid() is null then raise exception 'Usuario no autenticado.' using errcode='42501'; end if;
  select * into s from public.turno_sesiones where id=p_turno_sesion_id for update;
  if s.id is null then raise exception 'Sesión no encontrada'; end if;
  select * into a from public.turno_asignaciones where turno_sesion_id=s.id and retirado_at is null order by asignado_at desc limit 1;
  if a.id is null then raise exception 'La sesión requiere una dependienta asignada antes de comenzar'; end if;
  if a.usuario_id<>auth.uid() then raise exception 'Solo la dependienta asignada puede iniciar la sesión'; end if;
  if s.estado not in ('PENDIENTE','PROGRAMADA') then raise exception 'La sesión no está disponible para iniciar'; end if;
  if exists(select 1 from public.turno_tramos where turno_sesion_id=s.id and estado='ACTIVO') then raise exception 'La sesión ya está activa'; end if;
  insert into public.turno_tramos(turno_sesion_id,turno_id,usuario_id,tipo,estado) values(s.id,s.turno_id,a.usuario_id,'NORMAL','ACTIVO') returning * into r;
  update public.turno_sesiones set estado='EN_CURSO',updated_at=now() where id=s.id;
  update public.turnos set estado_maestro='EN_CURSO',estado='ABIERTO',apertura_real=coalesce(apertura_real,now()),actualizado_en=now() where id=s.turno_id and estado_maestro='PROGRAMADO';
  insert into public.turno_eventos(turno_id,turno_sesion_id,turno_tramo_id,actor_user_id,tipo) values(s.turno_id,s.id,r.id,auth.uid(),'SESION_INICIADA');
  return r;
end;
$function$$legacy5$;
 EXECUTE 'REVOKE EXECUTE ON FUNCTION public.bc_iniciar_turno_sesion(uuid) FROM PUBLIC,anon';
 EXECUTE 'GRANT EXECUTE ON FUNCTION public.bc_iniciar_turno_sesion(uuid) TO authenticated,service_role';
 END IF;
 IF to_regprocedure('public.bc_interrumpir_y_relevar_con_declaracion(uuid,uuid,text,numeric)') IS NULL THEN
 EXECUTE $legacy6$CREATE OR REPLACE FUNCTION public.bc_interrumpir_y_relevar_con_declaracion(p_turno_tramo_id uuid, p_sustituto_id uuid, p_motivo text, p_monto numeric)
 RETURNS turno_tramos
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare old public.turno_tramos; nuevo public.turno_tramos;
begin
  if auth.uid() is null then raise exception 'Usuario no autenticado.' using errcode='42501'; end if;
  if p_monto is null or p_monto<0 then raise exception 'Monto inválido'; end if;
  if nullif(trim(p_motivo),'') is null then raise exception 'El motivo es obligatorio'; end if;
  select tr.* into old from public.turno_tramos tr where tr.turno_sesion_id=p_turno_tramo_id and tr.estado='ACTIVO' order by tr.inicio_at desc limit 1 for update;
  if old.id is null then raise exception 'No hay un tramo activo para interrumpir'; end if;
  if old.usuario_id<>auth.uid() then raise exception 'Solo el operador activo puede interrumpir su tramo'; end if;
  if p_sustituto_id is null or p_sustituto_id=old.usuario_id then raise exception 'Sustituto inválido'; end if;
  if not exists(select 1 from public.usuarios u join public.roles ro on ro.id=u.role_id where u.id=p_sustituto_id and u.activo=true and ro.activo=true and ro.nombre in ('Dependienta','Dueño')) then raise exception 'El sustituto debe ser un usuario activo elegible'; end if;
  if exists(select 1 from public.turno_declaraciones where turno_tramo_id=old.id) then raise exception 'Este tramo ya tiene una declaración de dinero'; end if;
  update public.turno_tramos set estado='INTERRUMPIDO',fin_at=clock_timestamp(),motivo_interrupcion=p_motivo where id=old.id;
  insert into public.turno_declaraciones(turno_id,turno_sesion_id,turno_tramo_id,usuario_id,monto) values(old.turno_id,old.turno_sesion_id,old.id,old.usuario_id,p_monto);
  insert into public.turno_tramos(turno_sesion_id,turno_id,usuario_id,tipo,estado,tramo_anterior_id) values(old.turno_sesion_id,old.turno_id,p_sustituto_id,'RELEVO_INTERRUPCION','ACTIVO',old.id) returning * into nuevo;
  insert into public.turno_eventos(turno_id,turno_sesion_id,turno_tramo_id,actor_user_id,tipo,payload) values(old.turno_id,old.turno_sesion_id,old.id,auth.uid(),'INTERRUPCION_RELEVO',jsonb_build_object('sustituto_id',p_sustituto_id,'motivo',p_motivo,'monto_declarado',p_monto,'nuevo_tramo_id',nuevo.id));
  return nuevo;
end;
$function$$legacy6$;
 EXECUTE 'REVOKE EXECUTE ON FUNCTION public.bc_interrumpir_y_relevar_con_declaracion(uuid,uuid,text,numeric) FROM PUBLIC,anon';
 EXECUTE 'GRANT EXECUTE ON FUNCTION public.bc_interrumpir_y_relevar_con_declaracion(uuid,uuid,text,numeric) TO authenticated,service_role';
 END IF;
 IF to_regprocedure('public.bc_interrumpir_y_relevar(uuid,uuid,text)') IS NULL THEN
 EXECUTE $legacy7$CREATE OR REPLACE FUNCTION public.bc_interrumpir_y_relevar(p_turno_tramo_id uuid, p_sustituto_id uuid, p_motivo text)
 RETURNS turno_tramos
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare old public.turno_tramos; r public.turno_tramos;
begin
  if auth.uid() is null then raise exception 'Usuario no autenticado.' using errcode='42501'; end if;
  select * into old from public.turno_tramos where id=p_turno_tramo_id for update;
  if old.id is null or old.estado<>'ACTIVO' then raise exception 'Tramo activo no encontrado'; end if;
  if old.usuario_id<>auth.uid() then raise exception 'Solo el operador activo puede interrumpir su tramo'; end if;
  if p_sustituto_id is null or p_sustituto_id=old.usuario_id then raise exception 'Sustituto inválido'; end if;
  if nullif(trim(p_motivo),'') is null then raise exception 'El motivo es obligatorio'; end if;
  if not exists(select 1 from public.usuarios u join public.roles ro on ro.id=u.role_id where u.id=p_sustituto_id and u.activo=true and ro.activo=true and ro.nombre in ('Dependienta','Dueño')) then raise exception 'El sustituto debe ser un usuario activo elegible'; end if;
  update public.turno_tramos set estado='INTERRUMPIDO',fin_at=clock_timestamp(),motivo_interrupcion=p_motivo where id=old.id;
  insert into public.turno_tramos(turno_sesion_id,turno_id,usuario_id,tipo,estado,tramo_anterior_id) values(old.turno_sesion_id,old.turno_id,p_sustituto_id,'RELEVO_INTERRUPCION','ACTIVO',old.id) returning * into r;
  insert into public.turno_eventos(turno_id,turno_sesion_id,turno_tramo_id,actor_user_id,tipo,payload) values(old.turno_id,old.turno_sesion_id,old.id,auth.uid(),'INTERRUPCION_RELEVO',jsonb_build_object('sustituto_id',p_sustituto_id,'motivo',p_motivo,'nuevo_tramo_id',r.id));
  return r;
end;
$function$$legacy7$;
 EXECUTE 'REVOKE EXECUTE ON FUNCTION public.bc_interrumpir_y_relevar(uuid,uuid,text) FROM PUBLIC,anon';
 EXECUTE 'GRANT EXECUTE ON FUNCTION public.bc_interrumpir_y_relevar(uuid,uuid,text) TO authenticated,service_role';
 END IF;
 IF to_regprocedure('public.bc_puede_forzar_cierre_turno()') IS NULL THEN
 EXECUTE $legacy8$CREATE OR REPLACE FUNCTION public.bc_puede_forzar_cierre_turno()
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare v_uid uuid := auth.uid();
declare v_role text;
begin
  if v_uid is null then return false; end if;
  select r.nombre into v_role
  from public.usuarios u
  join public.roles r on r.id = u.role_id
  where u.id = v_uid and u.activo = true and r.activo = true
  limit 1;
  return lower(coalesce(v_role,'')) in ('dueño','dueno','admin','administrador');
end;
$function$$legacy8$;
 EXECUTE 'REVOKE EXECUTE ON FUNCTION public.bc_puede_forzar_cierre_turno() FROM PUBLIC,anon';
 EXECUTE 'GRANT EXECUTE ON FUNCTION public.bc_puede_forzar_cierre_turno() TO authenticated,service_role';
 END IF;
 IF to_regprocedure('public.bc_recibir_entrega_inventario_y_crear_sucesor(uuid,integer,boolean,text)') IS NULL THEN
 EXECUTE $legacy9$CREATE OR REPLACE FUNCTION public.bc_recibir_entrega_inventario_y_crear_sucesor(p_entrega_id uuid, p_dias_sucesor integer DEFAULT NULL::integer, p_con_diferencias boolean DEFAULT false, p_comentario text DEFAULT NULL::text)
 RETURNS turnos
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ declare e public.turno_entregas_inventario; r public.turno_entregas_inventario; t public.turnos; n public.turnos; s public.turno_sesiones; begin select * into e from public.turno_entregas_inventario where id=p_entrega_id for update; if e.id is null then raise exception 'Entrega no encontrada'; end if; if e.estado <> 'PENDIENTE' then raise exception 'La entrega no está pendiente'; end if; r:=public.bc_recibir_entrega_inventario(p_entrega_id,p_con_diferencias,p_comentario); select * into t from public.turnos where id=r.turno_id; n:=public.bc_crear_sucesor_turno(t.id,p_dias_sucesor); for s in select * from public.turno_sesiones where turno_id=n.id loop insert into public.turno_asignaciones(turno_sesion_id,turno_id,usuario_id,asignado_por) values(s.id,n.id,r.recibido_por,r.recibido_por); end loop; insert into public.turno_eventos(turno_id,actor_user_id,tipo,payload) values(n.id,r.recibido_por,'RESPONSABLE_SUcesor_ASIGNADO',jsonb_build_object('usuario_id',r.recibido_por,'turno_anterior_id',t.id)); return n; end; $function$$legacy9$;
 EXECUTE 'REVOKE EXECUTE ON FUNCTION public.bc_recibir_entrega_inventario_y_crear_sucesor(uuid,integer,boolean,text) FROM PUBLIC,anon';
 EXECUTE 'GRANT EXECUTE ON FUNCTION public.bc_recibir_entrega_inventario_y_crear_sucesor(uuid,integer,boolean,text) TO authenticated,service_role';
 END IF;
 IF to_regprocedure('public.bc_recibir_entrega_inventario(uuid,boolean,text)') IS NULL THEN
 EXECUTE $legacy10$CREATE OR REPLACE FUNCTION public.bc_recibir_entrega_inventario(p_entrega_id uuid, p_con_diferencias boolean, p_comentario text)
 RETURNS turno_entregas_inventario
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare e public.turno_entregas_inventario; r public.turno_entregas_inventario; receptor uuid; almacen uuid; es_punto_venta boolean; nuevo_estado text;
begin
 select * into e from public.turno_entregas_inventario where id=p_entrega_id for update;
 if e.id is null then raise exception 'Entrega no encontrada'; end if;
 if e.estado <> 'PENDIENTE' then raise exception 'La entrega no está pendiente'; end if;
 if e.entregado_por=auth.uid() and not public.bc_actor_is_admin() then raise exception 'El receptor debe ser distinto del responsable que entrega'; end if;
 select t.almacen_id into almacen from public.turnos t where t.id=e.turno_id;
 if almacen is null then raise exception 'Turno no encontrado o sin almacén'; end if;
 select coalesce(a.es_punto_venta,false) into es_punto_venta from public.almacenes a where a.id=almacen;
 if es_punto_venta then
   select tr.usuario_id into receptor from public.turno_tramos tr join public.turno_sesiones s on s.id=tr.turno_sesion_id
   where s.almacen_id=almacen and s.estado='EN_CURSO' and tr.estado='ACTIVO' and tr.usuario_id=auth.uid()
   order by tr.inicio_at desc limit 1;
   if receptor is null then raise exception 'Solo puede recibir la mercancía la persona que tiene una sesión activa y es responsable en el punto de venta'; end if;
 else
   if not public.bc_actor_is_admin() then raise exception 'Solo ADMIN puede recibir mercancía en un almacén de almacenamiento'; end if;
   receptor:=auth.uid();
 end if;
 nuevo_estado:=case when coalesce(p_con_diferencias,false) then 'CON_DIFERENCIAS' else 'RECIBIDO' end;
 update public.turno_entregas_inventario set recibido_por=receptor,recibido_at=now(),estado=nuevo_estado,comentario=coalesce(p_comentario,comentario) where id=e.id returning * into r;
 insert into public.turno_sucesiones(turno_anterior_id,entrega_id,almacen_id,recibido_por) values(r.turno_id,r.id,almacen,receptor) on conflict(turno_anterior_id) do update set recibido_por=excluded.recibido_por,entrega_id=excluded.entrega_id;
 insert into public.turno_eventos(turno_id,actor_user_id,tipo,payload) values(r.turno_id,auth.uid(),'INVENTARIO_RECIBIDO',jsonb_build_object('entrega_id',r.id,'receptor',receptor,'con_diferencias',coalesce(p_con_diferencias,false),'punto_venta',es_punto_venta));
 return r;
end;
$function$$legacy10$;
 EXECUTE 'REVOKE EXECUTE ON FUNCTION public.bc_recibir_entrega_inventario(uuid,boolean,text) FROM PUBLIC,anon';
 EXECUTE 'GRANT EXECUTE ON FUNCTION public.bc_recibir_entrega_inventario(uuid,boolean,text) TO authenticated,service_role';
 END IF;
 IF to_regprocedure('public.bc_recibir_entrega_inventario(uuid,text)') IS NULL THEN
 EXECUTE $legacy11$CREATE OR REPLACE FUNCTION public.bc_recibir_entrega_inventario(p_entrega_id uuid, p_comentario text DEFAULT NULL::text)
 RETURNS turno_entregas_inventario
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare e public.turno_entregas_inventario; r public.turno_entregas_inventario; receptor uuid; almacen uuid; es_punto_venta boolean;
begin
 select * into e from public.turno_entregas_inventario where id=p_entrega_id for update;
 if e.id is null then raise exception 'Entrega no encontrada'; end if;
 if e.estado <> 'PENDIENTE' then raise exception 'La entrega no está pendiente'; end if;
 if e.entregado_por=auth.uid() and not public.bc_actor_is_admin() then raise exception 'El receptor debe ser distinto del responsable que entrega'; end if;
 select t.almacen_id into almacen from public.turnos t where t.id=e.turno_id;
 if almacen is null then raise exception 'Turno no encontrado o sin almacén'; end if;
 select coalesce(a.es_punto_venta,false) into es_punto_venta from public.almacenes a where a.id=almacen;
 if es_punto_venta then
   select tr.usuario_id into receptor from public.turno_tramos tr join public.turno_sesiones s on s.id=tr.turno_sesion_id
   where s.almacen_id=almacen and s.estado='EN_CURSO' and tr.estado='ACTIVO' and tr.usuario_id=auth.uid()
   order by tr.inicio_at desc limit 1;
   if receptor is null then raise exception 'Solo puede recibir la mercancía la persona que tiene una sesión activa y es responsable en el punto de venta'; end if;
 else
   if not public.bc_actor_is_admin() then raise exception 'Solo ADMIN puede recibir mercancía en un almacén de almacenamiento'; end if;
   receptor:=auth.uid();
 end if;
 update public.turno_entregas_inventario set recibido_por=receptor,recibido_at=now(),estado='RECIBIDO',comentario=coalesce(p_comentario,comentario) where id=e.id returning * into r;
 insert into public.turno_sucesiones(turno_anterior_id,entrega_id,almacen_id,recibido_por) values(r.turno_id,r.id,almacen,receptor) on conflict(turno_anterior_id) do update set recibido_por=excluded.recibido_por,entrega_id=excluded.entrega_id;
 insert into public.turno_eventos(turno_id,actor_user_id,tipo,payload) values(r.turno_id,auth.uid(),'INVENTARIO_RECIBIDO',jsonb_build_object('entrega_id',r.id,'receptor',receptor,'punto_venta',es_punto_venta));
 return r;
end;
$function$$legacy11$;
 EXECUTE 'REVOKE EXECUTE ON FUNCTION public.bc_recibir_entrega_inventario(uuid,text) FROM PUBLIC,anon';
 EXECUTE 'GRANT EXECUTE ON FUNCTION public.bc_recibir_entrega_inventario(uuid,text) TO authenticated,service_role';
 END IF;
 IF to_regprocedure('public.bc5_cerrar_jornada(uuid,text)') IS NULL THEN
 EXECUTE $legacy12$CREATE OR REPLACE FUNCTION public.bc5_cerrar_jornada(p_turno_sesion_id uuid, p_motivo_excepcion text DEFAULT NULL::text)
 RETURNS turno_sesiones
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sesion public.turno_sesiones;
  v_programacion public.turno_jornada_programacion;
  v_local timestamp without time zone;
  v_ahora_minuto time;
  v_fecha_fin date;
  v_fecha_entrega date;
  v_entrega public.turno_jornada_inventario_entregas;
  v_result public.turno_sesiones;
  v_tramo public.turno_tramos;
  v_liquidacion jsonb;
  v_fin_programado timestamp without time zone;
  v_fin_operativo timestamptz;
  v_tardia boolean := false;
  v_temprana boolean := false;
  v_tipo_evento text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Usuario no autenticado.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_sesion FROM public.turno_sesiones WHERE id=p_turno_sesion_id FOR UPDATE;
  IF NOT FOUND OR v_sesion.bloque<>'JORNADA' OR v_sesion.jornada_programacion_id IS NULL THEN
    RAISE EXCEPTION 'No es una sesión de jornada única válida.' USING ERRCODE='23503';
  END IF;
  SELECT * INTO v_programacion FROM public.turno_jornada_programacion WHERE id=v_sesion.jornada_programacion_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Programación de jornada no encontrada.' USING ERRCODE='23503';
  END IF;
  IF NOT EXISTS(
    SELECT 1 FROM public.turno_asignaciones a
    WHERE a.turno_sesion_id=v_sesion.id AND a.usuario_id=auth.uid() AND a.retirado_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Solo el responsable asignado puede cerrar esta jornada.' USING ERRCODE='42501';
  END IF;
  IF v_sesion.estado<>'EN_CURSO' THEN
    RAISE EXCEPTION 'La jornada no está en curso.' USING ERRCODE='23514';
  END IF;

  IF EXISTS(SELECT 1 FROM public.almacenes a WHERE a.id=v_sesion.almacen_id AND a.tipo='minorista') THEN
    v_liquidacion:=public.bc7_liquidacion_inventario_jornada(v_sesion.id);
    IF coalesce((v_liquidacion->>'faltan_cortes')::boolean,true) THEN
      RAISE EXCEPTION 'No se puede entregar: falta confirmar el inventario inicial o final.' USING ERRCODE='23514';
    END IF;
    IF coalesce((public.bc7_estado_confirmaciones_jornada(v_sesion.id)->>'lista_para_conteo')::boolean,false) IS NOT TRUE THEN
      RAISE EXCEPTION 'No se puede entregar la jornada: Sheila debe completar gastos, reinversiones, bajas e inventario final.' USING ERRCODE='23514';
    END IF;
    -- Cash count, outstanding approvals and settlement calculation belong to the Owner phase,
    -- after this session handover. The master Turn remains open for final review.
  END IF;

  v_fecha_fin:=coalesce(v_programacion.fecha_fin,v_programacion.fecha);
  v_local:=now() AT TIME ZONE coalesce(nullif(v_programacion.zona_horaria,''),'America/Havana');
  v_ahora_minuto:=date_trunc('minute',v_local)::time;
  v_fin_programado:=v_fecha_fin+v_programacion.hora_fin_prevista;
  v_temprana:=v_local<v_fin_programado;
  v_tardia:=v_local>v_fin_programado;
  IF v_temprana AND trim(coalesce(p_motivo_excepcion,''))='' THEN
    RAISE EXCEPTION 'Cierre anticipado: registra el motivo antes de entregar la jornada.' USING ERRCODE='23514';
  END IF;
  -- A late data-entry/handover after the planned operational end is normal.
  -- Unless an overtime reason is explicitly supplied, the operational tranche ends
  -- at the programmed schedule; the administrative handover remains timestamped now().
  IF v_tardia AND trim(coalesce(p_motivo_excepcion,''))='' THEN
    v_fin_operativo:=v_fin_programado AT TIME ZONE coalesce(nullif(v_programacion.zona_horaria,''),'America/Havana');
    v_tipo_evento:='JORNADA_ENTREGADA_TARDE';
  ELSE
    v_fin_operativo:=now();
    IF v_temprana OR v_tardia THEN
      v_tipo_evento:='JORNADA_CERRADA_CON_EXCEPCION';
    ELSE
      v_tipo_evento:='JORNADA_CERRADA';
    END IF;
  END IF;

  -- Complete the Jornada transition here; the public legacy helper now rejects
  -- direct calls for block=JORNADA and remains available only to legacy blocks.
  SELECT * INTO v_tramo FROM public.turno_tramos
  WHERE turno_sesion_id=v_sesion.id AND estado='ACTIVO'
  ORDER BY inicio_at DESC NULLS LAST,created_at DESC NULLS LAST
  LIMIT 1 FOR UPDATE;
  IF v_tramo.id IS NULL THEN
    RAISE EXCEPTION 'La jornada EN_CURSO no tiene un tramo activo.' USING ERRCODE='23514';
  END IF;
  IF EXISTS(
    SELECT 1 FROM public.almacenes a
    WHERE a.id=v_sesion.almacen_id AND a.tipo='minorista'
  ) THEN
    IF (
      SELECT count(DISTINCT e.fecha)
      FROM public.turno_jornada_entregas_diarias e
      WHERE e.turno_sesion_id=v_sesion.id
        AND e.fecha BETWEEN v_programacion.fecha AND coalesce(v_programacion.fecha_fin,v_programacion.fecha)
        AND e.estado<>'RECHAZADA'
    ) <> greatest(1,(coalesce(v_programacion.fecha_fin,v_programacion.fecha)-v_programacion.fecha+1)::integer) THEN
      RAISE EXCEPTION 'Antes de entregar la Jornada debes registrar una entrega de dinero por cada fecha del período (incluye 0 CUP cuando no hubo entrega).' USING ERRCODE='23514';
    END IF;
  ELSIF NOT EXISTS(
    SELECT 1 FROM public.turno_declaraciones d
    WHERE d.turno_tramo_id=v_tramo.id AND d.usuario_id=auth.uid()
  ) THEN
    RAISE EXCEPTION 'Antes de cerrar la jornada debes declarar el dinero entregado.' USING ERRCODE='23514';
  END IF;
  UPDATE public.turno_tramos SET estado='COMPLETADO',fin_at=v_fin_operativo WHERE id=v_tramo.id;
  UPDATE public.turno_sesiones SET estado='COMPLETADA',updated_at=now()
  WHERE id=v_sesion.id RETURNING * INTO v_result;
  UPDATE public.turnos SET estado='ABIERTO',estado_maestro='EN_CURSO',cierre_real=NULL,actualizado_en=now()
  WHERE id=v_sesion.turno_id;

  -- Keep the programmed next day only when the shift ended on schedule and
  -- the owner received the handover later as an administrative action.
  -- An explicit overtime/early-close exception uses the real local close date.
  v_fecha_entrega := CASE
    WHEN v_tipo_evento='JORNADA_ENTREGADA_TARDE' THEN v_fecha_fin + 1
    ELSE v_local::date + 1
  END;

  SELECT * INTO v_entrega
  FROM public.turno_jornada_inventario_entregas
  WHERE origen_sesion_id=v_sesion.id
    AND destino_sesion_id IS NULL
    AND estado='PENDIENTE_PROGRAMACION'
  FOR UPDATE;

  IF FOUND AND v_entrega.fecha_destino IS DISTINCT FROM v_fecha_entrega THEN
    UPDATE public.turno_jornada_inventario_entregas
    SET fecha_destino=v_fecha_entrega,actualizado_en=now()
    WHERE id=v_entrega.id;

    INSERT INTO public.turno_jornada_eventos
      (almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues)
    VALUES
      (v_programacion.almacen_id,v_programacion.id,auth.uid(),
       'INVENTARIO_ENTREGA_DESTINO_RECALCULADO',
       'La sucesora se programa para el día posterior al cierre operativo real.',
       jsonb_build_object('entrega_id',v_entrega.id,'fecha_destino_anterior',v_entrega.fecha_destino),
       jsonb_build_object('entrega_id',v_entrega.id,'fecha_destino',v_fecha_entrega,
         'fecha_cierre_real',v_local::date,'tipo_cierre',v_tipo_evento));
  END IF;

  INSERT INTO public.turno_eventos(turno_id,turno_sesion_id,turno_tramo_id,actor_user_id,tipo)
  VALUES(v_sesion.turno_id,v_sesion.id,v_tramo.id,auth.uid(),'SESION_CERRADA');

  INSERT INTO public.turno_eventos(turno_id,turno_sesion_id,actor_user_id,tipo,payload)
  VALUES(v_sesion.turno_id,v_sesion.id,auth.uid(),
    v_tipo_evento,
    jsonb_build_object('fecha_fin_programada',v_fecha_fin,'hora_programada',v_programacion.hora_fin_prevista,
      'fin_operativo_at',v_fin_operativo,'entregado_admin_at',now(),
      'registro_administrativo_tardio',v_tardia AND trim(coalesce(p_motivo_excepcion,''))='',
      'hora_real',v_ahora_minuto,'fecha_real',v_local::date,'zona_horaria',v_programacion.zona_horaria,
      'motivo',nullif(trim(p_motivo_excepcion),'')));
  INSERT INTO public.turno_jornada_eventos(almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues)
  VALUES(v_programacion.almacen_id,v_programacion.id,auth.uid(),
    v_tipo_evento,
    nullif(trim(p_motivo_excepcion),''),jsonb_build_object('estado_sesion',v_sesion.estado),
    jsonb_build_object('estado_sesion',v_result.estado,'fecha_real',v_local::date,'fecha_fin_programada',v_fecha_fin,'hora_real',v_ahora_minuto,
      'fin_operativo_at',v_fin_operativo,'entregado_admin_at',now(),'registro_administrativo_tardio',v_tardia AND trim(coalesce(p_motivo_excepcion,''))=''));
  RETURN v_result;
END;
$function$$legacy12$;
 EXECUTE 'REVOKE EXECUTE ON FUNCTION public.bc5_cerrar_jornada(uuid,text) FROM PUBLIC,anon';
 EXECUTE 'GRANT EXECUTE ON FUNCTION public.bc5_cerrar_jornada(uuid,text) TO authenticated,service_role';
 END IF;
 IF to_regprocedure('public.bc5_iniciar_jornada(uuid,text)') IS NULL THEN
 EXECUTE $legacy13$CREATE OR REPLACE FUNCTION public.bc5_iniciar_jornada(p_turno_sesion_id uuid, p_motivo_excepcion text DEFAULT NULL::text)
 RETURNS turno_tramos
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sesion public.turno_sesiones;
  v_programacion public.turno_jornada_programacion;
  v_asignacion public.turno_asignaciones;
  v_tramo public.turno_tramos;
  v_turno public.turnos;
  v_local timestamp without time zone;
  v_ahora_minuto time;
  v_anterior public.turno_sesiones;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Usuario no autenticado.' USING ERRCODE = '42501';
  END IF;
  PERFORM public.bc5_cerrar_jornadas_operativas_vencidas();
  SELECT * INTO v_sesion FROM public.turno_sesiones
  WHERE id=p_turno_sesion_id FOR UPDATE;
  IF NOT FOUND OR v_sesion.bloque<>'JORNADA' OR v_sesion.jornada_programacion_id IS NULL THEN
    RAISE EXCEPTION 'No es una sesión de jornada única válida.' USING ERRCODE = '23503';
  END IF;
  SELECT * INTO v_programacion FROM public.turno_jornada_programacion
  WHERE id=v_sesion.jornada_programacion_id FOR SHARE;
  IF NOT FOUND OR v_programacion.estado<>'PROGRAMADA' OR NOT v_programacion.trabaja THEN
    RAISE EXCEPTION 'La jornada no está programada para trabajar.' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO v_turno FROM public.turnos WHERE id=v_sesion.turno_id FOR UPDATE;
  IF NOT FOUND OR coalesce(v_turno.estado_maestro,v_turno.estado) NOT IN ('PROGRAMADO','EN_CURSO') THEN
    RAISE EXCEPTION 'El Turno no está disponible para iniciar.' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO v_asignacion FROM public.turno_asignaciones
  WHERE turno_sesion_id=v_sesion.id AND usuario_id=auth.uid() AND retirado_at IS NULL
  ORDER BY asignado_at DESC NULLS LAST,created_at DESC NULLS LAST LIMIT 1;
  IF NOT FOUND OR v_asignacion.usuario_id IS DISTINCT FROM v_programacion.responsable_id THEN
    RAISE EXCEPTION 'Solo el responsable actual programado puede iniciar esta jornada.' USING ERRCODE = '42501';
  END IF;
  IF v_sesion.estado NOT IN ('PENDIENTE','PROGRAMADA') THEN
    RAISE EXCEPTION 'La jornada no está disponible para iniciar (estado: %).',v_sesion.estado
      USING ERRCODE = '23514';
  END IF;
  v_local := now() AT TIME ZONE v_programacion.zona_horaria;
  v_ahora_minuto := date_trunc('minute',v_local)::time;
  IF v_programacion.fecha > v_local::date THEN
    RAISE EXCEPTION 'Esta jornada todavía no puede abrirse. Su fecha programada es %.',v_programacion.fecha
      USING ERRCODE = '23514';
  END IF;
  IF (v_local::date <> v_programacion.fecha OR v_ahora_minuto <> v_programacion.hora_inicio_prevista)
     AND trim(coalesce(p_motivo_excepcion,'')) = '' THEN
    RAISE EXCEPTION 'Apertura fuera de fecha u horario: debe registrar el motivo antes de iniciar.'
      USING ERRCODE = '23514';
  END IF;
  SELECT * INTO v_anterior FROM public.turno_sesiones s
  WHERE s.turno_id=v_sesion.turno_id AND s.id<>v_sesion.id
    AND s.numero_dia<v_sesion.numero_dia
    AND s.estado NOT IN ('COMPLETADA','CANCELADA','CERRADA_OPERATIVAMENTE')
  ORDER BY s.numero_dia DESC LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'No puede abrirse la jornada: el día operativo anterior sigue sin completar.'
      USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.almacenes a
    WHERE a.id=v_sesion.almacen_id AND a.tipo='minorista'
  ) AND NOT EXISTS (
    SELECT 1 FROM public.turno_jornada_inventario_cortes c
    WHERE c.turno_sesion_id=v_sesion.id
      AND c.tipo='INICIAL'
      AND c.estado='CONFIRMADO'
  ) THEN
    RAISE EXCEPTION 'Antes de iniciar, completa y confirma el inventario inicial o la recepción física de la entrega.'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (SELECT 1 FROM public.turno_tramos t
      WHERE t.turno_sesion_id=v_sesion.id AND t.estado='ACTIVO') THEN
    RAISE EXCEPTION 'La jornada ya tiene un tramo activo.' USING ERRCODE = '23505';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.turno_sesiones s
    JOIN public.turno_tramos t ON t.turno_sesion_id=s.id
    WHERE s.almacen_id=v_sesion.almacen_id AND s.id<>v_sesion.id
      AND s.bloque='JORNADA' AND s.estado='EN_CURSO' AND t.estado='ACTIVO'
  ) THEN
    RAISE EXCEPTION 'Una jornada operativa anterior sigue activa para este almacén.' USING ERRCODE='23505';
  END IF;
  IF EXISTS (SELECT 1 FROM public.turno_tramos t WHERE t.usuario_id=auth.uid() AND t.estado='ACTIVO') THEN
    RAISE EXCEPTION 'La persona ya tiene otra jornada o sesión activa.' USING ERRCODE = '23505';
  END IF;
  INSERT INTO public.turno_tramos(turno_sesion_id,turno_id,usuario_id,tipo,estado)
  VALUES (v_sesion.id,v_sesion.turno_id,auth.uid(),'NORMAL','ACTIVO')
  RETURNING * INTO v_tramo;
  UPDATE public.turno_sesiones SET estado='EN_CURSO',updated_at=now() WHERE id=v_sesion.id;
  UPDATE public.turnos SET estado='ABIERTO',estado_maestro='EN_CURSO',
    apertura_real=coalesce(apertura_real,now()),actualizado_en=now()
  WHERE id=v_sesion.turno_id;
  INSERT INTO public.turno_eventos(turno_id,turno_sesion_id,turno_tramo_id,actor_user_id,tipo,payload)
  VALUES (v_sesion.turno_id,v_sesion.id,v_tramo.id,auth.uid(),
    CASE WHEN v_ahora_minuto=v_programacion.hora_inicio_prevista
      THEN 'JORNADA_INICIADA' ELSE 'JORNADA_INICIADA_CON_EXCEPCION' END,
    jsonb_build_object('fecha_programada',v_programacion.fecha,
      'fecha_real',v_local::date,'apertura_retroactiva',v_local::date>v_programacion.fecha,
      'hora_programada',v_programacion.hora_inicio_prevista,
      'hora_real',v_ahora_minuto,'zona_horaria',v_programacion.zona_horaria,
      'motivo',nullif(trim(p_motivo_excepcion),'')));
  INSERT INTO public.turno_jornada_eventos
    (almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues)
  VALUES (v_programacion.almacen_id,v_programacion.id,auth.uid(),
    CASE WHEN v_ahora_minuto=v_programacion.hora_inicio_prevista
      THEN 'JORNADA_INICIADA' ELSE 'JORNADA_INICIADA_CON_EXCEPCION' END,
    nullif(trim(p_motivo_excepcion),''),
    jsonb_build_object('estado_sesion',v_sesion.estado),
    jsonb_build_object('estado_sesion','EN_CURSO','tramo_id',v_tramo.id,'hora_real',v_ahora_minuto));
  RETURN v_tramo;
END;
$function$$legacy13$;
 EXECUTE 'REVOKE EXECUTE ON FUNCTION public.bc5_iniciar_jornada(uuid,text) FROM PUBLIC,anon';
 EXECUTE 'GRANT EXECUTE ON FUNCTION public.bc5_iniciar_jornada(uuid,text) TO authenticated,service_role';
 END IF;
 IF to_regprocedure('public.bc7_confirmar_cambios_precio_conteo(uuid,jsonb)') IS NULL THEN
 EXECUTE $legacy14$CREATE OR REPLACE FUNCTION public.bc7_confirmar_cambios_precio_conteo(p_turno_sesion_id uuid, p_conteos jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_program public.turno_jornada_programacion;
  v_change public.turno_jornada_cambios_precio;
  v_item jsonb;
  v_product_id uuid;
  v_counted numeric;
  v_expected numeric;
  v_sold_before numeric;
  v_previous_sold numeric;
  v_pending integer;
  v_confirmed integer:=0;
  v_before jsonb:='[]'::jsonb;
  v_after jsonb:='[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión.' USING ERRCODE='42501';
  END IF;
  IF p_conteos IS NULL OR jsonb_typeof(p_conteos)<>'array' OR jsonb_array_length(p_conteos)=0 THEN
    RAISE EXCEPTION 'Debes contar todos los productos pendientes.' USING ERRCODE='22023';
  END IF;
  IF EXISTS(
    SELECT 1 FROM jsonb_array_elements(p_conteos) x(value)
    WHERE jsonb_typeof(x.value)<>'object'
      OR coalesce(x.value->>'producto_id','') !~* '^[0-9a-f-]{36}$'
      OR coalesce(x.value->>'cantidad','') !~ '^([0-9]+([.][0-9]{1,4})?|[.][0-9]{1,4})$'
      OR (x.value->>'cantidad')::numeric<0
  ) THEN
    RAISE EXCEPTION 'Todas las cantidades deben ser válidas y no negativas.' USING ERRCODE='22023';
  END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(p_conteos))
     <> (SELECT count(DISTINCT (x.value->>'producto_id')::uuid) FROM jsonb_array_elements(p_conteos) x(value)) THEN
    RAISE EXCEPTION 'No repitas un producto en el conteo.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_s FROM public.turno_sesiones WHERE id=p_turno_sesion_id FOR UPDATE;
  IF NOT FOUND OR v_s.bloque<>'JORNADA' OR v_s.estado<>'EN_CURSO'
     OR NOT EXISTS(
       SELECT 1 FROM public.turno_tramos tr
       WHERE tr.turno_sesion_id=v_s.id AND tr.usuario_id=auth.uid() AND tr.estado='ACTIVO'
     ) THEN
    RAISE EXCEPTION 'Solo la dependienta que está trabajando en esta Jornada puede confirmar el conteo.' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_program FROM public.turno_jornada_programacion WHERE id=v_s.jornada_programacion_id;

  PERFORM 1 FROM public.turno_jornada_cambios_precio
  WHERE turno_sesion_id=v_s.id AND estado='PENDIENTE_CONTEO'
  FOR UPDATE;
  SELECT count(*)::integer INTO v_pending
  FROM public.turno_jornada_cambios_precio
  WHERE turno_sesion_id=v_s.id AND estado='PENDIENTE_CONTEO';

  IF v_pending=0 OR v_pending<>(SELECT count(*) FROM jsonb_array_elements(p_conteos)) THEN
    RAISE EXCEPTION 'Debes contar todos los productos pendientes en una sola confirmación.' USING ERRCODE='23514';
  END IF;

  FOR v_change IN
    SELECT * FROM public.turno_jornada_cambios_precio
    WHERE turno_sesion_id=v_s.id AND estado='PENDIENTE_CONTEO'
    ORDER BY producto_id,creado_en
    FOR UPDATE
  LOOP
    v_product_id:=v_change.producto_id;
    SELECT x.value,(x.value->>'cantidad')::numeric INTO v_item,v_counted
    FROM jsonb_array_elements(p_conteos) x(value)
    WHERE (x.value->>'producto_id')::uuid=v_product_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Falta contar el producto %.',v_product_id USING ERRCODE='23514';
    END IF;

    SELECT coalesce(s.cantidad_actual,0)::numeric INTO v_expected
    FROM public.bc7_jornada_saldos_operativos(v_s.id) s
    WHERE s.producto_id=v_product_id;
    v_expected:=coalesce(v_expected,0);
    SELECT coalesce(sum(c.unidades_vendidas_precio_anterior),0)::numeric
      INTO v_previous_sold
    FROM public.turno_jornada_cambios_precio c
    WHERE c.turno_sesion_id=v_s.id AND c.producto_id=v_product_id AND c.estado='APLICADO';
    v_sold_before:=greatest(0,v_expected-v_counted-coalesce(v_previous_sold,0));

    IF v_sold_before>0 AND coalesce((v_item->>'confirmar_venta_precio_anterior')::boolean,false) IS NOT TRUE THEN
      RAISE EXCEPTION 'El conteo detecta % unidad(es) menos que el saldo teórico. Confirma expresamente que fueron vendidas antes del cambio; si corresponden a rotura, merma o error de conteo, registra la incidencia o corrige el conteo antes de continuar.',v_sold_before
        USING ERRCODE='23514';
    END IF;

    PERFORM set_config('app.bc_product_values_source','JORNADA_CORRECTION',true);
    PERFORM set_config('app.bc_product_values_session_id',v_s.id::text,true);
    PERFORM set_config('app.bc_product_values_comment','Cambio de precio/costo confirmado tras conteo físico obligatorio.',true);

    UPDATE public.productos
    SET precio_normal=v_change.precio_nuevo,
        costo_unitario_referencia=coalesce(v_change.costo_nuevo,costo_unitario_referencia)
    WHERE id=v_product_id
      AND activo=true
      AND producto_padre_id IS NULL
      AND precio_normal=v_change.precio_anterior
      AND (v_change.costo_nuevo IS NULL OR costo_unitario_referencia IS NOT DISTINCT FROM v_change.costo_anterior);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'El precio o costo de catálogo de % cambió desde que se solicitó. No se aplicó ningún cambio; Administración debe revisar el caso.',v_product_id USING ERRCODE='40001';
    END IF;

    UPDATE public.turno_jornada_cambios_precio
    SET estado='APLICADO',
        stock_sistema=v_expected,
        stock_contado=v_counted,
        unidades_vendidas_precio_anterior=v_sold_before,
        confirmado_por=auth.uid(),
        confirmado_en=now()
    WHERE id=v_change.id;

    v_before:=v_before||jsonb_build_array(jsonb_build_object(
      'producto_id',v_product_id,
      'precio_anterior',v_change.precio_anterior,
      'costo_anterior',v_change.costo_anterior,
      'stock_sistema',v_expected
    ));
    v_after:=v_after||jsonb_build_array(jsonb_build_object(
      'producto_id',v_product_id,
      'precio_nuevo',v_change.precio_nuevo,
      'costo_nuevo',v_change.costo_nuevo,
      'stock_contado',v_counted,
      'unidades_vendidas_precio_anterior',v_sold_before
    ));
    v_confirmed:=v_confirmed+1;
  END LOOP;

  INSERT INTO public.turno_jornada_eventos(
    almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues
  ) VALUES(
    v_s.almacen_id,v_program.id,auth.uid(),'CAMBIOS_PRECIO_APLICADOS',
    'Conteo físico obligatorio confirmado por la dependienta.',
    v_before,
    jsonb_build_object('cambios',v_after,'productos_aplicados',v_confirmed)
  );

  RETURN jsonb_build_object(
    'ok',true,
    'productos_aplicados',v_confirmed,
    'catalogo_actualizado',true,
    'ventas_anteriores_conservan_precio',true
  );
END;
$function$$legacy14$;
 EXECUTE 'REVOKE EXECUTE ON FUNCTION public.bc7_confirmar_cambios_precio_conteo(uuid,jsonb) FROM PUBLIC,anon';
 EXECUTE 'GRANT EXECUTE ON FUNCTION public.bc7_confirmar_cambios_precio_conteo(uuid,jsonb) TO authenticated,service_role';
 END IF;
END $qa$;
SET check_function_bodies=on;
