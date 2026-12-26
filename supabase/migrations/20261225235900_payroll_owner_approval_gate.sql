-- Owner-gated economic payroll reconciliation.
-- Capturing jornada evidence remains automatic; applying surplus/shortage adjustments does not.
CREATE OR REPLACE FUNCTION public.bc7_payroll_unlock_predecessor(p_successor_turn_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_store uuid;v_count integer;n record;a record;b record;
BEGIN
 PERFORM public.bc7_payroll_assert_admin();
 SELECT almacen_id INTO v_store FROM public.turnos WHERE id=p_successor_turn_id;
 IF v_store IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended('bc-payroll-econ:'||v_store::text,0)); END IF;
 IF v_store='672a50ad-3dc5-4f19-9f03-064cb97aa406' AND NOT EXISTS(SELECT 1 FROM public.bc_payroll_economic_policy WHERE almacen_id=v_store) THEN
 RAISE EXCEPTION 'Configura el saldo de apertura de La Cueva antes de aprobar la jornada.' USING ERRCODE='23514'; END IF;
 v_count:=public.bc7_payroll_unlock_predecessor_before_economic(p_successor_turn_id);
 IF NOT EXISTS(SELECT 1 FROM public.bc_payroll_economic_policy WHERE almacen_id=v_store) THEN RETURN v_count; END IF;
 PERFORM public.bc7_payroll_economic_capture(p_successor_turn_id);
 FOR n IN SELECT s.id,s.turno_id FROM public.bc_nomina_salarios s
   JOIN public.bc_payroll_economic_policy c ON c.almacen_id=s.almacen_id AND s.fecha_inicio>=c.inicio
   WHERE s.sucesor_turno_id=p_successor_turn_id AND s.estado IN ('LISTO_PARA_PAGO','REVISION_MANUAL')
     AND NOT EXISTS(SELECT 1 FROM public.bc_payroll_economic_resolution r WHERE r.salario_id=s.id)
   ORDER BY s.fecha_inicio,s.id
 LOOP
   PERFORM public.bc7_payroll_economic_capture(n.turno_id);
   SELECT * INTO a FROM public.bc_payroll_economic_turn WHERE turno_id=n.turno_id;
   SELECT * INTO b FROM public.bc_payroll_economic_turn WHERE turno_id=p_successor_turn_id;
   IF NOT coalesce(a.valido,false) OR NOT coalesce(b.valido,false) OR a.diferencia IS NULL THEN
     INSERT INTO public.bc_payroll_economic_resolution(salario_id,turno_id,sucesor_turno_id,diferencia,saldo_sucesor,estado,razon,motivo_revision)
     VALUES(n.id,n.turno_id,p_successor_turn_id,a.diferencia,b.diferencia,'REVISION','EVIDENCIA_INCOMPLETA',
       'La jornada queda retenida hasta que el Dueño revise la evidencia económica.')
     ON CONFLICT(salario_id) DO NOTHING;
     UPDATE public.bc_nomina_salarios SET estado='REVISION_MANUAL',actualizado_en=now()
     WHERE id=n.id AND estado NOT IN ('PAGADO','PROCESANDO') AND pagado_en IS NULL AND cuevacoin_transaccion_id IS NULL;
   ELSIF a.diferencia>0 THEN
     INSERT INTO public.bc_payroll_economic_resolution(salario_id,turno_id,sucesor_turno_id,diferencia,saldo_sucesor,estado,razon,motivo_revision)
     VALUES(n.id,n.turno_id,p_successor_turn_id,a.diferencia,b.diferencia,'REVISION','APROBACION_DUENO_PENDIENTE',
       'Faltante detectado. No se aplicará compensación ni descuento sin aprobación expresa del Dueño.')
     ON CONFLICT(salario_id) DO NOTHING;
     UPDATE public.bc_nomina_salarios SET estado='REVISION_MANUAL',actualizado_en=now()
     WHERE id=n.id AND estado NOT IN ('PAGADO','PROCESANDO') AND pagado_en IS NULL AND cuevacoin_transaccion_id IS NULL;
   END IF;
 END LOOP;
 RETURN v_count;
