-- Extend WhatsApp redirect validation to accept safe group and private-chat links.
-- The original migration created the table and both RPCs; this replaces only
-- the setter implementation. It is safe to apply before any group URLs exist.
BEGIN;

CREATE OR REPLACE FUNCTION public.bc_whatsapp_redirects_set(p_links jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_key text;
  v_value text;
  v_key_count integer;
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

  IF p_links IS NULL OR jsonb_typeof(p_links) <> 'object' THEN
    RAISE EXCEPTION 'La configuración de redirecciones está incompleta o contiene campos desconocidos.'
      USING ERRCODE = '22023';
  END IF;

  SELECT count(*)::integer
  INTO v_key_count
  FROM jsonb_object_keys(p_links);

  IF v_key_count <> 4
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
      RAISE EXCEPTION 'Cada destino debe ser un enlace de grupo, contacto privado o quedar vacío.'
        USING ERRCODE = '22023';
    END IF;

    v_value := nullif(btrim(p_links->>v_key), '');

    IF v_value IS NOT NULL AND (
      length(v_value) > 512
      OR NOT (
        v_value ~ '^https://chat[.]whatsapp[.]com/[A-Za-z0-9_-]{8,128}([?][^[:space:]#]*)?$'
        OR v_value ~ '^https://wa[.]me/[1-9][0-9]{7,14}/?([?]text=[A-Za-z0-9._~+%-]*)?$'
      )
    ) THEN
      RAISE EXCEPTION 'Usa un enlace de grupo chat.whatsapp.com o un contacto wa.me con número internacional.'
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

REVOKE ALL ON FUNCTION public.bc_whatsapp_redirects_set(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bc_whatsapp_redirects_set(jsonb) TO authenticated;

COMMIT;
