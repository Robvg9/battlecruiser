BEGIN;

CREATE OR REPLACE FUNCTION public.listar_reinversiones_historial(
  p_almacen_id uuid DEFAULT NULL,
  p_desde date DEFAULT NULL,
  p_hasta date DEFAULT NULL,
  p_limite integer DEFAULT 50,
  p_offset integer DEFAULT 0
)
RETURNS TABLE(
  id uuid,
  almacen_id uuid,
  almacen_nombre text,
  proveedor text,
  fecha timestamptz,
  total numeric,
  usuario_nombre text,
  lineas jsonb,
  estado text,
  anulada_en timestamptz,
  anulacion_motivo text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public','pg_temp'
AS $function$
BEGIN
  PERFORM public._validar_usuario_operacion('reinversiones','ver');

  RETURN QUERY
  SELECT
    r.id,
    r.almacen_id,
    a.nombre,
    r.proveedor,
    r.fecha,
    r.total,
    r.usuario_nombre,
    COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'producto_id',l.producto_id,
          'producto_nombre',p.nombre,
          'presentacion_id',l.presentacion_id,
          'cantidad_presentacion',l.cantidad_presentacion,
          'cantidad_base',l.cantidad_base,
          'costo_total',l.costo_total,
          'costo_unitario',l.costo_unitario
        ) ORDER BY l.id
      )
      FROM public.reinversiones_lineas l
      JOIN public.productos p ON p.id=l.producto_id
      WHERE l.reinversion_id=r.id
    ),'[]'::jsonb),
    r.estado,
    r.anulada_en,
    r.anulacion_motivo
  FROM public.reinversiones r
  JOIN public.almacenes a ON a.id=r.almacen_id
  WHERE (p_almacen_id IS NULL OR r.almacen_id=p_almacen_id)
    AND (p_desde IS NULL OR r.fecha::date>=p_desde)
    AND (p_hasta IS NULL OR r.fecha::date<=p_hasta)
  ORDER BY r.fecha DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limite,50),1),200)
  OFFSET GREATEST(COALESCE(p_offset,0),0);
END;
$function$;

COMMENT ON FUNCTION public.listar_reinversiones_historial(uuid,date,date,integer,integer) IS
  'Historial de reinversiones para UI financiera; expone estado y datos de anulación sin borrar el registro original.';

REVOKE ALL ON FUNCTION public.listar_reinversiones_historial(uuid,date,date,integer,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.listar_reinversiones_historial(uuid,date,date,integer,integer) TO authenticated;

COMMIT;
