CREATE OR REPLACE FUNCTION public.bc7_payroll_economic_month(p_mes date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_month date;v_next date;v_rows jsonb;v_policies jsonb;v_summary jsonb;v_eligible jsonb;v_coverage jsonb;
BEGIN
 PERFORM public.bc7_payroll_assert_admin();
 IF p_mes IS NULL THEN RAISE EXCEPTION 'Mes requerido.' USING ERRCODE='23514'; END IF;
 v_month:=date_trunc('month',p_mes)::date;v_next:=(v_month+interval '1 month')::date;
 SELECT coalesce(jsonb_agg(jsonb_build_object(
   'salario_id',n.id,'turno_id',n.turno_id,'almacen_id',n.almacen_id,'almacen',a.nombre,
   'dependienta',u.nombre,'fecha_inicio',n.fecha_inicio,'fecha_fin',n.fecha_fin,'salario_bruto',n.salario_bruto,
   'descuentos',n.descuentos_aprobados,'salario_neto',n.salario_neto,
   'neto_certificado',CASE WHEN n.estado IN ('LISTO_PARA_PAGO','PROCESANDO','PAGADO') THEN n.salario_neto END,
   'estado',n.estado,'pagado_en',n.pagado_en,
   'transaccion_id',n.cuevacoin_transaccion_id,'diferencia',coalesce((select et.diferencia from public.bc_payroll_economic_turn et where et.turno_id=n.turno_id and et.valido),q.diferencia),'ganancia_limpia',q.ganancia,
   'ventas',q.ventas,'efectivo',q.efectivo,'gastos',q.gastos,'reinversiones',q.reinversiones,'bajas_costo_estimado',q.bajas_costo,'bajas_venta',q.bajas_venta,
   'aplica_ganancia_limpia',true,'diferencia_congelada', (select sum((s->'liquidacion'->>'diferencia')::numeric) from jsonb_array_elements(n.snapshot->'sesiones') s), 'ganancia_limpia_estimada',q.estimada,
   'ganancia_limpia_estado',q.ganancia_estado,'compensacion',r.compensacion,'descuento_automatico',r.descuento_automatico,
   'descuento_previo_faltante',r.descuento_previo_faltante,'revision',r.razon,'sucesor_turno_id',n.sucesor_turno_id,
   'fuentes_compensacion',coalesce((SELECT jsonb_agg(jsonb_build_object('turno_id',s.turno_id,'fecha',s.fecha,'importe',l.importe) ORDER BY s.fecha,s.id)
      FROM public.bc_payroll_economic_allocation l JOIN public.bc_payroll_economic_surplus s ON s.id=l.sobrante_id WHERE l.salario_id=n.id),'[]'::jsonb)
 ) ORDER BY n.fecha_fin,n.turno_id,n.id),'[]'::jsonb) INTO v_rows
 FROM public.bc_nomina_salarios n JOIN public.almacenes a ON a.id=n.almacen_id JOIN public.usuarios u ON u.id=n.usuario_id
 LEFT JOIN public.bc_payroll_economic_resolution r ON r.salario_id=n.id
 LEFT JOIN LATERAL (
   SELECT case when bool_and(jsonb_typeof(s->'liquidacion'->'ventas_estimadas') is not distinct from 'number') then sum((s->'liquidacion'->>'ventas_estimadas')::numeric) end ventas,case when bool_and(jsonb_typeof(s->'liquidacion'->'dinero_recogido_total') is not distinct from 'number') then sum((s->'liquidacion'->>'dinero_recogido_total')::numeric) end efectivo,case when bool_and(jsonb_typeof(s->'liquidacion'->'gastos_aprobados') is not distinct from 'number') then sum((s->'liquidacion'->>'gastos_aprobados')::numeric) end gastos,case when bool_and(jsonb_typeof(s->'liquidacion'->'reinversiones_aprobadas') is not distinct from 'number') then sum((s->'liquidacion'->>'reinversiones_aprobadas')::numeric) end reinversiones,
 CASE WHEN bool_and(coalesce(s->'liquidacion'->>'ganancia_limpia',s->'liquidacion'->>'ganancia_limpia_estimada') is not null) THEN sum(coalesce(s->'liquidacion'->>'ganancia_limpia',s->'liquidacion'->>'ganancia_limpia_estimada')::numeric) END estimada,
 CASE WHEN count(*)>0 AND bool_and(s->'liquidacion'->>'calculable' IS NOT DISTINCT FROM 'true') AND bool_and(jsonb_typeof(s->'liquidacion'->'diferencia') IS NOT DISTINCT FROM 'number') THEN sum((s->'liquidacion'->>'diferencia')::numeric) END diferencia,
    CASE WHEN count(*)>0 AND bool_and(jsonb_typeof(s->'liquidacion'->'ganancia_limpia') IS NOT DISTINCT FROM 'number') THEN sum((s->'liquidacion'->>'ganancia_limpia')::numeric) END ganancia,
    CASE WHEN count(*)>0 AND bool_and(bl.completo) THEN sum(bl.costo) END bajas_costo,
    CASE WHEN count(*)>0 AND bool_and(jsonb_typeof(s->'liquidacion'->'bajas_venta') IS NOT DISTINCT FROM 'number') THEN sum((s->'liquidacion'->>'bajas_venta')::numeric) END bajas_venta,
    CASE WHEN count(*)>0 AND bool_and(s->'liquidacion'->>'ganancia_limpia_estado' IS NOT DISTINCT FROM 'COMPLETA') THEN 'COMPLETA' ELSE 'PENDIENTE' END ganancia_estado
   FROM jsonb_array_elements(coalesce(n.snapshot->'sesiones','[]'::jsonb)) orig
   CROSS JOIN LATERAL (SELECT CASE WHEN n.fecha_inicio>='2026-11-30' AND n.almacen_id='672a50ad-3dc5-4f19-9f03-064cb97aa406' AND (NOT EXISTS(SELECT 1 FROM public.bc_payroll_economic_turn et WHERE et.turno_id=n.turno_id) OR NOT (orig->'liquidacion' ? 'ganancia_limpia_estado'))
   THEN (SELECT x FROM jsonb_array_elements(public.bc7_obtener_revision_jornada(n.turno_id)->'sesiones') x WHERE x->>'id'=orig->>'id') ELSE orig END s OFFSET 0) actual
   LEFT JOIN LATERAL (
     SELECT count(*)>0 AND coalesce(bool_and(jsonb_typeof(l->'bajas_aprobadas') IS NOT DISTINCT FROM 'number' AND
       ((l->>'bajas_aprobadas')::numeric=0 OR jsonb_typeof(l->'costo_unitario_estimado') IS NOT DISTINCT FROM 'number')),false) completo,
       sum(CASE WHEN jsonb_typeof(l->'bajas_aprobadas')='number' AND (l->>'bajas_aprobadas')::numeric=0 THEN 0
         WHEN jsonb_typeof(l->'bajas_aprobadas')='number' AND jsonb_typeof(l->'costo_unitario_estimado')='number'
         THEN (l->>'bajas_aprobadas')::numeric*(l->>'costo_unitario_estimado')::numeric END) costo
     FROM jsonb_array_elements(coalesce(s->'liquidacion'->'lineas','[]'::jsonb)) l
   ) bl ON true
 ) q ON true
 WHERE n.fecha_fin>=v_month AND n.fecha_fin<v_next;
 SELECT coalesce(jsonb_agg(jsonb_build_object('almacen_id',c.almacen_id,'almacen',a.nombre,'inicio',c.inicio,'saldo_inicial',c.saldo_inicial,
  'saldo_apertura',CASE WHEN v_next>c.inicio AND NOT public.bc7_payroll_economic_has_gap(c.almacen_id,c.inicio,v_month) THEN c.saldo_inicial+
    coalesce((SELECT sum(t.diferencia) FROM public.bc_payroll_economic_turn t WHERE t.almacen_id=c.almacen_id AND t.fecha_fin<v_month),0)-
    coalesce((SELECT sum(r.descuento_previo_faltante+r.descuento_automatico) FROM public.bc_payroll_economic_resolution r
      JOIN public.bc_payroll_economic_turn t ON t.turno_id=r.turno_id WHERE t.almacen_id=c.almacen_id AND t.fecha_fin<v_month AND r.estado='RESUELTO'),0) END,
  'saldo_cierre',CASE WHEN c.inicio<v_next AND NOT public.bc7_payroll_economic_has_gap(c.almacen_id,c.inicio,v_next) AND NOT EXISTS(SELECT 1 FROM public.bc_payroll_economic_turn t
      WHERE t.almacen_id=c.almacen_id AND t.fecha_fin<v_next AND NOT t.valido) THEN c.saldo_inicial+
    coalesce((SELECT sum(t.diferencia) FROM public.bc_payroll_economic_turn t WHERE t.almacen_id=c.almacen_id AND t.fecha_fin<v_next),0)-
    coalesce((SELECT sum(r.descuento_previo_faltante+r.descuento_automatico) FROM public.bc_payroll_economic_resolution r
      JOIN public.bc_payroll_economic_turn t ON t.turno_id=r.turno_id WHERE t.almacen_id=c.almacen_id AND t.fecha_fin<v_next AND r.estado='RESUELTO'),0) END,
  'sobrante_disponible',coalesce((SELECT sum(s.importe-s.reservado_apertura-coalesce((SELECT sum(l.importe) FROM public.bc_payroll_economic_allocation l WHERE l.sobrante_id=s.id),0))
    FROM public.bc_payroll_economic_surplus s WHERE s.almacen_id=c.almacen_id AND s.fecha<v_next),0)
 ) ORDER BY a.nombre),'[]'::jsonb) INTO v_policies
 FROM public.bc_payroll_economic_policy c JOIN public.almacenes a ON a.id=c.almacen_id WHERE c.inicio<v_next;
 SELECT jsonb_build_object('jornadas',count(DISTINCT x->>'turno_id'),'salarios',count(*),
   'salario_bruto',coalesce(sum((x->>'salario_bruto')::numeric),0),'descuentos',coalesce(sum((x->>'descuentos')::numeric),0),
   'salario_neto',CASE WHEN bool_and(x->>'salario_neto' IS NOT NULL) THEN sum((x->>'salario_neto')::numeric) END,
   'pagados',count(*) FILTER(WHERE x->>'estado'='PAGADO'),
   'salario_pagado',coalesce(sum((x->>'salario_neto')::numeric) FILTER(WHERE x->>'estado'='PAGADO'),0),
   'neto_listo',coalesce(sum((x->>'neto_certificado')::numeric) FILTER(WHERE x->>'estado' IN ('LISTO_PARA_PAGO','PROCESANDO')),0),
   'salarios_retenidos',count(*) FILTER(WHERE x->>'estado' IN ('RETENIDO','REVISION_MANUAL')),
   'neto_retenido_provisional',coalesce(sum((x->>'salario_neto')::numeric) FILTER(WHERE x->>'estado' IN ('RETENIDO','REVISION_MANUAL')),0),
   'descuentos_automaticos',coalesce(sum((x->>'descuento_automatico')::numeric),0),
   'ganancia_limpia',CASE WHEN count(*) FILTER(WHERE x->>'aplica_ganancia_limpia'='true')>0 AND
     bool_and(x->>'ganancia_limpia' IS NOT NULL) FILTER(WHERE x->>'aplica_ganancia_limpia'='true')
     THEN sum((x->>'ganancia_limpia')::numeric) FILTER(WHERE x->>'aplica_ganancia_limpia'='true') END,
   'bajas_venta',CASE WHEN count(*) FILTER(WHERE x->>'aplica_ganancia_limpia'='true')>0 AND
     bool_and(x->>'bajas_venta' IS NOT NULL) FILTER(WHERE x->>'aplica_ganancia_limpia'='true')
     THEN sum((x->>'bajas_venta')::numeric) FILTER(WHERE x->>'aplica_ganancia_limpia'='true') END,
   'ganancia_jornadas_en_politica',count(DISTINCT x->>'turno_id') FILTER(WHERE x->>'aplica_ganancia_limpia'='true'),
   'ganancia_jornadas_con_importe',count(DISTINCT x->>'turno_id') FILTER(WHERE x->>'aplica_ganancia_limpia'='true' AND x->>'ganancia_limpia' IS NOT NULL),
   'ganancia_criterio','DEVENGO_BAJAS_VENTA_V1',
   'bajas_costo_estimado',CASE WHEN count(*)>0 AND bool_and(x->>'bajas_costo_estimado' IS NOT NULL) THEN sum((x->>'bajas_costo_estimado')::numeric) END,
   'diferencia',CASE WHEN count(*)>0 AND bool_and(x->>'diferencia' IS NOT NULL) THEN sum((x->>'diferencia')::numeric) END)
 INTO v_summary FROM jsonb_array_elements(v_rows) x;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'nombre',a.nombre,
   'inicio_minimo',coalesce((select n.fecha_inicio from public.bc_nomina_salarios n where n.almacen_id=a.id and n.estado='RETENIDO' and n.sucesor_turno_id is null order by n.fecha_fin desc limit 1),(now() AT TIME ZONE 'America/Havana')::date)) ORDER BY a.nombre),'[]'::jsonb)
 INTO v_eligible FROM public.almacenes a WHERE a.activo AND NOT EXISTS(
   SELECT 1 FROM public.bc_payroll_economic_policy c WHERE c.almacen_id=a.id);
 -- Coverage includes approved closed turns, not merely frozen wage rows.
 WITH closed AS (
   SELECT t.id,max(coalesce(p.fecha_fin,p.fecha)) fecha_fin
   FROM public.turnos t JOIN public.turno_jornada_programacion p ON p.turno_id=t.id
   WHERE t.dias_turno IS NOT NULL AND coalesce(t.estado_maestro,t.estado)='CERRADO'
     AND p.trabaja AND p.estado<>'CANCELADA'
     AND EXISTS(SELECT 1 FROM public.turno_sesiones j WHERE j.turno_id=t.id AND j.bloque='JORNADA' AND j.estado='COMPLETADA')
   GROUP BY t.id
 ), covered AS (
   SELECT c.id,EXISTS(SELECT 1 FROM public.bc_nomina_salarios n WHERE n.turno_id=c.id AND n.fecha_fin>=v_month AND n.fecha_fin<v_next) congelado
   FROM closed c WHERE c.fecha_fin>=v_month AND c.fecha_fin<v_next
 )
 SELECT jsonb_build_object('turnos_aprobados',count(*),'turnos_sin_nomina',count(*) FILTER(WHERE NOT congelado),
    'turnos_con_nomina',count(*) FILTER(WHERE congelado)) INTO v_coverage FROM covered;
 RETURN jsonb_build_object('mes',v_month,'filas',v_rows,'resumen',v_summary,'cobertura',v_coverage,'almacenes',v_policies,'almacenes_configurables',v_eligible,'criterio_mes','fecha_fin_turno','criterio_saldo','recalculado_con_resoluciones_actuales');
