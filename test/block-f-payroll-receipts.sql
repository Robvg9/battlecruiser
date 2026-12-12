BEGIN;
DO $test$
DECLARE
  v_owner uuid:='10000000-0000-4000-8000-000000000001';
  v_worker uuid:='10000000-0000-4000-8000-000000000002';
  v_cc uuid:='20000000-0000-4000-8000-000000000002';
  v_salary uuid:='50000000-0000-4000-8000-000000000001';
  v_expense uuid:='50000000-0000-4000-8000-000000000002';
  v_salary_key uuid:='60000000-0000-4000-8000-000000000001';
  v_expense_key uuid:='60000000-0000-4000-8000-000000000002';
  v_tx uuid:='70000000-0000-4000-8000-000000000001';
  v_key bytea:=decode(repeat('42',32),'hex');
  v_credit text;v_withdrawal text;v_denied boolean;v_result jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub',v_owner::text,true);
  PERFORM set_config('request.jwt.claims',jsonb_build_object('sub',v_owner,'role','authenticated')::text,true);
  PERFORM set_config('test.bc_admin','true',true);
  INSERT INTO public.bc_nomina_salarios(id,usuario_id,estado,cuevacoin_perfil_id,salario_neto,idempotency_key)
    VALUES(v_salary,v_worker,'PROCESANDO',v_cc,25.50,v_salary_key);
  INSERT INTO public.gastos(id,beneficiario_usuario_id,categoria_nomina,estado,cuevacoin_perfil_id,monto,idempotency_key,cuevacoin_pago_estado)
    VALUES(v_expense,v_worker,'SALARIOS','PENDIENTE',v_cc,25.50,v_expense_key,'PROCESANDO');
  INSERT INTO private.bc_payroll_bridge_key(secret) VALUES(v_key);

  IF to_regprocedure('public.bc7_payroll_finish_credit(uuid,uuid)') IS NOT NULL
     OR to_regprocedure('public.bc7_payroll_finish_withdrawal(uuid,uuid)') IS NOT NULL
     OR has_function_privilege('authenticated','private.bc7_payroll_finish_credit(uuid,uuid)','execute')
     OR has_function_privilege('authenticated','private.bc7_payroll_finish_withdrawal(uuid,uuid)','execute') THEN
    RAISE EXCEPTION 'F-04 UUID-only finishers remain callable';
  END IF;

  v_credit:=encode(extensions.hmac(convert_to('bc-cc-payroll-v1|CREDIT|'||v_salary::text||'|'||v_owner::text||'|'||v_cc::text||'|DEPOSITO|2550|'||v_salary_key::text||'|'||v_salary::text||'|'||v_tx::text,'UTF8'),v_key,'sha256'),'hex');
  v_withdrawal:=encode(extensions.hmac(convert_to('bc-cc-payroll-v1|WITHDRAWAL|'||v_expense::text||'|'||v_owner::text||'|'||v_cc::text||'|RETIRO|2550|'||v_expense_key::text||'|'||v_expense::text||'|'||v_tx::text,'UTF8'),v_key,'sha256'),'hex');

  v_denied:=false;
  BEGIN PERFORM public.bc7_payroll_finish_credit(v_salary,v_tx,repeat('0',64));
  EXCEPTION WHEN insufficient_privilege THEN v_denied:=true;END;
  IF NOT v_denied THEN RAISE EXCEPTION 'F-04 forged payroll receipt accepted';END IF;

  v_denied:=false;
  BEGIN PERFORM public.bc7_payroll_finish_credit(v_salary,gen_random_uuid(),v_credit);
  EXCEPTION WHEN insufficient_privilege THEN v_denied:=true;END;
  IF NOT v_denied THEN RAISE EXCEPTION 'F-04 receipt replayed with another transaction UUID';END IF;

  v_result:=public.bc7_payroll_finish_credit(v_salary,v_tx,v_credit);
  IF v_result->>'estado'<>'PAGADO' OR (SELECT cuevacoin_transaccion_id FROM public.bc_nomina_salarios WHERE id=v_salary) IS DISTINCT FROM v_tx THEN
    RAISE EXCEPTION 'F-04 valid credit receipt did not finish its exact operation';
  END IF;
  v_result:=public.bc7_payroll_finish_credit(v_salary,v_tx,v_credit);
  IF v_result->>'estado'<>'PAGADO' THEN RAISE EXCEPTION 'F-04 exact credit retry failed';END IF;

  v_denied:=false;
  BEGIN PERFORM public.bc7_payroll_finish_withdrawal(v_expense,v_tx,repeat('0',64));
  EXCEPTION WHEN insufficient_privilege THEN v_denied:=true;END;
  IF NOT v_denied THEN RAISE EXCEPTION 'F-04 forged withdrawal receipt accepted';END IF;

  v_result:=public.bc7_payroll_finish_withdrawal(v_expense,v_tx,v_withdrawal);
  IF v_result->>'estado'<>'APROBADO' OR (SELECT cuevacoin_transaccion_id FROM public.gastos WHERE id=v_expense) IS DISTINCT FROM v_tx THEN
    RAISE EXCEPTION 'F-04 valid withdrawal receipt did not finish its exact operation';
  END IF;

  DELETE FROM private.bc_payroll_bridge_key;
  v_denied:=false;
  BEGIN PERFORM public.bc7_payroll_finish_credit(v_salary,v_tx,v_credit);
  EXCEPTION WHEN insufficient_privilege THEN v_denied:=true;END;
  IF NOT v_denied THEN RAISE EXCEPTION 'F-04 missing secret did not fail closed';END IF;
  RAISE NOTICE 'F04_PAYROLL_SERVER_RECEIPTS_PASS';
END $test$;
ROLLBACK;
