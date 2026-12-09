-- BC-25: prospective management profit; never change historical payroll snapshots or cash settlement.
-- The owner authorized sale-price losses, accrued gross wages once, and ordinary expenses only.
-- Unclassified legacy expenses, missing costs, and ambiguous loss prices remain explicitly incomplete.
CREATE OR REPLACE FUNCTION public.bc7_management_profit(
 p_liq jsonb,p_operativos numeric,p_retiros numeric,p_legacy numeric
) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path TO pg_catalog,pg_temp
AS $function$
DECLARE
 v_line jsonb; v_qty numeric; v_price numeric; v_bajas numeric:=0; v_missing integer:=0;
 v_gross numeric; v_salary numeric; v_clean numeric; v_status text:='COMPLETA';
BEGIN
 IF jsonb_typeof(p_liq->'lineas') IS DISTINCT FROM 'array' OR jsonb_array_length(p_liq->'lineas')=0 THEN
   v_missing:=1;
 ELSE
   FOR v_line IN SELECT value FROM jsonb_array_elements(p_liq->'lineas') LOOP
     IF jsonb_typeof(v_line->'bajas_aprobadas') IS DISTINCT FROM 'number' THEN v_missing:=v_missing+1; CONTINUE; END IF;
     v_qty:=(v_line->>'bajas_aprobadas')::numeric;
     IF v_qty<0 THEN v_missing:=v_missing+1; CONTINUE; END IF;
     IF v_qty=0 THEN CONTINUE; END IF;
     -- Never value losses with weighted sales prices when more than one price is possible.
     -- Explicit single-price tranches and ordinary corrected/frozen historical line prices are valid.
     IF (CASE WHEN jsonb_typeof(v_line->'precio_tramos')='array' THEN
         (SELECT count(DISTINCT x->>'precio_unitario') FROM jsonb_array_elements(v_line->'precio_tramos') x)
         ELSE 0 END)>1
        OR (CASE WHEN jsonb_typeof(v_line->'precio_cambios')='array' THEN
         EXISTS(SELECT 1 FROM jsonb_array_elements(v_line->'precio_cambios') x
                WHERE x->>'precio_anterior' IS DISTINCT FROM x->>'precio_nuevo')
         ELSE false END) THEN
       v_missing:=v_missing+1; CONTINUE;
     END IF;
     IF jsonb_typeof(v_line->'precio_unitario') IS DISTINCT FROM 'number' THEN v_missing:=v_missing+1; CONTINUE; END IF;
     v_price:=(v_line->>'precio_unitario')::numeric;
     IF v_price<=0 THEN v_missing:=v_missing+1; CONTINUE; END IF;
     v_bajas:=v_bajas+round(v_qty*v_price,2);
   END LOOP;
 END IF;
 IF p_liq->>'ganancia_bruta_es_total'='true' THEN
   IF jsonb_typeof(p_liq->'ganancia_bruta_parcial')='number' THEN v_gross:=(p_liq->>'ganancia_bruta_parcial')::numeric;
   ELSIF p_liq->>'ventas_estimadas'='0' THEN v_gross:=0; END IF;
 END IF;
 IF jsonb_typeof(p_liq->'salario_calculado')='number' THEN v_salary:=(p_liq->>'salario_calculado')::numeric; END IF;
 IF p_liq->>'calculable' IS DISTINCT FROM 'true' THEN v_status:='LIQUIDACION_INCOMPLETA';
 ELSIF v_gross IS NULL THEN v_status:='COSTO_INCOMPLETO';
 ELSIF v_salary IS NULL OR v_salary<0 THEN v_status:='SALARIO_INCOMPLETO';
 ELSIF v_missing>0 THEN v_status:='BAJAS_PRECIO_NO_CERTIFICADO';
 ELSIF p_operativos IS NULL OR p_retiros IS NULL OR p_legacy IS NULL OR least(p_operativos,p_retiros,p_legacy)<0
   OR jsonb_typeof(p_liq->'gastos_aprobados') IS DISTINCT FROM 'number' THEN v_status:='GASTOS_INCOMPLETOS';
 ELSIF round(p_operativos+p_retiros+p_legacy,2)<>(p_liq->>'gastos_aprobados')::numeric THEN v_status:='GASTOS_NO_CONCILIADOS';
 ELSIF p_legacy<>0 THEN v_status:='GASTOS_SIN_CLASIFICAR';
 ELSE v_clean:=round(v_gross-v_bajas-v_salary-p_operativos,2);
 END IF;
 RETURN jsonb_build_object('ganancia_limpia',v_clean,'ganancia_limpia_estado',v_status,
 'criterio_ganancia','DEVENGO_BAJAS_VENTA_V1','bajas_venta',CASE WHEN v_missing=0 THEN round(v_bajas,2) END,
 'bajas_precio_pendiente',v_missing,'gastos_operativos_aprobados',p_operativos,
 'retiros_salarios_aprobados',p_retiros,'gastos_sin_clasificar',p_legacy,
 'salario_devengado_ganancia',v_salary,
 'formula_ganancia_limpia','Ganancia bruta - bajas a precio de venta - salario devengado - gastos operativos; retiro salarial y reinversión excluidos');
END;
$function$;
REVOKE ALL ON FUNCTION public.bc7_management_profit(jsonb,numeric,numeric,numeric) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bc7_management_profit(jsonb,numeric,numeric,numeric) TO service_role;

