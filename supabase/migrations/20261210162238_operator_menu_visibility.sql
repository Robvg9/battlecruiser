-- Candidate, not yet registered or deployed.
CREATE TABLE IF NOT EXISTS private.bc_menu_visibility(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 ventas_visible boolean NOT NULL DEFAULT false,
 actualizado_por uuid,
 actualizado_en timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.bc_menu_visibility ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.bc_menu_visibility FROM PUBLIC,anon,authenticated;
INSERT INTO private.bc_menu_visibility(singleton) VALUES(true) ON CONFLICT DO NOTHING;
CREATE OR REPLACE FUNCTION public.bc_get_ventas_visible()
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT (public.tiene_permiso('ventas','ver') OR public.bc_actor_is_admin()) THEN
   RAISE EXCEPTION 'Sin permiso para consultar el menú' USING ERRCODE='42501';
 END IF;
 RETURN coalesce((SELECT ventas_visible FROM private.bc_menu_visibility WHERE singleton),false);
END;
$$;
CREATE OR REPLACE FUNCTION public.bc_set_ventas_visible(p_visible boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() OR NOT public.tiene_permiso('categorias','ver') THEN
   RAISE EXCEPTION 'Solo Administración puede cambiar la visibilidad' USING ERRCODE='42501';
 END IF;
 IF p_visible IS NULL THEN RAISE EXCEPTION 'Visibilidad requerida'; END IF;
 UPDATE private.bc_menu_visibility SET ventas_visible=p_visible, actualizado_por=auth.uid(),actualizado_en=clock_timestamp() WHERE singleton;
 IF NOT FOUND THEN RAISE EXCEPTION 'Configuración no disponible'; END IF;
 RETURN p_visible;
END;
$$;
REVOKE ALL ON FUNCTION public.bc_get_ventas_visible() FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.bc_set_ventas_visible(boolean) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc_get_ventas_visible() TO authenticated;
GRANT EXECUTE ON FUNCTION public.bc_set_ventas_visible(boolean) TO authenticated;
