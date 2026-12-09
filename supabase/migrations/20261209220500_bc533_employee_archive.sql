-- BC533: archive has a durable, retryable cross-project state. No balances
-- or historical rows are changed. A linked archive is initiated from BC.
CREATE TABLE private.bc_employee_archive_sync (
 usuario_id uuid PRIMARY KEY REFERENCES public.usuarios(id),
 cc_perfil_id uuid NOT NULL,
 archivo_id uuid NOT NULL DEFAULT gen_random_uuid(),
 estado text NOT NULL CHECK(estado IN ('PENDIENTE','CONFIRMADO','RESTAURANDO','RESTAURADO')),
 solicitado_por uuid NOT NULL,
 solicitado_en timestamptz NOT NULL DEFAULT now(),
 confirmado_en timestamptz
);
ALTER TABLE private.bc_employee_archive_sync ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.bc_employee_archive_sync FROM PUBLIC,anon,authenticated;

CREATE FUNCTION private.bc_employee_archive_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public,pg_temp AS $f$
DECLARE v_cc uuid; v_role text;
BEGIN
 IF NEW.archivado IS TRUE AND NOT coalesce(OLD.archivado,false) THEN
  SELECT nombre INTO v_role FROM public.roles WHERE id=OLD.role_id;
  IF OLD.id=auth.uid() OR lower(coalesce(v_role,'')) IN ('dueño','admin','administrador') THEN
   RAISE EXCEPTION 'No se puede archivar una cuenta administrativa.' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM public.turno_tramos WHERE usuario_id=OLD.id AND estado='ACTIVO')
   OR EXISTS(SELECT 1 FROM public.turno_asignaciones a JOIN public.turno_sesiones s ON s.id=a.turno_sesion_id
     JOIN public.turnos t ON t.id=s.turno_id WHERE a.usuario_id=OLD.id AND a.retirado_at IS NULL
     AND coalesce(t.estado_maestro,t.estado) NOT IN ('CERRADO','CANCELADO') AND s.estado NOT IN ('COMPLETADA','CANCELADA'))
   OR EXISTS(SELECT 1 FROM public.turno_jornada_programacion p JOIN public.turnos t ON t.id=p.turno_id
     WHERE p.responsable_id=OLD.id AND p.trabaja AND p.estado<>'CANCELADA'
     AND coalesce(t.estado_maestro,t.estado) NOT IN ('CERRADO','CANCELADO'))
   THEN RAISE EXCEPTION 'Cierra o reasigna las jornadas activas y programadas antes de archivar.' USING ERRCODE='23514';
  END IF;
  IF EXISTS(SELECT 1 FROM public.bc_nomina_salarios WHERE usuario_id=OLD.id AND estado<>'PAGADO')
   OR EXISTS(SELECT 1 FROM public.gastos WHERE beneficiario_usuario_id=OLD.id AND categoria_nomina='SALARIOS' AND estado='PENDIENTE')
   THEN RAISE EXCEPTION 'Hay salarios o retiros pendientes. Liquídalos antes de archivar.' USING ERRCODE='23514';
  END IF;
  NEW.activo:=false;
  SELECT cc_perfil_id INTO v_cc FROM public.bc_cuevacoin_vinculos WHERE bc_usuario_id=OLD.id AND activo FOR SHARE;
  IF v_cc IS NOT NULL THEN
   IF auth.uid() IS NULL OR NOT public.tiene_permiso('usuarios','editar') OR NOT public.bc_actor_is_admin() THEN
    RAISE EXCEPTION 'Solo el Dueño puede coordinar una cuenta vinculada.' USING ERRCODE='42501';
   END IF;
   INSERT INTO private.bc_employee_archive_sync(usuario_id,cc_perfil_id,estado,solicitado_por)
    VALUES(OLD.id,v_cc,'PENDIENTE',auth.uid())
   ON CONFLICT(usuario_id) DO UPDATE SET cc_perfil_id=excluded.cc_perfil_id,estado='PENDIENTE',archivo_id=gen_random_uuid(),
    solicitado_por=excluded.solicitado_por,solicitado_en=now(),confirmado_en=NULL;
  END IF;
 ELSIF OLD.archivado IS TRUE AND NOT coalesce(NEW.archivado,false) THEN
  IF EXISTS(SELECT 1 FROM private.bc_employee_archive_sync WHERE usuario_id=OLD.id AND estado IN ('PENDIENTE','CONFIRMADO')) THEN
   RAISE EXCEPTION 'Completa la restauración coordinada con CuevaCoin.' USING ERRCODE='23514';
  END IF;
  NEW.activo:=false;
 END IF;
 IF NEW.activo IS TRUE AND EXISTS(SELECT 1 FROM private.bc_employee_archive_sync WHERE usuario_id=OLD.id AND estado IN ('PENDIENTE','CONFIRMADO','RESTAURANDO')) THEN
  RAISE EXCEPTION 'Completa la sincronización antes de activar.' USING ERRCODE='23514';END IF;
 IF NEW.archivado IS TRUE THEN NEW.activo:=false; END IF;
 RETURN NEW;
