-- F-02. Do not change previous migration history. Fail closed until a
-- dedicated random 32-byte bridge key is provisioned privately in both projects.
-- The CC release acknowledgement is separate from the already-restored state.
ALTER TABLE private.bc_employee_archive_sync ADD COLUMN cc_release_confirmed boolean NOT NULL DEFAULT false;
CREATE FUNCTION private.bc_block_f_reset_release() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,pg_temp AS $f$
BEGIN
 IF NEW.estado IN ('PENDIENTE','RESTAURANDO') THEN NEW.cc_release_confirmed:=false;END IF;
 RETURN NEW;
END $f$;
REVOKE ALL ON FUNCTION private.bc_block_f_reset_release() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER bc_block_f_reset_release BEFORE INSERT OR UPDATE OF estado,archivo_id
 ON private.bc_employee_archive_sync FOR EACH ROW EXECUTE FUNCTION private.bc_block_f_reset_release();
CREATE FUNCTION private.bc_block_f_release_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,pg_temp AS $f$
BEGIN
 IF NEW.activo IS TRUE AND OLD.activo IS DISTINCT FROM NEW.activo AND EXISTS (
  SELECT 1 FROM private.bc_employee_archive_sync j WHERE j.usuario_id=NEW.id AND NOT j.cc_release_confirmed
 ) THEN RAISE EXCEPTION 'Completa la confirmación final de CuevaCoin antes de activar.' USING ERRCODE='23514';END IF;
 RETURN NEW;
END $f$;
REVOKE ALL ON FUNCTION private.bc_block_f_release_guard() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER bc_block_f_release_guard BEFORE UPDATE OF activo ON public.usuarios
 FOR EACH ROW EXECUTE FUNCTION private.bc_block_f_release_guard();

CREATE TABLE private.bc_archive_bridge_key (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 secret bytea NOT NULL CHECK(octet_length(secret)=32)
);
ALTER TABLE private.bc_archive_bridge_key ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.bc_archive_bridge_key FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION private.bc_block_f_assert_receipt(p_usuario_id uuid,p_cc_perfil_id uuid,p_archivo_id uuid,p_accion text,p_receipt text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,pg_temp AS $f$
DECLARE v_key bytea; v_expected bytea;
BEGIN
 IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() OR NOT public.tiene_permiso('usuarios','editar') THEN
  RAISE EXCEPTION 'Operación no autorizada.' USING ERRCODE='42501';END IF;
 IF p_usuario_id IS NULL OR p_cc_perfil_id IS NULL OR p_archivo_id IS NULL OR
  p_accion IS NULL OR p_accion NOT IN ('ARCHIVAR','FINALIZAR_RESTAURACION','LIBERAR_RESTAURACION') OR
  p_receipt IS NULL OR p_receipt !~ '^[0-9a-f]{64}$' THEN
  RAISE EXCEPTION 'Confirmación de servidor inválida.' USING ERRCODE='42501';END IF;
 SELECT secret INTO v_key FROM private.bc_archive_bridge_key WHERE singleton;
 IF NOT FOUND THEN RAISE EXCEPTION 'Puente de confirmación no configurado.' USING ERRCODE='42501';END IF;
 v_expected:=extensions.hmac(convert_to('bc-cc-archive-v1|'||p_accion||'|'||p_usuario_id::text||'|'||p_cc_perfil_id::text||'|'||p_archivo_id::text,'UTF8'),v_key,'sha256');
 -- Compare a second digest rather than exposing a matching HMAC prefix.
 IF sha256(v_expected) IS DISTINCT FROM sha256(decode(p_receipt,'hex')) THEN
  RAISE EXCEPTION 'Confirmación de servidor inválida.' USING ERRCODE='42501';END IF;
END $f$;
REVOKE ALL ON FUNCTION private.bc_block_f_assert_receipt(uuid,uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
-- Keep the existing transitions and checks, but do not expose completion
-- without an independently authenticated CuevaCoin server receipt.
ALTER FUNCTION public.bc7_employee_archive_confirm(uuid,uuid,uuid) SET SCHEMA private;
REVOKE ALL ON FUNCTION private.bc7_employee_archive_confirm(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
ALTER FUNCTION public.bc7_employee_restore_transition(uuid,uuid,uuid,text) SET SCHEMA private;
REVOKE ALL ON FUNCTION private.bc7_employee_restore_transition(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.bc7_employee_restore_transition(p_usuario_id uuid,p_cc_perfil_id uuid,p_archivo_id uuid,p_accion text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,pg_temp AS $f$
BEGIN
 IF p_accion IS DISTINCT FROM 'INICIAR' THEN
  RAISE EXCEPTION 'La finalización exige confirmación de servidor.' USING ERRCODE='42501';END IF;
 RETURN private.bc7_employee_restore_transition(p_usuario_id,p_cc_perfil_id,p_archivo_id,p_accion);
END $f$;
REVOKE ALL ON FUNCTION public.bc7_employee_restore_transition(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.bc7_employee_restore_transition(uuid,uuid,uuid,text) TO authenticated;
CREATE FUNCTION public.bc_block_f_archive_receipt(p_usuario_id uuid,p_cc_perfil_id uuid,p_archivo_id uuid,p_accion text,p_receipt text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,pg_temp AS $f$
BEGIN
 PERFORM private.bc_block_f_assert_receipt(p_usuario_id,p_cc_perfil_id,p_archivo_id,p_accion,p_receipt);
 IF p_accion='ARCHIVAR' THEN
  RETURN private.bc7_employee_archive_confirm(p_usuario_id,p_cc_perfil_id,p_archivo_id);
 END IF;
 IF p_accion='FINALIZAR_RESTAURACION' THEN
  RETURN private.bc7_employee_restore_transition(p_usuario_id,p_cc_perfil_id,p_archivo_id,'FINALIZAR');
 END IF;
 -- Serialize with the existing user-state transitions and activation trigger.
 PERFORM 1 FROM public.usuarios WHERE id=p_usuario_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Usuario no encontrado.' USING ERRCODE='23514';END IF;
 UPDATE private.bc_employee_archive_sync SET cc_release_confirmed=true
 WHERE usuario_id=p_usuario_id AND cc_perfil_id=p_cc_perfil_id AND archivo_id=p_archivo_id AND estado='RESTAURADO';
 IF NOT FOUND THEN RAISE EXCEPTION 'Confirmación final incompatible.' USING ERRCODE='23514';END IF;
 RETURN jsonb_build_object('ok',true);
END $f$;
REVOKE ALL ON FUNCTION public.bc_block_f_archive_receipt(uuid,uuid,uuid,text,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.bc_block_f_archive_receipt(uuid,uuid,uuid,text,text) TO authenticated;
NOTIFY pgrst,'reload schema';
