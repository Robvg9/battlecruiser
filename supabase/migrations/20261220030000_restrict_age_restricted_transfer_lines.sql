-- Tag age-restricted categories/products and block them from every internal transfer path.
-- UI filtering is a convenience only; the transfer-line trigger is the server-side guard.
BEGIN;

ALTER TABLE public.categorias
  ADD COLUMN IF NOT EXISTS restringida_por_edad boolean NOT NULL DEFAULT false;
ALTER TABLE public.productos
  ADD COLUMN IF NOT EXISTS restringida_por_edad boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.bc_automarcar_categoria_restringida_por_edad()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_nombre_normalizado text;
BEGIN
  IF TG_OP = 'UPDATE' AND coalesce(OLD.restringida_por_edad, false) THEN
    NEW.restringida_por_edad := true;
  END IF;

  v_nombre_normalizado := translate(lower(coalesce(NEW.nombre, '')), 'áéíóúüñ', 'aeiouun');
  IF v_nombre_normalizado ~ '(^|[^a-z0-9])(tabaco|cigarros?|cigarrillos?|nicotina|vapes?|vapers?|vapeadores?|alcohol|cervezas?|licores?|ron|vodka|whisk(y|ey)|vinos?|aguardiente)([^a-z0-9]|$)' THEN
    NEW.restringida_por_edad := true;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.bc_automarcar_producto_restringido_por_edad()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_categoria_restringida boolean := false;
  v_categoria_nombre text := '';
  v_clave text;
BEGIN
  IF TG_OP = 'UPDATE' AND coalesce(OLD.restringida_por_edad, false) THEN
    NEW.restringida_por_edad := true;
  END IF;

  SELECT coalesce(c.restringida_por_edad, false), coalesce(c.nombre, '')
    INTO v_categoria_restringida, v_categoria_nombre
  FROM public.categorias c
  WHERE c.id = NEW.categoria_id;

  v_clave := translate(
    lower(coalesce(NEW.nombre, '') || ' ' || coalesce(v_categoria_nombre, '')),
    'áéíóúüñ',
    'aeiouun'
  );
  IF v_categoria_restringida
     OR v_clave ~ '(^|[^a-z0-9])(tabaco|cigarros?|cigarrillos?|nicotina|vapes?|vapers?|vapeadores?|alcohol|cervezas?|licores?|ron|vodka|whisk(y|ey)|vinos?|aguardiente)([^a-z0-9]|$)' THEN
    NEW.restringida_por_edad := true;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.bc_propagar_categoria_restringida_a_productos()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.restringida_por_edad THEN
    UPDATE public.productos
    SET restringida_por_edad = true
    WHERE categoria_id = NEW.id
      AND restringida_por_edad IS DISTINCT FROM true;
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS bc_categoria_restringida_por_edad_guard ON public.categorias;
CREATE TRIGGER bc_categoria_restringida_por_edad_guard
  BEFORE INSERT OR UPDATE OF nombre, restringida_por_edad
  ON public.categorias
  FOR EACH ROW
  EXECUTE FUNCTION public.bc_automarcar_categoria_restringida_por_edad();

DROP TRIGGER IF EXISTS bc_categoria_restringida_propagar_productos ON public.categorias;
CREATE TRIGGER bc_categoria_restringida_propagar_productos
  AFTER INSERT OR UPDATE OF nombre, restringida_por_edad
  ON public.categorias
  FOR EACH ROW
  EXECUTE FUNCTION public.bc_propagar_categoria_restringida_a_productos();

DROP TRIGGER IF EXISTS bc_producto_restringido_por_edad_guard ON public.productos;
CREATE TRIGGER bc_producto_restringido_por_edad_guard
  BEFORE INSERT OR UPDATE OF nombre, categoria_id, restringida_por_edad
  ON public.productos
  FOR EACH ROW
  EXECUTE FUNCTION public.bc_automarcar_producto_restringido_por_edad();

