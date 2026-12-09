-- BC-25 deterministic profit contract. No commercial rows or payments.
BEGIN;
DO $test$
DECLARE l jsonb; r jsonb; next_l jsonb; v numeric;
BEGIN
 l:='{"calculable":true,"ganancia_bruta_es_total":true,"ganancia_bruta_parcial":30000,"ventas_estimadas":100000,"salario_calculado":5000,"gastos_aprobados":500,"reinversiones_aprobadas":20000,"lineas":[{"bajas_aprobadas":10,"precio_unitario":200,"costo_unitario_estimado":90},{"bajas_aprobadas":0,"precio_unitario":null}]}'::jsonb;
 r:=public.bc7_management_profit(l,500,0,0);
 IF r->>'ganancia_limpia_estado'<>'COMPLETA' OR (r->>'ganancia_limpia')::numeric IS DISTINCT FROM 22500 OR (r->>'bajas_venta')::numeric IS DISTINCT FROM 2000 THEN RAISE EXCEPTION 'BC25 first turn %',r; END IF;
 next_l:=l||'{"ganancia_bruta_parcial":20000,"salario_calculado":3000,"gastos_aprobados":5000,"lineas":[{"bajas_aprobadas":0}],"reinversiones_aprobadas":99999}'::jsonb;
 r:=public.bc7_management_profit(next_l,0,5000,0);
 IF (r->>'ganancia_limpia')::numeric IS DISTINCT FROM 17000 THEN RAISE EXCEPTION 'BC25 withdrawal duplicated %',r; END IF;
 IF (public.bc7_management_profit(l,500,0,0)->>'ganancia_limpia')::numeric+(r->>'ganancia_limpia')::numeric<>39500 THEN RAISE EXCEPTION 'BC25 accumulated amount'; END IF;
 r:=public.bc7_management_profit(next_l,0,0,5000);
 IF r->>'ganancia_limpia' IS NOT NULL OR r->>'ganancia_limpia_estado'<>'GASTOS_SIN_CLASIFICAR' THEN RAISE EXCEPTION 'BC25 legacy hidden %',r; END IF;
 r:=public.bc7_management_profit(next_l,0,0,0);
 IF r->>'ganancia_limpia' IS NOT NULL OR r->>'ganancia_limpia_estado'<>'GASTOS_NO_CONCILIADOS' THEN RAISE EXCEPTION 'BC25 mismatch %',r; END IF;
 r:=public.bc7_management_profit(l||'{"ganancia_bruta_es_total":false}',500,0,0);
 IF r->>'ganancia_limpia' IS NOT NULL OR r->>'ganancia_limpia_estado'<>'COSTO_INCOMPLETO' THEN RAISE EXCEPTION 'BC25 incomplete costs'; END IF;
 r:=public.bc7_management_profit(l||'{"lineas":[{"bajas_aprobadas":10,"precio_unitario":null}]}',500,0,0);
 IF r->>'ganancia_limpia' IS NOT NULL OR r->>'bajas_venta' IS NOT NULL THEN RAISE EXCEPTION 'BC25 unpriced loss'; END IF;
 r:=public.bc7_management_profit(l||'{"lineas":[{"bajas_aprobadas":10,"precio_unitario":200,"precio_tramos":[{"precio_unitario":190},{"precio_unitario":210}]}]}',500,0,0);
 IF r->>'ganancia_limpia' IS NOT NULL OR r->>'ganancia_limpia_estado'<>'BAJAS_PRECIO_NO_CERTIFICADO' THEN RAISE EXCEPTION 'BC25 ambiguous price'; END IF;
 r:=public.bc7_management_profit(l||'{"lineas":[{"bajas_aprobadas":2.5,"precio_unitario":200,"precio_tramos":[{"precio_unitario":200}]}]}',500,0,0);
 IF (r->>'bajas_venta')::numeric IS DISTINCT FROM 500 OR (r->>'ganancia_limpia')::numeric IS DISTINCT FROM 24000 THEN RAISE EXCEPTION 'BC25 fractional single price %',r; END IF;
 r:=public.bc7_management_profit(l||'{"calculable":false}',500,0,0);
 IF r->>'ganancia_limpia' IS NOT NULL THEN RAISE EXCEPTION 'BC25 incomplete cash'; END IF;
 IF has_function_privilege('anon','public.bc7_management_profit(jsonb,numeric,numeric,numeric)','EXECUTE')
 OR has_function_privilege('authenticated','public.bc7_management_profit(jsonb,numeric,numeric,numeric)','EXECUTE') THEN RAISE EXCEPTION 'BC25 helper public'; END IF;
 IF strpos(pg_get_functiondef('public.bc7_obtener_revision_jornada(uuid)'::regprocedure),'public.bc7_management_profit(')=0 OR
 strpos(pg_get_functiondef('public.bc7_payroll_economic_month(date)'::regprocedure),'ganancia_jornadas_con_importe')=0 THEN RAISE EXCEPTION 'BC25 producer/report not connected'; END IF;
 RAISE NOTICE 'BC25_MANAGEMENT_PROFIT_PASS';
END $test$;
ROLLBACK;
