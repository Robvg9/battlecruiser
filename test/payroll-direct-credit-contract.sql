BEGIN;
SELECT set_config('request.jwt.claim.sub','00000000-0000-0000-0000-000000000001',true);

INSERT INTO public.bc_payroll_economic_policy(almacen_id)
VALUES
('00000000-0000-0000-0000-000000000010'),
('00000000-0000-0000-0000-000000000011');

-- 1) A manual total of 6,000 combines with only the 4,000 required prior surplus.
INSERT INTO public.bc_nomina_salarios(
 id,almacen_id,turno_id,sucesor_turno_id,fecha_inicio,fecha_fin,estado,
 decision_descuento,descuentos_aprobados,salario_bruto,salario_neto,snapshot
) VALUES (
 '00000000-0000-0000-0000-000000000101',
 '00000000-0000-0000-0000-000000000010',
 '00000000-0000-0000-0000-000000000201',
 '00000000-0000-0000-0000-000000000301',
 '2026-12-19','2026-12-20','REVISION_MANUAL',
 'PENDIENTE',0,10000,10000,
 '{"sesiones":[{"id":"00000000-0000-0000-0000-000000000401","estado":"COMPLETADA","fecha":"2026-12-20"}]}'::jsonb
);
INSERT INTO public.bc_payroll_economic_turn(turno_id,almacen_id,fecha_fin,diferencia,valido)
VALUES('00000000-0000-0000-0000-000000000201','00000000-0000-0000-0000-000000000010','2026-12-20',10000,true);
INSERT INTO public.bc_payroll_economic_surplus(id,almacen_id,turno_id,fecha,importe,reservado_apertura)
VALUES('00000000-0000-0000-0000-000000000501','00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000601','2026-12-18',4000,0);
INSERT INTO public.bc7_test_preview(salary_id,diferencia,diferencia_sucesora,sobrante_disponible,cobertura_hasta)
VALUES('00000000-0000-0000-0000-000000000101',10000,0,4000,'2026-12-20');

DO $$
DECLARE r jsonb; s public.bc_nomina_salarios%ROWTYPE; e public.bc_payroll_economic_resolution%ROWTYPE;
BEGIN
  r:=public.bc7_payroll_prepare_manual_credit(
    '00000000-0000-0000-0000-000000000101',6000,
    '10000000-0000-0000-0000-000000000001'
  );
  SELECT * INTO s FROM public.bc_nomina_salarios WHERE id='00000000-0000-0000-0000-000000000101';
  SELECT * INTO e FROM public.bc_payroll_economic_resolution WHERE salario_id=s.id;
  IF r->>'ok'<>'true' OR s.estado<>'LISTO_PARA_PAGO' OR s.decision_descuento<>'CON_DESCUENTO'
     OR s.descuentos_aprobados<>6000 OR s.salario_neto<>4000
     OR e.estado<>'RESUELTO' OR e.compensacion<>4000 OR e.descuento_automatico<>0 THEN
    RAISE EXCEPTION 'Direct manual settlement did not apply the entered total and required prior compensation.';
  END IF;
  IF (SELECT coalesce(sum(importe),0) FROM public.bc_payroll_economic_allocation WHERE salario_id=s.id)<>4000 THEN
    RAISE EXCEPTION 'The prior surplus allocation does not match the remaining shortage.';
  END IF;
  IF (SELECT diferencia FROM public.bc_payroll_economic_turn WHERE turno_id=s.turno_id)<>4000 THEN
    RAISE EXCEPTION 'The economic turn was not reduced by the exact manual discount.';
  END IF;
  r:=public.bc7_payroll_prepare_manual_credit(
    '00000000-0000-0000-0000-000000000101',6000,
    '10000000-0000-0000-0000-000000000001'
  );
  IF r->>'repetido'<>'true'
     OR (SELECT count(*) FROM public.bc_nomina_descuentos_adicionales WHERE salary_id=s.id)<>1 THEN
    RAISE EXCEPTION 'The manual discount retry was not idempotent.';
  END IF;
END
$$;

