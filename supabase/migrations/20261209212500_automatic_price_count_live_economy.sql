-- Owner policy: a submitted physical count implicitly allocates unaccounted
-- stock reductions to sales at the previous price. Approved losses and prior
-- price tranches are already excluded by the canonical stock calculation.
DO $patch$
DECLARE d text; a text:=$old$    IF v_sold_before>0 AND coalesce((v_item->>'confirmar_venta_precio_anterior')::boolean,false) IS NOT TRUE THEN
      RAISE EXCEPTION 'El conteo detecta % unidad(es) menos que el saldo teórico. Confirma expresamente que fueron vendidas antes del cambio; si corresponden a rotura, merma o error de conteo, registra la incidencia o corrige el conteo antes de continuar.',v_sold_before
        USING ERRCODE='23514';
    END IF;$old$;
BEGIN
 SELECT pg_get_functiondef('public.bc7_confirmar_cambios_precio_conteo(uuid,jsonb)'::regprocedure) INTO d;
 IF (length(d)-length(replace(d,a,'')))/length(a)<>1 THEN RAISE EXCEPTION 'Automatic price count anchor drift'; END IF;
 IF strpos(d,'v_sold_before:=greatest(0,v_expected-v_counted-coalesce(v_previous_sold,0));')=0 THEN RAISE EXCEPTION 'Price allocation formula drift'; END IF;
 EXECUTE replace(d,a,'    -- The submitted physical count allocates remaining reductions at the old price.');
END $patch$;

-- Read-only operational progress, separate from frozen payroll and formal
-- economic policy. Never use cash received as sales or invent final inventory.
CREATE FUNCTION public.bc7_payroll_live_preview(p_mes date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO public,pg_temp AS $f$
DECLARE v_start date; v_end date; v_result jsonb;
BEGIN
 PERFORM public.bc7_payroll_assert_admin();
 IF p_mes IS NULL THEN RAISE EXCEPTION 'Selecciona un mes.' USING ERRCODE='22023'; END IF;
 v_start:=date_trunc('month',p_mes)::date; v_end:=(v_start+interval '1 month')::date;
 WITH scoped AS (
 SELECT s.id,s.turno_id,s.almacen_id,a.nombre almacen,p.fecha,p.fecha_fin,p.salario_porcentaje
 FROM public.turno_sesiones s JOIN public.turnos t ON t.id=s.turno_id
 JOIN public.turno_jornada_programacion p ON p.id=s.jornada_programacion_id
 JOIN public.almacenes a ON a.id=s.almacen_id
 WHERE s.bloque='JORNADA' AND s.estado IN ('EN_CURSO','CERRADA_OPERATIVAMENTE','COMPLETADA')
 AND coalesce(t.estado_maestro,t.estado) NOT IN ('CERRADO','CANCELADO')
 AND coalesce(p.fecha_fin,p.fecha)>=v_start AND coalesce(p.fecha_fin,p.fecha)<v_end
 ), progress AS (
 SELECT s.*,coalesce(c.efectivo,0) efectivo_aprobado,coalesce(c.dias,0) dias_aprobados,
 coalesce(c.pendientes,0) entregas_pendientes,
 greatest(0,coalesce(s.fecha_fin,s.fecha)-s.fecha+1-coalesce(c.dias,0)) dias_sin_entrega,
 coalesce(z.ventas,0) ventas_atribuidas,coalesce(z.unidades,0) unidades_atribuidas,
 coalesce(z.tramos,0) tramos,coalesce(z.con_costo,0) tramos_con_costo,z.bruta_parcial,
 CASE WHEN s.salario_porcentaje IS NOT NULL THEN round(coalesce(z.ventas,0)*s.salario_porcentaje/100,2) END salario_sobre_atribuidas,
 EXISTS(SELECT 1 FROM public.turno_jornada_inventario_cortes i WHERE i.turno_sesion_id=s.id AND i.tipo='FINAL' AND i.estado='CONFIRMADO') final_confirmado,
 EXISTS(SELECT 1 FROM public.bc_payroll_economic_policy ep WHERE ep.almacen_id=s.almacen_id AND s.fecha>=ep.inicio) politica_activa
 FROM scoped s
 LEFT JOIN LATERAL (SELECT sum(e.monto_aprobado) FILTER(WHERE e.estado='APROBADA') efectivo,
 count(DISTINCT e.fecha) FILTER(WHERE e.estado='APROBADA')::int dias,
 count(*) FILTER(WHERE e.estado<>'APROBADA')::int pendientes
 FROM public.turno_jornada_entregas_diarias e WHERE e.turno_sesion_id=s.id)c ON true
 LEFT JOIN LATERAL (SELECT sum(z.unidades_vendidas_precio_anterior*z.precio_anterior) ventas,
 sum(z.unidades_vendidas_precio_anterior) unidades,count(*)::int tramos,
 count(*) FILTER(WHERE z.costo_anterior IS NOT NULL AND z.costo_anterior>0)::int con_costo,
 sum(z.unidades_vendidas_precio_anterior*(z.precio_anterior-z.costo_anterior)) FILTER(WHERE z.costo_anterior>0) bruta_parcial
 FROM public.turno_jornada_cambios_precio z WHERE z.turno_sesion_id=s.id AND z.estado='APLICADO' AND z.unidades_vendidas_precio_anterior>0)z ON true
 )
 SELECT coalesce(jsonb_agg(to_jsonb(p)||jsonb_build_object(
 'ventas_totales_provisionales',v.liq->'ventas_estimadas','salario_total_provisional',v.liq->'salario_calculado',
 'ganancia_limpia_provisional',v.liq->'ganancia_limpia','estado_ganancia',v.liq->'ganancia_limpia_estado')
 ORDER BY p.fecha,p.id),'[]'::jsonb) INTO v_result
 FROM progress p
 LEFT JOIN LATERAL (
  SELECT x.value->'liquidacion' liq FROM jsonb_array_elements(
   CASE WHEN p.final_confirmado AND p.politica_activa THEN coalesce(public.bc7_obtener_revision_jornada(p.turno_id)->'sesiones','[]'::jsonb) ELSE '[]'::jsonb END
  ) x(value) WHERE x.value->>'id'=p.id::text LIMIT 1
 ) v ON true;
 RETURN v_result;
END $f$;
REVOKE ALL ON FUNCTION public.bc7_payroll_live_preview(date) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bc7_payroll_live_preview(date) TO authenticated,service_role;
