-- Disposable regression using the real previous price-count contract.
BEGIN;
DO $test$
DECLARE owner_id uuid:='20000000-0000-0000-0000-000000000001'; worker_id uuid:='95000000-0000-0000-0000-000000000003';
 sid uuid:='94000000-0000-0000-0000-000000000001'; d date; r jsonb; x jsonb; expected numeric; denied boolean:=false;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
 PERFORM set_config('test.bc_admin','true',true);
 PERFORM set_config('test.perms','turnos:ver,turnos:editar_any',true);
 SELECT fecha INTO STRICT d FROM public.turno_jornada_programacion WHERE id=sid;
 SELECT sum(unidades_vendidas_precio_anterior*precio_anterior) INTO expected FROM public.turno_jornada_cambios_precio WHERE turno_sesion_id=sid AND estado='APLICADO';
 IF expected IS NULL OR expected<=0 THEN RAISE EXCEPTION 'Missing price count evidence';END IF;
 r:=public.bc7_payroll_live_preview(d);
 SELECT value INTO x FROM jsonb_array_elements(r) WHERE value->>'id'=sid::text;
 IF x IS NULL OR (x->>'ventas_atribuidas')::numeric IS DISTINCT FROM expected
 OR (x->>'salario_sobre_atribuidas')::numeric IS DISTINCT FROM round(expected*0.05,2)
 OR (x->>'unidades_atribuidas')::numeric IS DISTINCT FROM 2
 OR (x->>'politica_activa')::boolean IS DISTINCT FROM false THEN RAISE EXCEPTION 'LIVE preview did not retain scope, sale and salary evidence %',x;END IF;
 PERFORM set_config('request.jwt.claim.sub',worker_id::text,true);
 PERFORM set_config('test.bc_admin','false',true);
 PERFORM set_config('test.perms','turnos:ver',true);
 BEGIN PERFORM public.bc7_payroll_live_preview(d);EXCEPTION WHEN insufficient_privilege THEN denied:=true;END;
 IF NOT denied OR has_function_privilege('anon','public.bc7_payroll_live_preview(date)','execute') THEN RAISE EXCEPTION 'Private preview exposed to worker';END IF;
 RAISE NOTICE 'BC_PAYROLL_LIVE_PREVIEW_PASS';
END $test$;
ROLLBACK;
