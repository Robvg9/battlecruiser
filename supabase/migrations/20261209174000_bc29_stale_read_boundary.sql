-- BC-29: stale sessions must lose operational reads and private conversation access.
-- Private membership remains sufficient for an active account even if its role
-- cannot open general communications. Do not change login/profile status probes.
CREATE OR REPLACE FUNCTION public._es_participante(p_conversacion_id uuid,p_usuario_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public,pg_temp AS $f$
DECLARE tipo text;
BEGIN
 IF p_usuario_id IS NULL OR p_usuario_id IS DISTINCT FROM auth.uid() OR NOT EXISTS(
  SELECT 1 FROM public.usuarios u JOIN public.roles r ON r.id=u.role_id AND r.activo
  JOIN auth.users au ON au.id=u.id WHERE u.id=p_usuario_id AND u.activo
   AND NOT coalesce(u.archivado,false)
   AND NOT coalesce((au.raw_app_meta_data->>'bc_password_change_required')::boolean,false)
 ) THEN RETURN false; END IF;
 SELECT c.tipo INTO tipo FROM public.conversaciones c WHERE c.id=p_conversacion_id;
 IF tipo IS NULL THEN RETURN false; END IF;
 IF tipo='GENERAL' THEN RETURN public.tiene_permiso('comunicacion','ver'); END IF;
 RETURN EXISTS(SELECT 1 FROM public.participantes_conversacion pc WHERE pc.conversacion_id=p_conversacion_id AND pc.usuario_id=p_usuario_id);
END $f$;
REVOKE ALL ON FUNCTION public._es_participante(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public._es_participante(uuid,uuid) TO service_role;

DO $patch$
DECLARE d text; anchor text:='WHERE auth.uid() IS NOT NULL';
BEGIN
 SELECT pg_get_functiondef('public.bc7_mis_cambios_precio_pendientes()'::regprocedure) INTO d;
 IF (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'BC29 price read anchor drift'; END IF;
 EXECUTE replace(d,anchor,anchor||' AND public.tiene_permiso(''turnos'',''ver'')');
END $patch$;

DO $patch$
DECLARE d text; anchor text:='  -- Fuente de verdad moderna:';
BEGIN
 SELECT pg_get_functiondef('public.turno_actual_usuario()'::regprocedure) INTO d;
 IF (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'BC29 self turn anchor drift'; END IF;
 EXECUTE replace(d,anchor,'  IF NOT public.tiene_permiso(''turnos'',''ver'') THEN RETURN NULL; END IF;'||chr(10)||anchor);
END $patch$;