-- Patch the existing guarded report in place, preserving its oid, grants and all cash logic.
-- Fail closed if the expected canonical producer has drifted. Existing historical rows are never rewritten.
DO $patch$
DECLARE d text; anchor text:='    v_sessions:=v_sessions||jsonb_build_array(jsonb_build_object(';
 addition text:=$insert$
    IF EXISTS(SELECT 1 FROM public.bc_payroll_economic_policy ep
       WHERE ep.almacen_id=v_s.almacen_id AND v_p.fecha>=ep.inicio) THEN
      v_liq:=v_liq||(SELECT public.bc7_management_profit(v_liq,
        coalesce(sum(g.monto) FILTER(WHERE g.categoria_nomina IN ('OTROS','UTILES_DE_LA_CAFETERIA')),0),
        coalesce(sum(g.monto) FILTER(WHERE g.categoria_nomina='SALARIOS'),0),
        coalesce(sum(g.monto) FILTER(WHERE g.categoria_nomina IS NULL OR g.categoria_nomina NOT IN ('OTROS','UTILES_DE_LA_CAFETERIA','SALARIOS')),0))
        FROM public.gastos g WHERE g.turno_sesion_id=v_s.id AND g.estado='APROBADO');
    END IF;
$insert$;
BEGIN
 SELECT pg_get_functiondef('public.bc7_obtener_revision_jornada(uuid)'::regprocedure) INTO d;
 IF strpos(d,'public.bc7_management_profit(')>0 THEN RAISE EXCEPTION 'BC25 report already patched'; END IF;
 IF (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'BC25 report anchor drift'; END IF;
 EXECUTE replace(d,anchor,addition||anchor);
END $patch$;

-- Monthly report reads only frozen evidence. Keep prior cost-valued field for compatibility,
-- never relabel historical cost as sale-price losses. Publish prospective coverage separately.
DO $patch$
DECLARE d text; old text; new text;
BEGIN
 SELECT pg_get_functiondef('public.bc7_payroll_economic_month(date)'::regprocedure) INTO d;
 old:=$old$'bajas_costo_estimado',q.bajas_costo,'compensacion',r.compensacion,$old$;
 new:=$new$'bajas_costo_estimado',q.bajas_costo,'bajas_venta',q.bajas_venta,
   'aplica_ganancia_limpia',coalesce(n.fecha_inicio>=(SELECT ep.inicio FROM public.bc_payroll_economic_policy ep WHERE ep.almacen_id=n.almacen_id),false),
   'ganancia_limpia_estado',q.ganancia_estado,'compensacion',r.compensacion,$new$;
 IF (length(d)-length(replace(d,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'BC25 monthly row anchor drift'; END IF;
 d:=replace(d,old,new);
 old:=$old$CASE WHEN count(*)>0 AND bool_and(bl.completo) THEN sum(bl.costo) END bajas_costo$old$;
 new:=$new$CASE WHEN count(*)>0 AND bool_and(bl.completo) THEN sum(bl.costo) END bajas_costo,
    CASE WHEN count(*)>0 AND bool_and(jsonb_typeof(s->'liquidacion'->'bajas_venta') IS NOT DISTINCT FROM 'number') THEN sum((s->'liquidacion'->>'bajas_venta')::numeric) END bajas_venta,
    CASE WHEN count(*)>0 AND bool_and(s->'liquidacion'->>'ganancia_limpia_estado' IS NOT DISTINCT FROM 'COMPLETA') THEN 'COMPLETA' ELSE 'PENDIENTE' END ganancia_estado$new$;
 IF (length(d)-length(replace(d,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'BC25 monthly detail anchor drift'; END IF;
 d:=replace(d,old,new);
 old:=$old$'ganancia_limpia',CASE WHEN count(*)>0 AND bool_and(x->>'ganancia_limpia' IS NOT NULL) THEN sum((x->>'ganancia_limpia')::numeric) END,$old$;
 new:=$new$'ganancia_limpia',CASE WHEN count(*) FILTER(WHERE x->>'aplica_ganancia_limpia'='true')>0 AND
     bool_and(x->>'ganancia_limpia' IS NOT NULL) FILTER(WHERE x->>'aplica_ganancia_limpia'='true')
     THEN sum((x->>'ganancia_limpia')::numeric) FILTER(WHERE x->>'aplica_ganancia_limpia'='true') END,
   'bajas_venta',CASE WHEN count(*) FILTER(WHERE x->>'aplica_ganancia_limpia'='true')>0 AND
     bool_and(x->>'bajas_venta' IS NOT NULL) FILTER(WHERE x->>'aplica_ganancia_limpia'='true')
     THEN sum((x->>'bajas_venta')::numeric) FILTER(WHERE x->>'aplica_ganancia_limpia'='true') END,
   'ganancia_jornadas_en_politica',count(DISTINCT x->>'turno_id') FILTER(WHERE x->>'aplica_ganancia_limpia'='true'),
   'ganancia_jornadas_con_importe',count(DISTINCT x->>'turno_id') FILTER(WHERE x->>'aplica_ganancia_limpia'='true' AND x->>'ganancia_limpia' IS NOT NULL),
   'ganancia_criterio','DEVENGO_BAJAS_VENTA_V1',$new$;
 IF (length(d)-length(replace(d,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'BC25 monthly summary anchor drift'; END IF;
 EXECUTE replace(d,old,new);
END $patch$;