-- 2) A deduction larger than the remaining shortage becomes new economic surplus.
INSERT INTO public.bc_nomina_salarios(
 id,almacen_id,turno_id,fecha_inicio,fecha_fin,estado,decision_descuento,
 descuentos_aprobados,salario_bruto,salario_neto,snapshot
) VALUES (
 '00000000-0000-0000-0000-000000000102',
 '00000000-0000-0000-0000-000000000010',
 '00000000-0000-0000-0000-000000000202',
 '2026-12-21','2026-12-23','REVISION_MANUAL','PENDIENTE',0,10000,10000,
 '{"sesiones":[{"id":"00000000-0000-0000-0000-000000000402","estado":"COMPLETADA","fecha":"2026-12-23"}]}'::jsonb
);
INSERT INTO public.bc_payroll_economic_turn(turno_id,almacen_id,fecha_fin,diferencia,valido)
VALUES('00000000-0000-0000-0000-000000000202','00000000-0000-0000-0000-000000000010','2026-12-23',5000,true);
INSERT INTO public.bc_payroll_economic_surplus(id,almacen_id,turno_id,fecha,importe,reservado_apertura)
VALUES('00000000-0000-0000-0000-000000000502','00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000602','2026-12-20',1000,0);
INSERT INTO public.bc7_test_preview(salary_id,diferencia,diferencia_sucesora,sobrante_disponible,cobertura_hasta)
VALUES('00000000-0000-0000-0000-000000000102',5000,0,1000,'2026-12-23');

DO $$
DECLARE r jsonb; s public.bc_nomina_salarios%ROWTYPE;
BEGIN
  r:=public.bc7_payroll_prepare_manual_credit(
    '00000000-0000-0000-0000-000000000102',7000,
    '10000000-0000-0000-0000-000000000002'
  );
  SELECT * INTO s FROM public.bc_nomina_salarios WHERE id='00000000-0000-0000-0000-000000000102';
  IF r->>'ok'<>'true' OR s.salario_neto<>3000
     OR (SELECT diferencia FROM public.bc_payroll_economic_turn WHERE turno_id=s.turno_id)<>-2000
     OR (SELECT importe FROM public.bc_payroll_economic_surplus WHERE turno_id=s.turno_id)<>2000 THEN
    RAISE EXCEPTION 'Discount excess was not reflected as economic surplus.';
  END IF;
END
$$;

-- 3) A below-minimum deduction is rejected atomically, before salary changes.
INSERT INTO public.bc_nomina_salarios(
 id,almacen_id,turno_id,fecha_inicio,fecha_fin,estado,decision_descuento,
 descuentos_aprobados,salario_bruto,salario_neto,snapshot
) VALUES (
 '00000000-0000-0000-0000-000000000103',
 '00000000-0000-0000-0000-000000000010',
 '00000000-0000-0000-0000-000000000203',
 '2026-12-24','2026-12-25','REVISION_MANUAL','PENDIENTE',0,10000,10000,
 '{"sesiones":[{"id":"00000000-0000-0000-0000-000000000403","estado":"COMPLETADA","fecha":"2026-12-25"}]}'::jsonb
);
INSERT INTO public.bc_payroll_economic_turn(turno_id,almacen_id,fecha_fin,diferencia,valido)
VALUES('00000000-0000-0000-0000-000000000203','00000000-0000-0000-0000-000000000010','2026-12-25',8000,true);
INSERT INTO public.bc_payroll_economic_surplus(id,almacen_id,turno_id,fecha,importe,reservado_apertura)
VALUES('00000000-0000-0000-0000-000000000503','00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000603','2026-12-23',1000,0);
INSERT INTO public.bc7_test_preview(salary_id,diferencia,diferencia_sucesora,sobrante_disponible,cobertura_hasta)
VALUES('00000000-0000-0000-0000-000000000103',8000,0,1000,'2026-12-25');

DO $$
DECLARE rejected boolean:=false; s public.bc_nomina_salarios%ROWTYPE;
BEGIN
  BEGIN
    PERFORM public.bc7_payroll_prepare_manual_credit(
      '00000000-0000-0000-0000-000000000103',1000,
      '10000000-0000-0000-0000-000000000003'
    );
  EXCEPTION WHEN check_violation THEN rejected:=true;
  END;
  SELECT * INTO s FROM public.bc_nomina_salarios WHERE id='00000000-0000-0000-0000-000000000103';
  IF NOT rejected OR s.estado<>'REVISION_MANUAL' OR s.descuentos_aprobados<>0
     OR EXISTS(SELECT 1 FROM public.bc_payroll_economic_resolution WHERE salario_id=s.id)
     OR EXISTS(SELECT 1 FROM public.bc_nomina_descuentos_adicionales WHERE salary_id=s.id) THEN
    RAISE EXCEPTION 'An insufficient manual discount was not rejected atomically.';
  END IF;
