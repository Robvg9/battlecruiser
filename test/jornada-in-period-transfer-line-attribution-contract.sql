-- PostgreSQL 17 contract for in-period attribution of completed transfers.
-- Only the exact line provenance is added; stock is not recalculated or changed.

DO $test$
DECLARE
  v_sesion uuid := '91000000-0000-0000-0000-000000000021';
  v_owner uuid := '20000000-0000-0000-0000-000000000001';
  v_worker uuid := '20000000-0000-0000-0000-000000000002';
  v_transfer uuid := '98200000-0000-0000-0000-000000000001';
  v_result jsonb;
  v_retry jsonb;
  v_error boolean;
  v_event_count integer;
  v_link_count integer;
  v_line_count integer;
  v_stock numeric;
  v_mode text;
BEGIN
  PERFORM set_config('request.jwt.claim.sub',v_owner::text,false);
  PERFORM set_config('test.bc_admin','true',false);

  SELECT cantidad INTO v_stock
  FROM public.stock
  WHERE almacen_id='10000000-0000-0000-0000-000000000009'
    AND producto_id='31000000-0000-0000-0000-000000000001';
  IF v_stock<>321 THEN RAISE EXCEPTION 'Fixture stock baseline is not 321'; END IF;

  v_result := public.bc7_vincular_lineas_transferencia_jornada(
    v_sesion,v_transfer,
    ARRAY[
      '98300000-0000-0000-0000-000000000001'::uuid,
      '98300000-0000-0000-0000-000000000002'::uuid
    ],
    'Atribución documentada de las líneas recibidas por la responsable durante el período operativo.'
  );

  IF v_result->>'ok'<>'true'
     OR coalesce((v_result->>'idempotente')::boolean,true)
     OR v_result->>'modo_atribucion'<>'DURANTE_PERIODO_RESPONSABLE_SELLADA'
     OR coalesce((v_result->>'stock_global_modificado')::boolean,true)
     OR jsonb_array_length(v_result->'lineas')<>2 THEN
    RAISE EXCEPTION 'FAIL: in-period responsible-received transfer was not attributed with the expected provenance-only result: %',v_result;
  END IF;

  SELECT count(*) INTO v_link_count
  FROM public.turno_jornada_entradas_vinculadas
  WHERE turno_sesion_id=v_sesion AND transferencia_id=v_transfer;
  SELECT count(*) INTO v_line_count
  FROM public.turno_jornada_entradas_lineas_vinculadas l
  JOIN public.turno_jornada_entradas_vinculadas h ON h.id=l.entrada_vinculada_id
  WHERE h.turno_sesion_id=v_sesion AND h.transferencia_id=v_transfer;
  IF v_link_count<>1 OR v_line_count<>2 THEN
    RAISE EXCEPTION 'FAIL: expected one transfer header and two exact line links; got %, %',v_link_count,v_line_count;
  END IF;

  SELECT count(*) INTO v_event_count
  FROM public.turno_eventos
  WHERE turno_sesion_id=v_sesion
    AND tipo='TRANSFERENCIA_LINEAS_RETROACTIVAS_VINCULADAS'
    AND payload->>'transferencia_id'=v_transfer::text
    AND payload->>'modo_atribucion'='DURANTE_PERIODO_RESPONSABLE_SELLADA'
    AND payload->>'stock_global_modificado'='false';
  IF v_event_count<>1 THEN RAISE EXCEPTION 'FAIL: one explicit audit event must document the exact transfer and non-stock attribution'; END IF;

  v_retry := public.bc7_vincular_lineas_transferencia_jornada(
    v_sesion,v_transfer,
    ARRAY[
      '98300000-0000-0000-0000-000000000001'::uuid,
      '98300000-0000-0000-0000-000000000002'::uuid
    ],
    'Atribución documentada de las líneas recibidas por la responsable durante el período operativo.'
  );
  IF coalesce((v_retry->>'idempotente')::boolean,false) IS NOT TRUE
     OR (SELECT count(*) FROM public.turno_jornada_entradas_lineas_vinculadas l
         JOIN public.turno_jornada_entradas_vinculadas h ON h.id=l.entrada_vinculada_id
         WHERE h.turno_sesion_id=v_sesion AND h.transferencia_id=v_transfer)<>2
     OR (SELECT count(*) FROM public.turno_eventos
         WHERE turno_sesion_id=v_sesion
           AND tipo='TRANSFERENCIA_LINEAS_RETROACTIVAS_VINCULADAS'
           AND payload->>'transferencia_id'=v_transfer::text)<>1 THEN
    RAISE EXCEPTION 'FAIL: an exact retry must not duplicate line links or audit events';
  END IF;

  -- An in-period transfer received by someone other than the assigned responsible is rejected.
  v_error:=false;
  BEGIN
    PERFORM public.bc7_vincular_lineas_transferencia_jornada(
      v_sesion,'98200000-0000-0000-0000-000000000002',
      ARRAY['98300000-0000-0000-0000-000000000003'::uuid],
      'Rechazar la atribución porque el receptor no es la responsable asignada.'
    );
  EXCEPTION WHEN check_violation THEN v_error:=true;
  END;
  IF NOT v_error OR EXISTS(
    SELECT 1 FROM public.turno_jornada_entradas_vinculadas
    WHERE turno_sesion_id=v_sesion AND transferencia_id='98200000-0000-0000-0000-000000000002'
  ) THEN
    RAISE EXCEPTION 'FAIL: a different receiver must not be attributed to the responsible Jornada';
  END IF;

  -- A transfer before the scheduled start cannot use the in-period exception.
  v_error:=false;
  BEGIN
    PERFORM public.bc7_vincular_lineas_transferencia_jornada(
      v_sesion,'98200000-0000-0000-0000-000000000003',
      ARRAY['98300000-0000-0000-0000-000000000004'::uuid],
      'Rechazar la atribución porque la transferencia precede al período de trabajo.'
    );
  EXCEPTION WHEN check_violation THEN v_error:=true;
  END;
  IF NOT v_error OR EXISTS(
    SELECT 1 FROM public.turno_jornada_entradas_vinculadas
    WHERE turno_sesion_id=v_sesion AND transferencia_id='98200000-0000-0000-0000-000000000003'
  ) THEN
    RAISE EXCEPTION 'FAIL: a pre-period transfer must not use the responsible-received exception';
  END IF;

  -- The caller must still be ADMIN even if the transfer was received by the assigned worker.
  PERFORM set_config('request.jwt.claim.sub',v_worker::text,false);
  PERFORM set_config('test.bc_admin','false',false);
  v_error:=false;
  BEGIN
    PERFORM public.bc7_vincular_lineas_transferencia_jornada(
      v_sesion,'98200000-0000-0000-0000-000000000001',
      ARRAY['98300000-0000-0000-0000-000000000001'::uuid],
      'Intento no autorizado de atribución de línea dentro de una Jornada.'
    );
  EXCEPTION WHEN insufficient_privilege THEN v_error:=true;
  END;
  IF NOT v_error THEN RAISE EXCEPTION 'FAIL: non-ADMIN user executed the Admin attribution RPC'; END IF;

  -- The old post-period Admin attribution path remains available and distinct.
  PERFORM set_config('request.jwt.claim.sub',v_owner::text,false);
  PERFORM set_config('test.bc_admin','true',false);
  v_result := public.bc7_vincular_lineas_transferencia_jornada(
    v_sesion,'98200000-0000-0000-0000-000000000004',
    ARRAY['98300000-0000-0000-0000-000000000005'::uuid],
    'Atribución ADMIN de transferencia posterior al fin del período programado.'
  );
  IF v_result->>'modo_atribucion'<>'POST_PERIODO_ADMIN'
     OR coalesce((v_result->>'stock_global_modificado')::boolean,true) THEN
    RAISE EXCEPTION 'FAIL: existing post-period Admin attribution semantics changed: %',v_result;
  END IF;

  SELECT cantidad INTO v_stock
  FROM public.stock
  WHERE almacen_id='10000000-0000-0000-0000-000000000009'
    AND producto_id='31000000-0000-0000-0000-000000000001';
  IF v_stock<>321 THEN
    RAISE EXCEPTION 'FAIL: transfer attribution changed global stock from 321 to %',v_stock;
  END IF;

  IF has_function_privilege('anon',
       'public.bc7_vincular_lineas_transferencia_jornada(uuid,uuid,uuid[],text)','EXECUTE') THEN
    RAISE EXCEPTION 'FAIL: anon can execute the Admin-only transfer attribution RPC';
  END IF;
  IF NOT has_function_privilege('authenticated',
       'public.bc7_vincular_lineas_transferencia_jornada(uuid,uuid,uuid[],text)','EXECUTE') THEN
    RAISE EXCEPTION 'FAIL: authenticated lost the expected RPC grant';
  END IF;

  RAISE NOTICE 'PASS: in-period transfer attribution is receiver-bound, sealed-session-only, exact-line, audited, idempotent and stock-neutral; post-period Admin path remains intact.';
END
$test$;