END $f$;
REVOKE ALL ON FUNCTION private.bc_employee_archive_guard() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER bc_employee_archive_guard BEFORE UPDATE OF archivado,activo ON public.usuarios
 FOR EACH ROW EXECUTE FUNCTION private.bc_employee_archive_guard();

CREATE FUNCTION public.bc7_employee_archive_context(p_usuario_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO public,pg_temp AS $f$
DECLARE u public.usuarios%ROWTYPE; j private.bc_employee_archive_sync%ROWTYPE; v_cc uuid;
BEGIN
 IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() OR NOT public.tiene_permiso('usuarios','editar') THEN
  RAISE EXCEPTION 'Solo el Dueño puede coordinar el archivado.' USING ERRCODE='42501'; END IF;
 SELECT * INTO STRICT u FROM public.usuarios WHERE id=p_usuario_id;
 SELECT * INTO j FROM private.bc_employee_archive_sync WHERE usuario_id=u.id;
 IF j.usuario_id IS NOT NULL AND j.estado IN ('PENDIENTE','CONFIRMADO','RESTAURANDO') THEN v_cc:=j.cc_perfil_id;
 ELSE SELECT cc_perfil_id INTO v_cc FROM public.bc_cuevacoin_vinculos WHERE bc_usuario_id=u.id AND activo; END IF;
 RETURN jsonb_build_object('usuario_id',u.id,'archivado',coalesce(u.archivado,false),'cc_perfil_id',v_cc,'estado_sync',j.estado,'archivo_id',j.archivo_id);
END $f$;
CREATE FUNCTION public.bc7_employee_archive_confirm(p_usuario_id uuid,p_cc_perfil_id uuid,p_archivo_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public,pg_temp AS $f$
BEGIN
 IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() OR NOT public.tiene_permiso('usuarios','editar') THEN
  RAISE EXCEPTION 'Solo el Dueño puede confirmar el archivado.' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public.usuarios WHERE id=p_usuario_id AND archivado AND NOT activo FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'La cuenta no está archivada en BattleCruiser.' USING ERRCODE='23514'; END IF;
 UPDATE private.bc_employee_archive_sync SET estado='CONFIRMADO',confirmado_en=coalesce(confirmado_en,now())
 WHERE usuario_id=p_usuario_id AND cc_perfil_id=p_cc_perfil_id AND archivo_id=p_archivo_id AND estado IN ('PENDIENTE','CONFIRMADO');
 IF NOT FOUND THEN RAISE EXCEPTION 'El vínculo del archivado no coincide.' USING ERRCODE='23514'; END IF;
 RETURN jsonb_build_object('ok',true);
END $f$;
REVOKE ALL ON FUNCTION public.bc7_employee_archive_context(uuid),public.bc7_employee_archive_confirm(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bc7_employee_archive_context(uuid),public.bc7_employee_archive_confirm(uuid,uuid,uuid) TO authenticated,service_role;

-- Deny stale archived identities in REST (including SECURITY DEFINER RPCs)
-- and RLS for Storage/Realtime/GraphQL. No grants to anon on definer helper.
CREATE FUNCTION public.bc_archived_actor_allowed() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public,pg_temp AS $f$
 SELECT NOT EXISTS(SELECT 1 FROM public.usuarios WHERE id=auth.uid() AND (archivado OR activo IS FALSE))
$f$;
REVOKE ALL ON FUNCTION public.bc_archived_actor_allowed() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bc_archived_actor_allowed() TO authenticated,service_role;
CREATE FUNCTION public.bc_archive_request_guard() RETURNS void
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path TO public,pg_temp AS $f$
BEGIN
 IF current_user='authenticated' THEN
  IF NOT public.bc_archived_actor_allowed() THEN
   RAISE EXCEPTION 'Cuenta inactiva o archivada.' USING ERRCODE='42501';
  END IF;
 END IF;
END $f$;
REVOKE ALL ON FUNCTION public.bc_archive_request_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bc_archive_request_guard() TO anon,authenticated,service_role;
DO $rls$
DECLARE r record;
BEGIN
 FOR r IN SELECT n.nspname,c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE c.relrowsecurity AND c.relkind IN ('r','p') AND (n.nspname='public' OR (n.nspname='storage' AND c.relname='objects'))
 LOOP EXECUTE format('CREATE POLICY bc533_archived_actor_guard ON %I.%I AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.bc_archived_actor_allowed())) WITH CHECK ((SELECT public.bc_archived_actor_allowed()))',r.nspname,r.relname);END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticator') THEN
  IF EXISTS(SELECT 1 FROM pg_db_role_setting s JOIN pg_roles pr ON pr.oid=s.setrole WHERE pr.rolname='authenticator' AND array_to_string(s.setconfig,',') LIKE '%pgrst.db_pre_request=%') THEN
   RAISE EXCEPTION 'Existing PostgREST pre-request hook must be composed, not replaced';END IF;
  EXECUTE 'ALTER ROLE authenticator SET pgrst.db_pre_request = ''public.bc_archive_request_guard''';
  PERFORM pg_notify('pgrst','reload config');
 END IF;
END $rls$;

CREATE FUNCTION public.bc7_employee_restore_transition(p_usuario_id uuid,p_cc_perfil_id uuid,p_archivo_id uuid,p_accion text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public,pg_temp AS $f$
DECLARE u public.usuarios%ROWTYPE; j private.bc_employee_archive_sync%ROWTYPE;
BEGIN
 IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() OR NOT public.tiene_permiso('usuarios','editar') THEN
  RAISE EXCEPTION 'Solo el Dueño puede restaurar cuentas vinculadas.' USING ERRCODE='42501';END IF;
 SELECT * INTO STRICT u FROM public.usuarios WHERE id=p_usuario_id FOR UPDATE;
 SELECT * INTO STRICT j FROM private.bc_employee_archive_sync WHERE usuario_id=u.id FOR UPDATE;
 IF j.cc_perfil_id IS DISTINCT FROM p_cc_perfil_id OR j.archivo_id IS DISTINCT FROM p_archivo_id OR u.activo THEN RAISE EXCEPTION 'Estado del vínculo incompatible.' USING ERRCODE='23514';END IF;
 IF p_accion='INICIAR' AND j.estado IN ('CONFIRMADO','RESTAURANDO') THEN
  UPDATE private.bc_employee_archive_sync SET estado='RESTAURANDO' WHERE usuario_id=u.id;
  IF u.archivado THEN PERFORM public.restaurar_usuario(u.id); END IF;
 ELSIF p_accion='FINALIZAR' AND j.estado IN ('RESTAURANDO','RESTAURADO') AND NOT u.archivado THEN
  UPDATE private.bc_employee_archive_sync SET estado='RESTAURADO' WHERE usuario_id=u.id;
 ELSE RAISE EXCEPTION 'Transición de restauración inválida.' USING ERRCODE='23514';END IF;
 RETURN jsonb_build_object('ok',true);
END $f$;
REVOKE ALL ON FUNCTION public.bc7_employee_restore_transition(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bc7_employee_restore_transition(uuid,uuid,uuid,text) TO authenticated,service_role;

-- Serialize new responsibility with the user's archive update. Historical
-- corrections and withdrawals of assignments are not new assignments.
CREATE FUNCTION private.bc533_require_active_assignment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public,pg_temp AS $f$
DECLARE v_id uuid; v_require boolean:=false;
BEGIN
 IF TG_TABLE_NAME='turno_asignaciones' THEN
  v_id:=NEW.usuario_id; v_require:=NEW.retirado_at IS NULL;
 ELSIF TG_TABLE_NAME='turno_jornada_programacion' THEN
  v_id:=NEW.responsable_id; v_require:=NEW.trabaja AND NEW.estado<>'CANCELADA';
 ELSE
  v_id:=NEW.usuario_id; v_require:=NEW.estado='ACTIVO';
 END IF;
 IF v_require AND v_id IS NOT NULL THEN
  PERFORM 1 FROM public.usuarios WHERE id=v_id AND activo AND NOT coalesce(archivado,false) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'La persona asignada no está activa.' USING ERRCODE='23514';END IF;
 END IF;
 RETURN NEW;
END $f$;
REVOKE ALL ON FUNCTION private.bc533_require_active_assignment() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER bc533_active_assignment BEFORE INSERT OR UPDATE OF usuario_id,retirado_at ON public.turno_asignaciones FOR EACH ROW EXECUTE FUNCTION private.bc533_require_active_assignment();
CREATE TRIGGER bc533_active_responsible BEFORE INSERT OR UPDATE OF responsable_id,trabaja ON public.turno_jornada_programacion FOR EACH ROW EXECUTE FUNCTION private.bc533_require_active_assignment();
CREATE TRIGGER bc533_active_tranche BEFORE INSERT OR UPDATE OF usuario_id,estado ON public.turno_tramos FOR EACH ROW EXECUTE FUNCTION private.bc533_require_active_assignment();

-- A confirmed payroll identity may not be silently swapped while CC keeps
-- its reciprocal registry. A future audited rebind flow must coordinate both
-- sides; unchanged mappings and new mappings remain supported.
CREATE FUNCTION private.bc533_protect_confirmed_mapping() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public,pg_temp AS $f$
BEGIN
 IF OLD.activo AND (TG_OP='DELETE' OR NEW.bc_usuario_id IS DISTINCT FROM OLD.bc_usuario_id
   OR NEW.cc_perfil_id IS DISTINCT FROM OLD.cc_perfil_id OR NOT coalesce(NEW.activo,false)) THEN
  RAISE EXCEPTION 'El vínculo confirmado requiere una corrección coordinada con CuevaCoin; no puede sustituirse directamente.' USING ERRCODE='23514';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $f$;
REVOKE ALL ON FUNCTION private.bc533_protect_confirmed_mapping() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER bc533_confirmed_mapping_guard BEFORE UPDATE OF bc_usuario_id,cc_perfil_id,activo OR DELETE ON public.bc_cuevacoin_vinculos
 FOR EACH ROW EXECUTE FUNCTION private.bc533_protect_confirmed_mapping();
