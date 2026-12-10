-- F-03: a previously inactive/archived account must sign in again after
-- activation. A refreshed JWT from an old Auth session is not a new session.
CREATE TABLE private.bc_archive_session_fence (
 usuario_id uuid PRIMARY KEY,
 fresh_after timestamptz NOT NULL
);
ALTER TABLE private.bc_archive_session_fence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.bc_archive_session_fence FROM PUBLIC,anon,authenticated,service_role;
INSERT INTO private.bc_archive_session_fence(usuario_id,fresh_after)
 SELECT id,clock_timestamp() FROM public.usuarios WHERE archivado OR activo IS FALSE;
CREATE FUNCTION private.bc_block_f_session_fence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,pg_temp AS $f$
BEGIN
 IF (coalesce(OLD.archivado,false) OR OLD.activo IS FALSE) IS DISTINCT FROM
    (coalesce(NEW.archivado,false) OR NEW.activo IS FALSE) THEN
  INSERT INTO private.bc_archive_session_fence(usuario_id,fresh_after)
   VALUES(NEW.id,clock_timestamp()) ON CONFLICT(usuario_id) DO UPDATE SET fresh_after=excluded.fresh_after;
 END IF;
 RETURN NEW;
END $f$;
REVOKE ALL ON FUNCTION private.bc_block_f_session_fence() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER bc_block_f_session_fence AFTER UPDATE OF archivado,activo ON public.usuarios
 FOR EACH ROW EXECUTE FUNCTION private.bc_block_f_session_fence();
CREATE OR REPLACE FUNCTION public.bc_archived_actor_allowed() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO pg_catalog,pg_temp AS $f$
 SELECT NOT EXISTS(SELECT 1 FROM public.usuarios WHERE id=auth.uid() AND (archivado OR activo IS FALSE))
 AND NOT EXISTS (
  SELECT 1 FROM private.bc_archive_session_fence f WHERE f.usuario_id=auth.uid()
  AND NOT EXISTS (
   SELECT 1 FROM auth.sessions s WHERE s.user_id=f.usuario_id
    AND s.id::text=auth.jwt()->>'session_id'
    AND s.created_at>f.fresh_after
    AND (s.not_after IS NULL OR s.not_after>now())
  )
 )
$f$;
-- Existing REST hook and restrictive RLS policies call the same guard.