END $function$
;
CREATE OR REPLACE FUNCTION public.bc7_payroll_live_preview(p_mes date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
 'dependienta',(select u.nombre from public.usuarios u where u.id=v.responsable),'gastos',v.liq->'gastos_aprobados','reinversiones',v.liq->'reinversiones_aprobadas','efectivo',v.liq->'dinero_recogido_total','bajas_venta',v.liq->'bajas_venta','diferencia_provisional',case when v.liq->>'calculable'='true' then v.liq->'diferencia' end,
 'familias_total_costo',v.liq->'familias_total_costo','costos_con_cobertura',v.liq->'costos_con_cobertura',
 'ventas_totales_provisionales',v.liq->'ventas_estimadas','salario_total_provisional',v.liq->'salario_calculado',
 'ganancia_limpia_provisional',coalesce(v.liq->>'ganancia_limpia',v.liq->>'ganancia_limpia_estimada')::numeric,'bajas_venta_estimada',v.liq->'bajas_venta_estimada','estado_ganancia',v.liq->'ganancia_limpia_estado')
 || case when v.liq->>'calculable'='true' then jsonb_build_object(
 'tramos',v.liq->'familias_total_costo','tramos_con_costo',v.liq->'costos_con_cobertura',
 'ventas_atribuidas',v.liq->'ventas_estimadas','unidades_atribuidas',v.liq->'unidades_vendidas',
 'salario_sobre_atribuidas',v.liq->'salario_calculado','bruta_parcial',v.liq->'ganancia_bruta_parcial') else '{}'::jsonb end
 ORDER BY p.fecha,p.id),'[]'::jsonb) INTO v_result
 FROM progress p
 LEFT JOIN LATERAL (
  SELECT nullif(x.value->>'responsable_id','')::uuid responsable,x.value->'liquidacion' liq FROM jsonb_array_elements(
   CASE WHEN p.final_confirmado THEN coalesce(public.bc7_obtener_revision_jornada(p.turno_id)->'sesiones','[]'::jsonb) ELSE '[]'::jsonb END
  ) x(value) WHERE x.value->>'id'=p.id::text LIMIT 1
 ) v ON true;
 RETURN v_result;
END $function$
;