END $function$
;
CREATE OR REPLACE FUNCTION public.bc7_payroll_economic_resolve(p_salary_id uuid, p_review boolean DEFAULT false, p_prior_shortage_discount numeric DEFAULT 0, p_motivo text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE n public.bc_nomina_salarios%ROWTYPE;a public.bc_payroll_economic_turn%ROWTYPE;
 b public.bc_payroll_economic_turn%ROWTYPE;r public.bc_payroll_economic_resolution%ROWTYPE;
 v_available numeric;v_plan jsonb;v_remaining numeric;v_take numeric;v_item record;v_reason text;
 v_comp numeric;v_discount numeric;v_latest_date date;
BEGIN
 IF NOT p_review THEN
   RAISE EXCEPTION 'La resolución económica requiere aprobación expresa del Dueño.' USING ERRCODE='42501';
 END IF;
 PERFORM public.bc7_payroll_assert_admin();
 SELECT * INTO n FROM public.bc_nomina_salarios WHERE id=p_salary_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Salario inexistente.' USING ERRCODE='23503'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('bc-payroll-econ:'||n.almacen_id::text,0));
 SELECT * INTO n FROM public.bc_nomina_salarios WHERE id=p_salary_id FOR UPDATE;
 IF n.estado IN ('PAGADO','PROCESANDO') OR n.sucesor_turno_id IS NULL THEN
   RAISE EXCEPTION 'Salario pagado, en proceso o sin sucesión validada.' USING ERRCODE='23514';
 END IF;
 SELECT * INTO r FROM public.bc_payroll_economic_resolution WHERE salario_id=n.id;
 IF FOUND AND r.estado='RESUELTO' THEN RETURN to_jsonb(r); END IF;
 IF NOT p_review AND FOUND AND r.razon<>'REVISION_ANTERIOR_PENDIENTE' THEN RETURN to_jsonb(r); END IF;
 SELECT * INTO a FROM public.bc_payroll_economic_turn WHERE turno_id=n.turno_id;
 SELECT * INTO b FROM public.bc_payroll_economic_turn WHERE turno_id=n.sucesor_turno_id;
 IF p_review AND length(btrim(coalesce(p_motivo,'')))<5 THEN
   RAISE EXCEPTION 'Se requiere motivo de revisión.' USING ERRCODE='23514';
 END IF;
 IF p_prior_shortage_discount IS NULL OR p_prior_shortage_discount<0
 OR p_prior_shortage_discount>n.descuentos_aprobados
 OR (NOT p_review AND p_prior_shortage_discount<>0) THEN
   RAISE EXCEPTION 'Descuento previo no válido.' USING ERRCODE='23514';
 END IF;
 IF NOT coalesce(a.valido,false) OR NOT coalesce(b.valido,false) OR a.almacen_id IS DISTINCT FROM n.almacen_id
 OR b.almacen_id IS DISTINCT FROM n.almacen_id OR b.fecha_inicio<=a.fecha_fin
 OR n.salario_neto IS NULL OR n.salario_bruto<n.descuentos_aprobados THEN
   v_reason:='EVIDENCIA_INCOMPLETA';
 ELSIF public.bc7_payroll_economic_has_gap(n.almacen_id,
   (SELECT inicio FROM public.bc_payroll_economic_policy WHERE almacen_id=n.almacen_id),a.fecha_inicio) THEN
   v_reason:='EVIDENCIA_ANTERIOR_INCOMPLETA';
 ELSIF EXISTS(SELECT 1 FROM public.bc_nomina_salarios earlier
   JOIN public.bc_payroll_economic_turn et ON et.turno_id=earlier.turno_id
   LEFT JOIN public.bc_payroll_economic_resolution er ON er.salario_id=earlier.id
   WHERE earlier.almacen_id=n.almacen_id AND et.fecha_fin<a.fecha_inicio
     AND earlier.estado <> 'PAGADO'
     AND (er.estado IS DISTINCT FROM 'RESUELTO')) THEN
   v_reason:='REVISION_ANTERIOR_PENDIENTE';
 ELSIF a.diferencia>0 AND n.descuentos_aprobados>0 AND NOT p_review THEN
   v_reason:='DESCUENTOS_PREVIOS_REQUIEREN_CLASIFICACION';
 ELSE
   SELECT greatest(coalesce(max(t.fecha_fin),b.fecha_fin),b.fecha_fin) INTO v_latest_date
   FROM public.bc_payroll_economic_turn t WHERE t.almacen_id=n.almacen_id AND t.valido;
   IF public.bc7_payroll_economic_has_gap(n.almacen_id,
      (SELECT inicio FROM public.bc_payroll_economic_policy WHERE almacen_id=n.almacen_id),
      v_latest_date+1) THEN
     v_reason:='EVIDENCIA_ANTERIOR_INCOMPLETA';
   ELSE
     SELECT coalesce(sum(s.importe-s.reservado_apertura-coalesce(x.usado,0)),0) INTO v_available
     FROM public.bc_payroll_economic_surplus s
     LEFT JOIN LATERAL (SELECT sum(l.importe) usado FROM public.bc_payroll_economic_allocation l WHERE l.sobrante_id=s.id) x ON true
     WHERE s.almacen_id=n.almacen_id AND s.fecha<=v_latest_date;
     v_plan:=public.bc7_payroll_economic_plan(a.diferencia,b.diferencia,v_available,n.salario_neto,p_prior_shortage_discount,p_review);
     v_reason:=v_plan->>'razon';
   END IF;
 END IF;
 IF coalesce(v_plan->>'estado','REVISION')<>'RESUELTO' THEN
   INSERT INTO public.bc_payroll_economic_resolution(salario_id,turno_id,sucesor_turno_id,diferencia,saldo_sucesor,estado,razon,revisado_por,motivo_revision)
   VALUES(n.id,n.turno_id,n.sucesor_turno_id,a.diferencia,b.diferencia,'REVISION',v_reason,
     CASE WHEN p_review THEN auth.uid() END,p_motivo)
   ON CONFLICT(salario_id) DO UPDATE SET razon=excluded.razon,revisado_por=excluded.revisado_por,
     motivo_revision=excluded.motivo_revision,actualizado_en=now() WHERE bc_payroll_economic_resolution.estado='REVISION';
   UPDATE public.bc_nomina_salarios SET estado='REVISION_MANUAL',actualizado_en=now() WHERE id=n.id;
   RETURN jsonb_build_object('estado','REVISION','razon',v_reason,'propuesta',v_plan);
 END IF;
 v_comp:=(v_plan->>'compensacion')::numeric;v_discount:=(v_plan->>'descuento')::numeric;
 INSERT INTO public.bc_payroll_economic_resolution(salario_id,turno_id,sucesor_turno_id,diferencia,saldo_sucesor,
   descuento_previo_faltante,compensacion,descuento_automatico,estado,razon,revisado_por,motivo_revision)
 VALUES(n.id,n.turno_id,n.sucesor_turno_id,a.diferencia,b.diferencia,p_prior_shortage_discount,v_comp,v_discount,'RESUELTO',v_reason,
   CASE WHEN p_review THEN auth.uid() END,p_motivo)
 ON CONFLICT(salario_id) DO UPDATE SET descuento_previo_faltante=excluded.descuento_previo_faltante,
   compensacion=excluded.compensacion,descuento_automatico=excluded.descuento_automatico,
   estado='RESUELTO',razon=excluded.razon,revisado_por=excluded.revisado_por,motivo_revision=excluded.motivo_revision,actualizado_en=now()
 WHERE bc_payroll_economic_resolution.estado='REVISION';
 v_remaining:=v_comp;
 -- Oldest eligible credit first, including the explicitly confirmed opening surplus.
 FOR v_item IN SELECT s.id,s.importe-s.reservado_apertura-coalesce((SELECT sum(l.importe) FROM public.bc_payroll_economic_allocation l WHERE l.sobrante_id=s.id),0) disponible
   FROM public.bc_payroll_economic_surplus s WHERE s.almacen_id=n.almacen_id AND s.fecha<=v_latest_date
   ORDER BY s.fecha,s.turno_id NULLS FIRST,s.id
 LOOP
   EXIT WHEN v_remaining<=0;
   v_take:=least(v_remaining,v_item.disponible);
   IF v_take>0 THEN
     INSERT INTO public.bc_payroll_economic_allocation(salario_id,sobrante_id,importe) VALUES(n.id,v_item.id,v_take);
     v_remaining:=v_remaining-v_take;
   END IF;
 END LOOP;
 IF v_remaining<>0 THEN RAISE EXCEPTION 'No se pudo conciliar el saldo disponible.' USING ERRCODE='23514'; END IF;
 UPDATE public.bc_nomina_salarios SET descuentos_aprobados=descuentos_aprobados+v_discount,
   salario_neto=(v_plan->>'neto')::numeric,estado='LISTO_PARA_PAGO',
   decision_descuento=CASE WHEN v_discount>0 THEN 'CON_DESCUENTO' ELSE 'SIN_DESCUENTO' END,
   decision_descuento_en=now(),decision_descuento_por=auth.uid(),actualizado_en=now(),
   snapshot=snapshot||jsonb_build_object('compensacion_faltantes',v_plan||jsonb_build_object('sucesor_turno_id',b.turno_id,
     'descuento_previo_faltante',p_prior_shortage_discount,'revisado_por',CASE WHEN p_review THEN auth.uid() END,'motivo_revision',p_motivo))
 WHERE id=n.id;
 RETURN v_plan;
END $function$
;
CREATE OR REPLACE FUNCTION public.bc7_payroll_economic_review(p_salary_id uuid, p_prior_shortage_discount numeric, p_motivo text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 PERFORM public.bc7_payroll_assert_admin();
 RAISE EXCEPTION 'La revisión directa fue sustituida por vista previa y aprobación explícita. Actualiza BattleCruiser para revisar la propuesta antes de aplicarla.' USING ERRCODE='55000';
END $function$;
CREATE OR REPLACE FUNCTION public.bc7_payroll_economic_preview(p_salary_id uuid, p_prior_shortage_discount numeric DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
 n public.bc_nomina_salarios%ROWTYPE;
 a public.bc_payroll_economic_turn%ROWTYPE;
 b public.bc_payroll_economic_turn%ROWTYPE;
 v_latest_date date;
 v_available numeric:=0;
 v_plan jsonb;
 v_reason text;
BEGIN
 PERFORM public.bc7_payroll_assert_admin();
 SELECT * INTO n FROM public.bc_nomina_salarios WHERE id=p_salary_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Salario inexistente.' USING ERRCODE='23503'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('bc-payroll-econ:'||n.almacen_id::text,0));
 IF n.estado IN ('PAGADO','PROCESANDO') OR n.sucesor_turno_id IS NULL OR n.pagado_en IS NOT NULL OR n.cuevacoin_transaccion_id IS NOT NULL THEN
   RETURN jsonb_build_object('estado','REVISION','razon','SALARIO_NO_ELEGIBLE');
 END IF;
 SELECT * INTO a FROM public.bc_payroll_economic_turn WHERE turno_id=n.turno_id;
 SELECT * INTO b FROM public.bc_payroll_economic_turn WHERE turno_id=n.sucesor_turno_id;
 IF NOT coalesce(a.valido,false) OR NOT coalesce(b.valido,false)
   OR a.almacen_id IS DISTINCT FROM n.almacen_id OR b.almacen_id IS DISTINCT FROM n.almacen_id
   OR b.fecha_inicio<=a.fecha_fin OR n.salario_neto IS NULL OR n.salario_bruto<n.descuentos_aprobados THEN
   v_reason:='EVIDENCIA_INCOMPLETA';
 ELSIF p_prior_shortage_discount IS NULL OR p_prior_shortage_discount<0
   OR p_prior_shortage_discount>n.descuentos_aprobados THEN
   RAISE EXCEPTION 'Descuento previo no válido.' USING ERRCODE='23514';
 ELSIF public.bc7_payroll_economic_has_gap(n.almacen_id,
   (SELECT inicio FROM public.bc_payroll_economic_policy WHERE almacen_id=n.almacen_id),a.fecha_inicio) THEN
   v_reason:='EVIDENCIA_ANTERIOR_INCOMPLETA';
 ELSIF EXISTS(
   SELECT 1 FROM public.bc_nomina_salarios earlier
   JOIN public.bc_payroll_economic_turn et ON et.turno_id=earlier.turno_id
   LEFT JOIN public.bc_payroll_economic_resolution er ON er.salario_id=earlier.id
   WHERE earlier.almacen_id=n.almacen_id AND et.fecha_fin<a.fecha_inicio
     AND earlier.estado<>'PAGADO' AND er.estado IS DISTINCT FROM 'RESUELTO'
 ) THEN
   v_reason:='REVISION_ANTERIOR_PENDIENTE';
 ELSE
   SELECT greatest(coalesce(max(t.fecha_fin),b.fecha_fin),b.fecha_fin) INTO v_latest_date
   FROM public.bc_payroll_economic_turn t WHERE t.almacen_id=n.almacen_id AND t.valido;
   IF public.bc7_payroll_economic_has_gap(n.almacen_id,
      (SELECT inicio FROM public.bc_payroll_economic_policy WHERE almacen_id=n.almacen_id),
      v_latest_date+1) THEN
     v_reason:='EVIDENCIA_ANTERIOR_INCOMPLETA';
   ELSE
     SELECT coalesce(sum(s.importe-s.reservado_apertura-coalesce(x.usado,0)),0) INTO v_available
     FROM public.bc_payroll_economic_surplus s
     LEFT JOIN LATERAL (SELECT sum(l.importe) usado FROM public.bc_payroll_economic_allocation l WHERE l.sobrante_id=s.id) x ON true
     WHERE s.almacen_id=n.almacen_id AND s.fecha<=v_latest_date;
     v_plan:=public.bc7_payroll_economic_plan(a.diferencia,b.diferencia,v_available,n.salario_neto,p_prior_shortage_discount,true);
     v_reason:=v_plan->>'razon';
   END IF;
 END IF;
 RETURN jsonb_build_object(
   'estado',coalesce(v_plan->>'estado','REVISION'),
   'razon',coalesce(v_reason,'EVIDENCIA_INCOMPLETA'),
   'salario_id',n.id,'diferencia',a.diferencia,'diferencia_sucesora',b.diferencia,
   'sobrante_disponible',round(coalesce(v_available,0),2),
   'cobertura_hasta',v_latest_date,'propuesta',coalesce(v_plan,jsonb_build_object('estado','REVISION','razon',coalesce(v_reason,'EVIDENCIA_INCOMPLETA')))
 );
END
$function$;
CREATE OR REPLACE FUNCTION public.bc7_payroll_economic_approve(
 p_salary_id uuid,
 p_prior_shortage_discount numeric,
 p_motivo text,
 p_expected_compensation numeric,
 p_expected_discount numeric,
 p_expected_available numeric,
 p_coverage_end date
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
 v_store uuid;
 v_preview jsonb;
 v_plan jsonb;
 v_result jsonb;
BEGIN
 PERFORM public.bc7_payroll_assert_admin();
 SELECT almacen_id INTO v_store FROM public.bc_nomina_salarios WHERE id=p_salary_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Salario inexistente.' USING ERRCODE='23503'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('bc-payroll-econ:'||v_store::text,0));
 v_preview:=public.bc7_payroll_economic_preview(p_salary_id,p_prior_shortage_discount);
 v_plan:=v_preview->'propuesta';
 IF v_preview->>'estado'<>'RESUELTO' THEN
   RAISE EXCEPTION 'La propuesta no está lista para aprobar: %',coalesce(v_preview->>'razon','EVIDENCIA_INCOMPLETA') USING ERRCODE='23514';
 END IF;
 IF p_expected_compensation IS NULL OR p_expected_discount IS NULL OR p_expected_available IS NULL OR p_coverage_end IS NULL
   OR round((v_plan->>'compensacion')::numeric,2) IS DISTINCT FROM round(p_expected_compensation,2)
   OR round((v_plan->>'descuento')::numeric,2) IS DISTINCT FROM round(p_expected_discount,2)
   OR round((v_preview->>'sobrante_disponible')::numeric,2) IS DISTINCT FROM round(p_expected_available,2)
   OR (v_preview->>'cobertura_hasta')::date IS DISTINCT FROM p_coverage_end THEN
   RAISE EXCEPTION 'Los saldos cambiaron desde la vista previa. Vuelve a consultar y confirma la nueva propuesta.' USING ERRCODE='40001';
 END IF;
 v_result:=public.bc7_payroll_economic_resolve(p_salary_id,true,p_prior_shortage_discount,p_motivo);
 RETURN v_result||jsonb_build_object('sobrante_disponible',p_expected_available,'cobertura_hasta',p_coverage_end);
END
$function$;
REVOKE ALL ON FUNCTION public.bc7_payroll_economic_review(uuid,numeric,text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.bc7_payroll_economic_preview(uuid,numeric) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.bc7_payroll_economic_approve(uuid,numeric,text,numeric,numeric,numeric,date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bc7_payroll_economic_preview(uuid,numeric) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bc7_payroll_economic_approve(uuid,numeric,text,numeric,numeric,numeric,date) TO authenticated;
