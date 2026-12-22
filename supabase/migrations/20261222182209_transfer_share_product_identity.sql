-- Add stable product identity to the canonical WhatsApp transfer receipt.
-- The extra JSON field is backward-compatible with existing clients.
BEGIN;

CREATE OR REPLACE FUNCTION public.obtener_transferencia_compartir(p_transferencia_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_result jsonb;
BEGIN
  IF NOT (
    public.tiene_permiso('transferencias','ver')
    OR EXISTS (
      SELECT 1 FROM public.transferencias tx
      WHERE tx.id = p_transferencia_id AND tx.creado_por = auth.uid()
    )
  ) THEN
    RAISE EXCEPTION 'Sin permiso para consultar esta transferencia' USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'id', t.id,
    'fecha', t.fecha,
    'almacen', ad.nombre,
    'recibe', ur.nombre,
    'lineas', COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'producto_id', tl.producto_id,
          'nombre', p.nombre,
          'cantidad', tl.cantidad,
          'precio_venta', p.precio_normal
        ) ORDER BY p.nombre, tl.producto_id
      ) FILTER (WHERE tl.id IS NOT NULL),
      '[]'::jsonb
    )
  ) INTO v_result
  FROM public.transferencias t
  JOIN public.almacenes ad ON ad.id = t.almacen_destino_id
  LEFT JOIN public.usuarios ur ON ur.id = t.recibido_por
  LEFT JOIN public.transferencias_lineas tl ON tl.transferencia_id = t.id
  LEFT JOIN public.productos p ON p.id = tl.producto_id
  WHERE t.id = p_transferencia_id
  GROUP BY t.id, t.fecha, ad.nombre, ur.nombre;

  IF v_result IS NULL THEN
    RAISE EXCEPTION 'No se encontró la transferencia para compartir.';
  END IF;
  RETURN v_result;
END;
$function$;

COMMIT;
