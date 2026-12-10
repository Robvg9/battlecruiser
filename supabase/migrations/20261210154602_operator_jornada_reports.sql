-- Candidate: closed Jornada sales from canonical, frozen settlement snapshots.
-- Closed sessions without a unique usable snapshot are counted but excluded; never infer zero sales.
CREATE OR REPLACE FUNCTION public.bc_reportes_jornadas_cerradas(p_desde date,p_hasta date,p_almacen_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $$
DECLARE v_result jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT public.tiene_permiso('reportes','ver') OR NOT public.bc_actor_is_admin() THEN
   RAISE EXCEPTION 'Sin permiso para reportes de jornadas cerradas' USING ERRCODE='42501';
 END IF;
 IF p_desde IS NULL OR p_hasta IS NULL OR p_desde>p_hasta OR p_hasta-p_desde>366 THEN
   RAISE EXCEPTION 'Selecciona un período de hasta 367 días';
 END IF;
 WITH sessions AS (
   SELECT s.id,t.id turno_id,a.nombre almacen,p.fecha,coalesce(p.fecha_fin,p.fecha) fecha_fin
   FROM public.turnos t JOIN public.turno_sesiones s ON s.turno_id=t.id
   JOIN public.turno_jornada_programacion p ON p.id=s.jornada_programacion_id
   JOIN public.almacenes a ON a.id=s.almacen_id
   WHERE t.estado='CERRADO' AND s.estado='COMPLETADA' AND s.bloque='JORNADA' AND a.tipo='minorista'
     AND coalesce(p.fecha_fin,p.fecha) BETWEEN p_desde AND p_hasta
     AND (p_almacen_id IS NULL OR p_almacen_id=s.almacen_id)
 ), frozen AS (
   SELECT s.*,snap.liquidacion
   FROM sessions s LEFT JOIN LATERAL (
     SELECT CASE WHEN count(DISTINCT x->'liquidacion')=1 THEN (array_agg(x->'liquidacion'))[1] END liquidacion
     FROM public.bc_nomina_salarios n CROSS JOIN LATERAL jsonb_array_elements(
       CASE WHEN jsonb_typeof(n.snapshot->'sesiones')='array' THEN n.snapshot->'sesiones' ELSE '[]'::jsonb END) x
     WHERE n.turno_id=s.turno_id AND x->>'id'=s.id::text
   ) snap ON true
 ), usable AS (
   SELECT * FROM frozen WHERE liquidacion->>'calculable'='true'
     AND jsonb_typeof(liquidacion->'ventas_estimadas')='number'
     AND jsonb_typeof(liquidacion->'unidades_vendidas')='number'
     AND jsonb_typeof(liquidacion->'lineas')='array'
 ), lineas AS (
   SELECT u.id,u.almacen,u.fecha,u.fecha_fin,
    x->>'producto_id' producto_id,x->>'nombre' producto,
    (x->>'unidades_vendidas')::numeric cantidad,
    (x->>'importe_estimado')::numeric subtotal,
    (x->>'precio_unitario')::numeric precio_unitario,
    (x->>'bajas_aprobadas')::numeric bajas,
    (x->>'mermas_aprobadas')::numeric mermas,
    CASE WHEN (x->>'unidades_vendidas')::numeric=0 AND (x->>'importe_estimado')::numeric=0 THEN 0
      WHEN jsonb_typeof(x->'ganancia_bruta_estimada')='number' THEN (x->>'ganancia_bruta_estimada')::numeric END ganancia,
    CASE WHEN (x->>'bajas_aprobadas')::numeric=0 AND (x->>'mermas_aprobadas')::numeric=0 THEN 0
      WHEN jsonb_typeof(x->'costo_unitario_estimado')='number' THEN
      (x->>'costo_unitario_estimado')::numeric*((x->>'bajas_aprobadas')::numeric+(x->>'mermas_aprobadas')::numeric) END perdida_costo_estimada
   FROM usable u CROSS JOIN LATERAL jsonb_array_elements(u.liquidacion->'lineas') x
 ), productos AS (
   SELECT producto_id,max(producto) producto,sum(cantidad) unidades,sum(subtotal) ingresos,
     count(DISTINCT id) jornadas,sum(bajas) bajas,sum(mermas) mermas,
     CASE WHEN count(*)=count(ganancia) THEN sum(ganancia) END ganancia_bruta,
     CASE WHEN count(*)=count(perdida_costo_estimada) THEN sum(perdida_costo_estimada) END costo_bajas_estimado,
     CASE WHEN count(*)=count(ganancia) AND count(*)=count(perdida_costo_estimada) THEN sum(ganancia-perdida_costo_estimada) END margen_tras_bajas_estimado
   FROM lineas GROUP BY producto_id
 )
 SELECT jsonb_build_object(
   'jornadas_cerradas',(SELECT count(*) FROM sessions),
   'jornadas_con_datos',(SELECT count(*) FROM usable),
   'jornadas_sin_datos',(SELECT count(*) FROM sessions)-(SELECT count(*) FROM usable),
   'ingresos',(SELECT sum((liquidacion->>'ventas_estimadas')::numeric) FROM usable),
   'unidades',(SELECT sum((liquidacion->>'unidades_vendidas')::numeric) FROM usable),
   'jornadas',coalesce((SELECT jsonb_agg(jsonb_build_object('id',u.id,'almacen',u.almacen,'fecha',u.fecha_fin,
      'fecha_inicio',u.fecha,'total',(u.liquidacion->>'ventas_estimadas')::numeric,
      'lineas',coalesce((SELECT jsonb_agg(to_jsonb(l) - ARRAY['id','almacen','fecha','fecha_fin']) FROM lineas l WHERE l.id=u.id),'[]'::jsonb))
      ORDER BY u.fecha_fin DESC,u.id) FROM usable u),'[]'::jsonb),
   'productos',coalesce((SELECT jsonb_agg(to_jsonb(p) ORDER BY p.unidades DESC,p.producto_id) FROM productos p),'[]'::jsonb)
 ) INTO v_result;
 RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.bc_reportes_jornadas_cerradas(date,date,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc_reportes_jornadas_cerradas(date,date,uuid) TO authenticated;
