-- Centralized, permission-scoped WhatsApp group destinations.
-- This migration is a candidate only. It is not applied to LIVE by this change.
BEGIN;

CREATE TABLE IF NOT EXISTS private.bc_whatsapp_redirect_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  links jsonb NOT NULL DEFAULT jsonb_build_object(
    'transferencia', '',
    'cambio_precio', '',
    'reporte_jornada', '',
    'correcciones_inventario', ''
  ),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES auth.users(id)
);

ALTER TABLE private.bc_whatsapp_redirect_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.bc_whatsapp_redirect_settings FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.bc_whatsapp_redirects_get()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_actor uuid := auth.uid();
  v_links jsonb;
  v_result jsonb := '{}'::jsonb;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Inicia sesión para consultar los destinos de WhatsApp.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.usuarios u
    WHERE u.id = v_actor
      AND u.activo = true
      AND coalesce(u.archivado, false) = false
  ) THEN
    RAISE EXCEPTION 'La cuenta no está habilitada para consultar los destinos de WhatsApp.'
      USING ERRCODE = '42501';
  END IF;

  SELECT s.links
  INTO v_links
  FROM private.bc_whatsapp_redirect_settings s
  WHERE s.singleton = true;

  v_links := coalesce(v_links, jsonb_build_object(
    'transferencia', '',
    'cambio_precio', '',
    'reporte_jornada', '',
    'correcciones_inventario', ''
  ));

  IF public.bc_actor_is_admin() THEN
    RETURN v_links;
  END IF;

  IF public.tiene_permiso('transferencias', 'ver')
     OR public.tiene_permiso('transferencias', 'crear') THEN
    v_result := v_result || jsonb_build_object(
      'transferencia', coalesce(v_links->>'transferencia', '')
    );
  END IF;

  IF public.tiene_permiso('turnos', 'ver')
     OR public.tiene_permiso('turnos', 'editar_any') THEN
    v_result := v_result || jsonb_build_object(
      'cambio_precio', coalesce(v_links->>'cambio_precio', ''),
      'reporte_jornada', coalesce(v_links->>'reporte_jornada', ''),
      'correcciones_inventario', coalesce(v_links->>'correcciones_inventario', '')
    );
  END IF;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.bc_whatsapp_redirects_set(p_links jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_key text;
  v_value text;
  v_clean jsonb := '{}'::jsonb;
  v_keys text[] := ARRAY[
    'transferencia',
    'cambio_precio',
    'reporte_jornada',
    'correcciones_inventario'
  ];
BEGIN
  IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() THEN
    RAISE EXCEPTION 'Solo el administrador puede modificar las redirecciones.'
      USING ERRCODE = '42501';
  END IF;

  IF p_links IS NULL
     OR jsonb_typeof(p_links) <> 'object'
     OR jsonb_object_length(p_links) <> 4
     OR NOT (p_links ?& v_keys)
     OR EXISTS (
       SELECT 1
       FROM jsonb_object_keys(p_links) AS supplied(key)
       WHERE NOT (supplied.key = ANY(v_keys))
     ) THEN
    RAISE EXCEPTION 'La configuración de redirecciones está incompleta o contiene campos desconocidos.'
      USING ERRCODE = '22023';
  END IF;

  FOREACH v_key IN ARRAY v_keys LOOP
    IF jsonb_typeof(p_links->v_key) <> 'string' THEN
      RAISE EXCEPTION 'Cada destino debe ser un enlace de invitación de WhatsApp o quedar vacío.'
        USING ERRCODE = '22023';
    END IF;

    v_value := nullif(btrim(p_links->>v_key), '');

    IF v_value IS NOT NULL AND (
      length(v_value) > 512
      OR v_value !~ '^https://chat[.]whatsapp[.]com/[A-Za-z0-9_-]{8,128}([?][^[:space:]#]*)?$'
    ) THEN
      RAISE EXCEPTION 'Usa un enlace de invitación válido de chat.whatsapp.com.'
        USING ERRCODE = '22023';
    END IF;

    v_clean := v_clean || jsonb_build_object(v_key, coalesce(v_value, ''));
  END LOOP;

  INSERT INTO private.bc_whatsapp_redirect_settings(singleton, links, updated_at, updated_by)
  VALUES (true, v_clean, now(), auth.uid())
  ON CONFLICT (singleton) DO UPDATE
  SET links = EXCLUDED.links,
      updated_at = now(),
      updated_by = auth.uid();

  RETURN v_clean;
END;
$function$;

REVOKE ALL ON FUNCTION public.bc_whatsapp_redirects_get() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.bc_whatsapp_redirects_set(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bc_whatsapp_redirects_get() TO authenticated;
GRANT EXECUTE ON FUNCTION public.bc_whatsapp_redirects_set(jsonb) TO authenticated;

COMMIT;
