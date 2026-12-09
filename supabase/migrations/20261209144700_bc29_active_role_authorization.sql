-- BC-29: central authorization must honor active role and fresh recovery state.
CREATE OR REPLACE FUNCTION public.permisos_usuario_actual()
RETURNS TABLE(seccion text, accion text)
LANGUAGE sql SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT p.seccion, p.accion
  FROM public.permisos p
  JOIN public.usuarios u ON u.role_id = p.role_id
  JOIN public.roles r ON r.id = u.role_id AND r.activo = true
  JOIN auth.users auth_user ON auth_user.id = u.id
  WHERE u.id = auth.uid()
    AND u.activo = true
    AND coalesce(u.archivado, false) = false
    AND p.permitido = true
    AND coalesce((auth_user.raw_app_meta_data->>'bc_password_change_required')::boolean, false) = false;
$function$;

CREATE OR REPLACE FUNCTION public.tiene_permiso(p_seccion text, p_accion text)
RETURNS boolean LANGUAGE sql SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce(
    (
      SELECT p.permitido
      FROM public.usuarios u
      JOIN public.roles r ON r.id = u.role_id AND r.activo = true
      JOIN public.permisos p ON p.role_id = u.role_id
      JOIN auth.users auth_user ON auth_user.id = u.id
      WHERE u.id = auth.uid()
        AND u.activo = true
        AND coalesce(u.archivado, false) = false
        AND p.seccion = p_seccion
        AND p.accion = p_accion
        AND coalesce((auth_user.raw_app_meta_data->>'bc_password_change_required')::boolean, false) = false
    ),
    false
  );
$function$;

CREATE OR REPLACE FUNCTION public.bc_obtener_configuracion_turnos()
RETURNS public.turno_configuracion
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT (
    public.tiene_permiso('turnos','ver') OR public.tiene_permiso('ciclos','ver')
  ) THEN
    RAISE EXCEPTION 'Sin permiso para consultar la configuración de turnos.' USING ERRCODE='42501';
  END IF;
  RETURN (SELECT c FROM public.turno_configuracion c WHERE c.id=true);
END;
$function$;