END
$$;

-- 4) Revert an unpaid old automatic proposal without disturbing previous use
-- of the same surplus. Recalculate exactly the amount selected manually.
INSERT INTO public.bc_nomina_salarios(
 id,almacen_id,turno_id,fecha_inicio,fecha_fin,estado,decision_descuento,
 descuentos_aprobados,salario_bruto,salario_neto,snapshot
) VALUES
(
 '00000000-0000-0000-0000-000000000104',
 '00000000-0000-0000-0000-000000000010',
 '00000000-0000-0000-0000-000000000204',
 '2026-12-12','2026-12-13','PAGADO','SIN_DESCUENTO',0,9500,9500,'{}'::jsonb
),
(
 '00000000-0000-0000-0000-000000000105',
 '00000000-0000-0000-0000-000000000010',
 '00000000-0000-0000-0000-000000000205',
 '2026-12-19','2026-12-20','LISTO_PARA_PAGO','PENDIENTE',
 5089,10557.50,5468.50,
 '{"sesiones":[{"id":"00000000-0000-0000-0000-000000000405","estado":"COMPLETADA","fecha":"2026-12-20"}],"compensacion_faltantes":{"estado":"RESUELTO","descuento":5089,"compensacion":6481}}'::jsonb
);
INSERT INTO public.bc_payroll_economic_turn(turno_id,almacen_id,fecha_fin,diferencia,valido)
VALUES('00000000-0000-0000-0000-000000000205','00000000-0000-0000-0000-000000000010','2026-12-20',11570,true);
INSERT INTO public.bc_payroll_economic_resolution(
 salario_id,turno_id,sucesor_turno_id,diferencia,saldo_sucesor,descuento_previo_faltante,
 compensacion,descuento_automatico,estado,razon
) VALUES(
 '00000000-0000-0000-0000-000000000105','00000000-0000-0000-0000-000000000205',
 '00000000-0000-0000-0000-000000000301',11570,0,0,6481,5089,'RESUELTO','COMPENSACION_CALCULADA'
);
INSERT INTO public.bc_payroll_economic_surplus(id,almacen_id,turno_id,fecha,importe,reservado_apertura)
VALUES
('00000000-0000-0000-0000-000000000504','00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000604','2026-12-11',5510,100),
('00000000-0000-0000-0000-000000000505','00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000605','2026-12-18',5741,0);
INSERT INTO public.bc_payroll_economic_allocation(salario_id,sobrante_id,importe)
VALUES
('00000000-0000-0000-0000-000000000104','00000000-0000-0000-0000-000000000504',4670),
('00000000-0000-0000-0000-000000000105','00000000-0000-0000-0000-000000000504',740),
('00000000-0000-0000-0000-000000000105','00000000-0000-0000-0000-000000000505',5741);
INSERT INTO public.bc7_test_preview(salary_id,diferencia,diferencia_sucesora,sobrante_disponible,cobertura_hasta)
VALUES('00000000-0000-0000-0000-000000000105',11570,2460,6481,'2026-12-25');

DO $$
DECLARE r jsonb; s public.bc_nomina_salarios%ROWTYPE; e public.bc_payroll_economic_resolution%ROWTYPE;
BEGIN
  r:=public.bc7_payroll_prepare_manual_credit(
    '00000000-0000-0000-0000-000000000105',6000,
    '10000000-0000-0000-0000-000000000005'
  );
  SELECT * INTO s FROM public.bc_nomina_salarios WHERE id='00000000-0000-0000-0000-000000000105';
  SELECT * INTO e FROM public.bc_payroll_economic_resolution WHERE salario_id=s.id;
  IF r->>'ok'<>'true' OR s.salario_neto<>4557.50 OR s.descuentos_aprobados<>6000
     OR s.decision_descuento<>'CON_DESCUENTO' OR e.compensacion<>5570 OR e.descuento_automatico<>0 THEN
    RAISE EXCEPTION 'Old unpaid automatic proposal was not safely converted to the direct manual total.';
  END IF;
  IF (SELECT count(*) FROM public.bc_payroll_economic_allocation WHERE salario_id=s.id)<>2
     OR (SELECT coalesce(sum(importe),0) FROM public.bc_payroll_economic_allocation WHERE salario_id=s.id)<>5570
     OR (SELECT importe FROM public.bc_payroll_economic_surplus WHERE id='00000000-0000-0000-0000-000000000504')<>5510
     OR (SELECT importe FROM public.bc_payroll_economic_surplus WHERE id='00000000-0000-0000-0000-000000000505')<>5741
     OR (SELECT importe FROM public.bc_payroll_economic_allocation WHERE salario_id='00000000-0000-0000-0000-000000000104' AND sobrante_id='00000000-0000-0000-0000-000000000504')<>4670 THEN
    RAISE EXCEPTION 'Automatic reclassification changed historical allocations or consumed too much surplus.';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.turno_eventos WHERE turno_id=s.turno_id AND tipo='NOMINA_PROPUESTA_AUTOMATICA_REVERTIDA_SIN_PAGO')
     OR NOT EXISTS(SELECT 1 FROM public.turno_eventos WHERE turno_id=s.turno_id AND tipo='NOMINA_DESCUENTO_TOTAL_MANUAL_DIRECTO') THEN
    RAISE EXCEPTION 'The automatic reversal and direct discount are missing audit events.';
  END IF;
