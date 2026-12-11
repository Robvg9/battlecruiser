SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub',fixture_id(1)::text,false);
DO $$
DECLARE v jsonb; v_session uuid:=fixture_id(40);
BEGIN
  v:=public.bc7_reporte_turno_jornada(v_session);
  IF v->>'responsable'<>'Ana' OR v->>'almacen'<>'Tienda' OR v->>'sesion_id'<>v_session::text THEN RAISE EXCEPTION 'Wrong header %',v; END IF;
  IF jsonb_array_length(v->'efectivo')<>3 OR NOT (v->'efectivo' @> '[{"fecha":"2026-12-02","monto_declarado":0}]'::jsonb) THEN RAISE EXCEPTION 'Cash period or zero lost: %',v; END IF;
  IF jsonb_array_length(v->'entradas')<>3
    OR NOT (v->'entradas' @> '[{"cantidad":12,"creado_nombre":"Dueño"},{"cantidad":3},{"cantidad":2}]'::jsonb) THEN RAISE EXCEPTION 'Wrong exact transfer attribution: %',v->'entradas'; END IF;
  IF jsonb_array_length(v->'inventario_final')<>2 OR NOT (v->'inventario_final' @> '[{"producto":"Pan","cantidad":0}]'::jsonb) THEN RAISE EXCEPTION 'Physical zero lost: %',v; END IF;
  IF jsonb_array_length(v->'gastos')<>1 OR jsonb_array_length(v->'reinversiones')<>1 OR jsonb_array_length(v->'bajas')<>2 THEN RAISE EXCEPTION 'Finance evidence lost: %',v; END IF;
  PERFORM set_config('test.incomplete','yes',false);
  BEGIN
    PERFORM public.bc7_reporte_turno_jornada(v_session);
    RAISE EXCEPTION 'Incomplete report unexpectedly authorized';
  EXCEPTION WHEN check_violation THEN NULL; END;
  PERFORM set_config('test.incomplete','no',false);
  PERFORM set_config('request.jwt.claim.sub',fixture_id(2)::text,false);
  BEGIN
    PERFORM public.bc7_reporte_turno_jornada(v_session);
    RAISE EXCEPTION 'Other worker unexpectedly authorized';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  PERFORM set_config('request.jwt.claim.sub',fixture_id(99)::text,false);
  IF public.bc7_reporte_turno_jornada(v_session)->>'responsable'<>'Ana' THEN RAISE EXCEPTION 'Admin read failed'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF has_function_privilege('anon','public.bc7_reporte_turno_jornada(uuid)','EXECUTE') THEN RAISE EXCEPTION 'Anonymous grant present'; END IF;
  IF NOT has_function_privilege('authenticated','public.bc7_reporte_turno_jornada(uuid)','EXECUTE') THEN RAISE EXCEPTION 'Missing authenticated grant'; END IF;
END $$;
SELECT 'Jornada report: synthetic PostgreSQL contract PASS' AS result;
