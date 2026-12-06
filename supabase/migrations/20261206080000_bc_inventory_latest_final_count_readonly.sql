-- Read-only projection of each warehouse/product's latest confirmed physical final count.
-- Keeps the physical count distinct from the live operational stock balance.
CREATE OR REPLACE FUNCTION public.inventario_ultimo_cuadre_final(
  p_almacen_id uuid DEFAULT NULL::uuid
)
RETURNS TABLE (
  almacen_id uuid,
  producto_id uuid,
  cantidad_contada numeric,
  actualizado_en timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO public, pg_temp
AS $function$
BEGIN
  IF NOT public.tiene_permiso('reportes', 'ver') THEN
    RAISE EXCEPTION 'No tienes permiso para ver el inventario';
  END IF;

  RETURN QUERY
  SELECT DISTINCT ON (s.almacen_id, l.producto_id)
    s.almacen_id,
    l.producto_id,
    l.cantidad_contada,
    COALESCE(c.confirmado_en, c.creado_en) AS actualizado_en
  FROM public.turno_jornada_inventario_cortes c
  JOIN public.turno_sesiones s
    ON s.id = c.turno_sesion_id
  JOIN public.turno_jornada_inventario_lineas l
    ON l.corte_id = c.id
  WHERE c.tipo = 'FINAL'
    AND c.estado = 'CONFIRMADO'
    AND l.producto_id IS NOT NULL
    AND (p_almacen_id IS NULL OR s.almacen_id = p_almacen_id)
  ORDER BY
    s.almacen_id,
    l.producto_id,
    COALESCE(c.confirmado_en, c.creado_en) DESC NULLS LAST,
    c.id DESC;
END;
$function$;

REVOKE ALL ON FUNCTION public.inventario_ultimo_cuadre_final(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.inventario_ultimo_cuadre_final(uuid) TO authenticated;