END
$$;

-- 5) If a later salary already consumed part of the old allocation, reopening
-- the earlier automatic calculation is rejected without changing it.
INSERT INTO public.bc_nomina_salarios(
 id,almacen_id,turno_id,fecha_inicio,fecha_fin,estado,decision_descuento,
 descuentos_aprobados,salario_bruto,salario_neto,snapshot
) VALUES
(
 '00000000-0000-0000-0000-000000000106',
 '00000000-0000-0000-0000-000000000011',
 '00000000-0000-0000-0000-000000000206',
 '2026-12-20','2026-12-21','LISTO_PARA_PAGO','PENDIENTE',
 500,10000,9500,'{"sesiones":[{"id":"00000000-0000-0000-0000-000000000406","estado":"COMPLETADA","fecha":"2026-12-21"}]}'::jsonb
),
(
 '00000000-0000-0000-0000-000000000107',
 '00000000-0000-0000-0000-000000000011',
 '00000000-0000-0000-0000-000000000207',
 '2026-12-22','2026-12-23','PAGADO','SIN_DESCUENTO',0,5000,5000,'{}'::jsonb
);
INSERT INTO public.bc_payroll_economic_resolution(
 salario_id,turno_id,sucesor_turno_id,diferencia,saldo_sucesor,descuento_previo_faltante,
 compensacion,descuento_automatico,estado,razon
) VALUES(
 '00000000-0000-0000-0000-000000000106','00000000-0000-0000-0000-000000000206',
 NULL,500,0,0,1000,500,'RESUELTO','COMPENSACION_CALCULADA'
);
INSERT INTO public.bc_payroll_economic_surplus(id,almacen_id,turno_id,fecha,importe,reservado_apertura)
VALUES('00000000-0000-0000-0000-000000000506','00000000-0000-0000-0000-000000000011','00000000-0000-0000-0000-000000000606','2026-12-19',1000,0);
INSERT INTO public.bc_payroll_economic_allocation(salario_id,sobrante_id,importe)
VALUES
('00000000-0000-0000-0000-000000000106','00000000-0000-0000-0000-000000000506',900),
('00000000-0000-0000-0000-000000000107','00000000-0000-0000-0000-000000000506',100);
INSERT INTO public.bc7_test_preview(salary_id,diferencia,diferencia_sucesora,sobrante_disponible,cobertura_hasta)
VALUES('00000000-0000-0000-0000-000000000106',500,0,0,'2026-12-23');

DO $$
DECLARE rejected boolean:=false; s public.bc_nomina_salarios%ROWTYPE;
BEGIN
  BEGIN
    PERFORM public.bc7_payroll_prepare_manual_credit(
      '00000000-0000-0000-0000-000000000106',1000,
      '10000000-0000-0000-0000-000000000006'
    );
  EXCEPTION WHEN check_violation THEN rejected:=true;
  END;
  SELECT * INTO s FROM public.bc_nomina_salarios WHERE id='00000000-0000-0000-0000-000000000106';
  IF NOT rejected OR s.estado<>'LISTO_PARA_PAGO' OR s.salario_neto<>9500
     OR (SELECT importe FROM public.bc_payroll_economic_allocation WHERE salario_id=s.id)<>900 THEN
    RAISE EXCEPTION 'A surplus already committed by a later salary was incorrectly reopened.';
  END IF;
END
$$;

ROLLBACK;
