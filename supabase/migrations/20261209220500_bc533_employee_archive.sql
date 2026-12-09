-- BC533: archive has a durable, retryable cross-project state. No balances
-- or historical rows are changed. A linked archive is initiated from BC.
CREATE TABLE private.bc_employee_archive_sync (
 usuario_id uuid PRIMARY KEY REFERENCES public.usuarios(id),
 cc_perfil_id uuid NOT NULL,
 estado text NOT NULL CHECK(estado IN ('PENDIENTE','CONFIRMADO')),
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
   ON CONFLICT(usuario_id) DO UPDATE SET cc_perfil_id=excluded.cc_perfil_id,estado='PENDIENTE',
    solicitado_por=excluded.solicitado_por,solicitado_en=now(),confirmado_en=NULL;
  END IF;
 ELSIF OLD.archivado IS TRUE AND NOT coalesce(NEW.archivado,false) THEN
  IF EXISTS(SELECT 1 FROM private.bc_employee_archive_sync WHERE usuario_id=OLD.id AND estado='PENDIENTE') THEN
   RAISE EXCEPTION 'Completa la sincronización con CuevaCoin antes de restaurar.' USING ERRCODE='23514';
  END IF;
  NEW.activo:=false;
 END IF;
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
 IF u.archivado AND j.usuario_id IS NOT NULL THEN v_cc:=j.cc_perfil_id;
 ELSE SELECT cc_perfil_id INTO v_cc FROM public.bc_cuevacoin_vinculos WHERE bc_usuario_id=u.id AND activo; END IF;
 RETURN jsonb_build_object('usuario_id',u.id,'archivado',coalesce(u.archivado,false),'cc_perfil_id',v_cc,'estado_sync',j.estado);
END $f$;
CREATE FUNCTION public.bc7_employee_archive_confirm(p_usuario_id uuid,p_cc_perfil_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public,pg_temp AS $f$
BEGIN
 IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() OR NOT public.tiene_permiso('usuarios','editar') THEN
  RAISE EXCEPTION 'Solo el Dueño puede confirmar el archivado.' USING ERRCODE='42501'; END IF;
 PERFORM 1 FROM public.usuarios WHERE id=p_usuario_id AND archivado AND NOT activo FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'La cuenta no está archivada en BattleCruiser.' USING ERRCODE='23514'; END IF;
 UPDATE private.bc_employee_archive_sync SET estado='CONFIRMADO',confirmado_en=coalesce(confirmado_en,now())
 WHERE usuario_id=p_usuario_id AND cc_perfil_id=p_cc_perfil_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'El vínculo del archivado no coincide.' USING ERRCODE='23514'; END IF;
 RETURN jsonb_build_object('ok',true);
END $f$;
REVOKE ALL ON FUNCTION public.bc7_employee_archive_context(uuid),public.bc7_employee_archive_confirm(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bc7_employee_archive_context(uuid),public.bc7_employee_archive_confirm(uuid,uuid) TO authenticated,service_role;

-- Blocking stale archived identities on direct Data API calls (not a claim
-- of immediate erasure of information already cached on an offline device).
CREATE FUNCTION public.bc_archived_actor_denied() RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO public,pg_temp AS $f$
BEGIN
 IF auth.uid() IS NOT NULL AND EXISTS(SELECT 1 FROM public.usuarios WHERE id=auth.uid() AND archivado) THEN
  RAISE EXCEPTION 'Cuenta archivada.' USING ERRCODE='42501'; END IF;
END $f$;
REVOKE ALL ON FUNCTION public.bc_archived_actor_denied() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bc_archived_actor_denied() TO anon,authenticated,service_role;
-- The deployment must verify no prior pre-request hook before enabling this.