UPDATE public.categorias
SET restringida_por_edad = true
WHERE translate(lower(coalesce(nombre, '')), 'áéíóúüñ', 'aeiouun')
  ~ '(^|[^a-z0-9])(tabaco|cigarros?|cigarrillos?|nicotina|vapes?|vapers?|vapeadores?|alcohol|cervezas?|licores?|ron|vodka|whisk(y|ey)|vinos?|aguardiente)([^a-z0-9]|$)';

UPDATE public.productos p
SET restringida_por_edad = true
FROM public.categorias c
WHERE c.id = p.categoria_id
  AND (
    c.restringida_por_edad
    OR translate(lower(coalesce(p.nombre, '') || ' ' || coalesce(c.nombre, '')), 'áéíóúüñ', 'aeiouun')
      ~ '(^|[^a-z0-9])(tabaco|cigarros?|cigarrillos?|nicotina|vapes?|vapers?|vapeadores?|alcohol|cervezas?|licores?|ron|vodka|whisk(y|ey)|vinos?|aguardiente)([^a-z0-9]|$)'
  );

UPDATE public.productos p
SET restringida_por_edad = true
WHERE translate(lower(coalesce(p.nombre, '')), 'áéíóúüñ', 'aeiouun')
  ~ '(^|[^a-z0-9])(tabaco|cigarros?|cigarrillos?|nicotina|vapes?|vapers?|vapeadores?|alcohol|cervezas?|licores?|ron|vodka|whisk(y|ey)|vinos?|aguardiente)([^a-z0-9]|$)';

CREATE OR REPLACE FUNCTION public.bc_producto_restringido_para_transferencia(p_producto_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.productos p
    LEFT JOIN public.categorias c ON c.id = p.categoria_id
    CROSS JOIN LATERAL (
      SELECT translate(
        lower(coalesce(p.nombre, '') || ' ' || coalesce(c.nombre, '')),
        'áéíóúüñ',
        'aeiouun'
      ) AS texto
    ) normalized
    WHERE p.id = p_producto_id
      AND (
        coalesce(p.restringida_por_edad, false)
        OR coalesce(c.restringida_por_edad, false)
        OR normalized.texto ~ '(^|[^a-z0-9])(tabaco|cigarros?|cigarrillos?|nicotina|vapes?|vapers?|vapeadores?|alcohol|cervezas?|licores?|ron|vodka|whisk(y|ey)|vinos?|aguardiente)([^a-z0-9]|$)'
      )
  );
$function$;

REVOKE ALL ON FUNCTION public.bc_producto_restringido_para_transferencia(uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bc_automarcar_categoria_restringida_por_edad()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bc_automarcar_producto_restringido_por_edad()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bc_propagar_categoria_restringida_a_productos()
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.bc_guard_transferencia_producto_restringido()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF public.bc_producto_restringido_para_transferencia(NEW.producto_id) THEN
    RAISE EXCEPTION 'Este artículo pertenece a una categoría restringida y no puede incluirse en transferencias internas.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.bc_guard_transferencia_producto_restringido()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS bc_transfer_line_age_restriction_guard
  ON public.transferencias_lineas;
CREATE TRIGGER bc_transfer_line_age_restriction_guard
  BEFORE INSERT OR UPDATE OF producto_id
  ON public.transferencias_lineas
  FOR EACH ROW
  EXECUTE FUNCTION public.bc_guard_transferencia_producto_restringido();

COMMENT ON COLUMN public.categorias.restringida_por_edad IS
  'Sticky safety classification. Matching restricted names are auto-tagged and cannot be cleared by renaming the category.';
COMMENT ON COLUMN public.productos.restringida_por_edad IS
  'Sticky safety classification inherited from restricted categories or matching product names.';
COMMENT ON FUNCTION public.bc_producto_restringido_para_transferencia(uuid) IS
  'Internal helper: identifies age-restricted categories/products that must not be transferred.';
COMMENT ON FUNCTION public.bc_guard_transferencia_producto_restringido() IS
  'Rejects restricted product lines for all transfer RPCs, including multiproduct transfers.';

COMMIT;
