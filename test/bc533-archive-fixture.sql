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

