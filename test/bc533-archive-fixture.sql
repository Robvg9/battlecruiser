-- Disposable compatibility fixture: legacy columns and canonical existing restore RPC.
ALTER TABLE public.usuarios ADD COLUMN IF NOT EXISTS archivado_en timestamptz,ADD COLUMN IF NOT EXISTS archivado_por uuid,ADD COLUMN IF NOT EXISTS motivo_archivo text;
CREATE OR REPLACE FUNCTION public.restaurar_usuario(p_usuario_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_archivado boolean;
  v_nombre text;
  v_actor uuid := auth.uid();
BEGIN
  IF NOT public.tiene_permiso('usuarios', 'editar') THEN
    RAISE EXCEPTION 'No tenés permiso para restaurar usuarios.' USING ERRCODE = '42501';
  END IF;

  SELECT u.nombre, COALESCE(u.archivado, false)
    INTO v_nombre, v_archivado
  FROM public.usuarios u
  WHERE u.id = p_usuario_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Usuario no encontrado.' USING ERRCODE = 'P0001';
  END IF;

  IF NOT v_archivado THEN
    RAISE EXCEPTION 'El usuario no está archivado.' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.usuarios
  SET
    archivado = false,
    archivado_en = NULL,
    archivado_por = NULL,
    motivo_archivo = NULL,
    activo = false
  WHERE id = p_usuario_id;

  PERFORM public.registrar_auditoria(
    'usuario_restauracion',
    'Usuario restaurado: ' || COALESCE(v_nombre, p_usuario_id::text) || ' (queda Inactivo).',
    'exito',
    p_usuario_id::text,
    NULL,
    jsonb_build_object(
      'usuario_id', p_usuario_id,
      'restaurado_por', v_actor
    )
  );
END;
$$;


-- The full production audit ledger is outside the disposable Jornada fixture.
-- Reproduce the actual public guard and capture the resulting event locally.
CREATE TABLE private.bc533_test_audit(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,tipo text,descripcion text,actor uuid,entidad text,payload jsonb);
CREATE FUNCTION public.registrar_auditoria(p_tipo text,p_descripcion text,p_estado text DEFAULT 'exito',p_entidad_id text DEFAULT NULL,p_idempotency_key uuid DEFAULT NULL,p_payload_resumen jsonb DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public,pg_temp AS $f$
DECLARE v_id bigint;
BEGIN
 IF auth.uid() IS NULL OR NOT public.tiene_permiso('auditoria','crear') THEN RAISE EXCEPTION 'No hay permiso de auditoría.' USING ERRCODE='42501';END IF;
 INSERT INTO private.bc533_test_audit(tipo,descripcion,actor,entidad,payload) VALUES(p_tipo,p_descripcion,auth.uid(),p_entidad_id,p_payload_resumen) RETURNING id INTO v_id;
 RETURN v_id;
END $f$;
REVOKE ALL ON FUNCTION public.registrar_auditoria(text,text,text,text,uuid,jsonb) FROM PUBLIC,anon,authenticated;

-- Isolated PostgreSQL only: mirror the production extension schema.
CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
ALTER EXTENSION pgcrypto SET SCHEMA extensions;

-- Disposable Auth session shim; no production Auth data.
CREATE TABLE IF NOT EXISTS auth.sessions(id uuid PRIMARY KEY,user_id uuid NOT NULL,created_at timestamptz,not_after timestamptz);
DO $f$ BEGIN IF to_regprocedure('auth.jwt()') IS NULL THEN EXECUTE $q$CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$SELECT coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$$q$;END IF;END $f$;
