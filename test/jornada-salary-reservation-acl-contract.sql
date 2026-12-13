-- Disposable PostgreSQL: browser roles cannot assert CuevaCoin receipts.
DO $test$
BEGIN
 IF has_function_privilege('authenticated','public.bc7_payroll_register_salary_service(uuid,uuid,uuid,text,numeric,text,uuid)','EXECUTE')
 OR has_function_privilege('authenticated','public.bc7_payroll_confirm_reservation_service(uuid,uuid,uuid)','EXECUTE')
 OR has_function_privilege('anon','public.bc7_payroll_confirm_reservation_service(uuid,uuid,uuid)','EXECUTE')
 OR has_function_privilege('authenticated','public.bc7_payroll_confirm_rejection_service(uuid,uuid,text,uuid,uuid)','EXECUTE')
 OR NOT has_function_privilege('service_role','public.bc7_payroll_confirm_reservation_service(uuid,uuid,uuid)','EXECUTE') THEN
   RAISE EXCEPTION 'Salary receipt privilege boundary broken';
 END IF;
 IF has_table_privilege('authenticated','public.bc7_transfer_receipt_responses','SELECT')
 OR has_table_privilege('authenticated','public.bc7_transfer_receipt_candidates','SELECT')
 OR has_function_privilege('anon','public.bc7_respond_transfer_receipt(uuid,jsonb)','EXECUTE') THEN
   RAISE EXCEPTION 'Transfer receipt privilege boundary broken';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='gastos_cuevacoin_pago_estado_check' AND pg_get_constraintdef(oid) LIKE '%RESERVADO%') THEN
   RAISE EXCEPTION 'RESERVADO missing';
 END IF;
 RAISE NOTICE 'PASS receipt ACLs and reservation state';
END $test$;