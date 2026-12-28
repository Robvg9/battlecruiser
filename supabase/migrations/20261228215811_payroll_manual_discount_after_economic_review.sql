-- Preserve the separate owner decision for an additional manual payroll discount.
-- Economic reconciliation remains recorded in the salary net; it does not pre-answer
-- the owner's later choice in Nómina -> Salarios.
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
 v_prior_resolution_state text;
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

 -- A resolved economic row is immutable for this decision; do not reopen an
 -- existing manual-discount choice on retries or repeat approvals.
 SELECT estado INTO v_prior_resolution_state
 FROM public.bc_payroll_economic_resolution
 WHERE salario_id=p_salary_id
 FOR UPDATE;

 v_result:=public.bc7_payroll_economic_resolve(p_salary_id,true,p_prior_shortage_discount,p_motivo);

 -- The economic discount above is already included in salario_neto. Keep the
 -- separate additional discount decision pending so the owner can enter an
 -- optional extra amount in Nómina -> Salarios before any CuevaCoin credit.
 IF v_prior_resolution_state IS DISTINCT FROM 'RESUELTO'
    AND v_result->>'estado'='RESUELTO' THEN
   UPDATE public.bc_nomina_salarios
   SET decision_descuento='PENDIENTE',
       decision_descuento_en=NULL,
       decision_descuento_por=NULL,
       actualizado_en=now()
   WHERE id=p_salary_id
     AND estado='LISTO_PARA_PAGO'
     AND pagado_en IS NULL
     AND cuevacoin_transaccion_id IS NULL;
 END IF;

 RETURN v_result||jsonb_build_object(
   'sobrante_disponible',p_expected_available,
   'cobertura_hasta',p_coverage_end,
   'decision_descuento','PENDIENTE',
   'manual_discount_required',true
 );
END
$function$;
