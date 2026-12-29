-- One-step manual salary settlement from Nómina -> Salarios.
-- The owner's total discount is applied directly to the salary and economic turn.
-- Prior surpluses are allocated only for the part of the shortage not covered by
-- this manual discount. Any excess discount remains available as economic surplus.
BEGIN;

CREATE OR REPLACE FUNCTION public.bc7_payroll_prepare_manual_credit(
  p_salary_id uuid,
  p_total_discount numeric,
  p_idempotency_key uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_salary public.bc_nomina_salarios%ROWTYPE;
  v_resolution public.bc_payroll_economic_resolution%ROWTYPE;
  v_existing_discount public.bc_nomina_descuentos_adicionales%ROWTYPE;
  v_preview jsonb;
  v_discount_result jsonb;
  v_previous_resolution jsonb;
  v_previous_allocations jsonb;
  v_event_session_id uuid;
  v_store_id uuid;
  v_policy_exists boolean;
  v_old_automatic_discount numeric(14,2) := 0;
  v_existing_total numeric(14,2) := 0;
  v_gross numeric(14,2);
  v_new_discount numeric(14,2);
  v_difference numeric(14,2);
  v_successor_difference numeric(14,2);
  v_available numeric(14,2) := 0;
  v_required_discount numeric(14,2) := 0;
  v_compensation numeric(14,2) := 0;
  v_remaining numeric(14,2) := 0;
  v_latest_date date;
  v_motivo text;
  v_item record;
  v_take numeric(14,2);
  v_allocation_left numeric(14,2);
BEGIN
  PERFORM public.bc7_payroll_assert_admin();

  IF p_salary_id IS NULL OR p_total_discount IS NULL
     OR p_total_discount < 0 OR p_total_discount <> round(p_total_discount,2) THEN
    RAISE EXCEPTION 'Introduce un descuento válido, con hasta dos decimales.'
      USING ERRCODE='22023';
  END IF;

  SELECT almacen_id
  INTO v_store_id
  FROM public.bc_nomina_salarios
  WHERE id=p_salary_id;

  IF v_store_id IS NULL THEN
    RAISE EXCEPTION 'Salario no encontrado.'
      USING ERRCODE='23503';
  END IF;

  -- Serialize the complete preparation with the same warehouse lock used by
  -- economic reconciliation and the CuevaCoin credit bridge.
  PERFORM pg_advisory_xact_lock(hashtextextended('bc-payroll-econ:'||v_store_id::text,0));

  SELECT *
  INTO v_salary
  FROM public.bc_nomina_salarios
  WHERE id=p_salary_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Salario no encontrado.'
      USING ERRCODE='23503';
  END IF;

  -- Safe replay after a lost browser response.
  IF p_idempotency_key IS NOT NULL THEN
    SELECT *
    INTO v_existing_discount
    FROM public.bc_nomina_descuentos_adicionales
    WHERE idempotency_key=p_idempotency_key
    FOR UPDATE;

    IF FOUND THEN
      IF v_existing_discount.salary_id IS DISTINCT FROM p_salary_id
         OR v_salary.decision_descuento IS DISTINCT FROM 'CON_DESCUENTO'
         OR round(v_salary.descuentos_aprobados,2) IS DISTINCT FROM round(p_total_discount,2) THEN
        RAISE EXCEPTION 'La referencia del descuento ya se utilizó con otros datos.'
          USING ERRCODE='23505';
      END IF;

      RETURN jsonb_build_object(
        'ok',true,'repetido',true,'decision','CON_DESCUENTO',
        'descuento_total',round(v_salary.descuentos_aprobados,2),
        'salario_neto',v_salary.salario_neto,
        'compensacion',coalesce((SELECT r.compensacion FROM public.bc_payroll_economic_resolution r WHERE r.salario_id=p_salary_id),0),
        'estado',v_salary.estado
      );
    END IF;
  END IF;

  IF v_salary.decision_descuento IS DISTINCT FROM 'PENDIENTE' THEN
    IF v_salary.decision_descuento='SIN_DESCUENTO'
       AND round(v_salary.descuentos_aprobados,2)=round(p_total_discount,2)
       AND v_salary.estado IN ('LISTO_PARA_PAGO','PROCESANDO','PAGADO') THEN
      RETURN jsonb_build_object(
        'ok',true,'repetido',true,'decision','SIN_DESCUENTO',
        'descuento_total',round(v_salary.descuentos_aprobados,2),
        'salario_neto',v_salary.salario_neto,
        'estado',v_salary.estado
      );
    END IF;
    RAISE EXCEPTION 'La decisión salarial ya está registrada. Actualiza la nómina antes de continuar.'
      USING ERRCODE='23514';
  END IF;

  IF v_salary.estado NOT IN ('REVISION_MANUAL','LISTO_PARA_PAGO')
     OR v_salary.pagado_en IS NOT NULL
     OR v_salary.cuevacoin_transaccion_id IS NOT NULL THEN
    RAISE EXCEPTION 'Este salario todavía no puede prepararse para el pago.'
      USING ERRCODE='23514';
  END IF;

  SELECT *
  INTO v_resolution
  FROM public.bc_payroll_economic_resolution
  WHERE salario_id=p_salary_id
  FOR UPDATE;

  SELECT EXISTS(
    SELECT 1 FROM public.bc_payroll_economic_policy
    WHERE almacen_id=v_store_id
  )
  INTO v_policy_exists;

  -- A previous client may already have applied the old automatic proposal but
  -- left the payment untouched. Revert only that unpaid, unmodified proposal.
  -- Preserve its complete decision and allocations in the audit event.
  IF v_salary.estado='LISTO_PARA_PAGO'
     AND v_resolution.estado='RESUELTO'
     AND v_policy_exists THEN

    IF coalesce(v_resolution.descuento_previo_faltante,0)<>0
       OR EXISTS(SELECT 1 FROM public.bc_nomina_descuentos_adicionales d WHERE d.salary_id=p_salary_id)
       OR round(v_salary.descuentos_aprobados,2) IS DISTINCT FROM round(coalesce(v_resolution.descuento_automatico,0),2) THEN
      RAISE EXCEPTION 'Este salario contiene ajustes anteriores que no se pueden reclasificar automáticamente. Requiere revisión.'
        USING ERRCODE='23514';
    END IF;

    IF EXISTS(
      SELECT 1
      FROM public.bc_payroll_economic_allocation own
      JOIN public.bc_payroll_economic_allocation later
        ON later.sobrante_id=own.sobrante_id
       AND later.salario_id IS DISTINCT FROM p_salary_id
      JOIN public.bc_nomina_salarios later_salary
        ON later_salary.id=later.salario_id
      WHERE own.salario_id=p_salary_id
        AND later_salary.fecha_inicio>v_salary.fecha_inicio
    ) THEN
      RAISE EXCEPTION 'Una jornada posterior ya utilizó parte del sobrante asignado a este salario. No se puede reabrir automáticamente.'
        USING ERRCODE='23514';
    END IF;

    v_previous_resolution:=to_jsonb(v_resolution);
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'sobrante_id',a.sobrante_id,'importe',a.importe
    ) ORDER BY s.fecha,s.id),'[]'::jsonb)
    INTO v_previous_allocations
    FROM public.bc_payroll_economic_allocation a
    JOIN public.bc_payroll_economic_surplus s ON s.id=a.sobrante_id
    WHERE a.salario_id=p_salary_id;

    v_old_automatic_discount:=round(coalesce(v_resolution.descuento_automatico,0),2);
    DELETE FROM public.bc_payroll_economic_allocation
    WHERE salario_id=p_salary_id;

    UPDATE public.bc_nomina_salarios
    SET descuentos_aprobados=round(descuentos_aprobados-v_old_automatic_discount,2),
        salario_neto=round(salario_neto+v_old_automatic_discount,2),
        estado='REVISION_MANUAL',
        decision_descuento='PENDIENTE',
        decision_descuento_en=NULL,
        decision_descuento_por=NULL,
        actualizado_en=now()
    WHERE id=p_salary_id
    RETURNING * INTO v_salary;

    UPDATE public.bc_payroll_economic_resolution
    SET descuento_previo_faltante=0,
        compensacion=0,
        descuento_automatico=0,
        estado='REVISION',
        razon='RECALCULO_DESCUENTO_MANUAL_DIRECTO',
        actualizado_en=now()
    WHERE salario_id=p_salary_id;

    SELECT nullif(x.value->>'id','')::uuid
    INTO v_event_session_id
    FROM jsonb_array_elements(coalesce(v_salary.snapshot->'sesiones','[]'::jsonb)) AS x(value)
    WHERE x.value->>'estado'='COMPLETADA'
    ORDER BY x.value->>'fecha',x.value->>'id'
    LIMIT 1;

    INSERT INTO public.turno_eventos(
      turno_id,turno_sesion_id,actor_user_id,tipo,payload
    ) VALUES (
      v_salary.turno_id,v_event_session_id,auth.uid(),
      'NOMINA_PROPUESTA_AUTOMATICA_REVERTIDA_SIN_PAGO',
      jsonb_build_object(
        'salary_id',p_salary_id,
        'resolution_anterior',v_previous_resolution,
        'asignaciones_liberadas',coalesce(v_previous_allocations,'[]'::jsonb),
        'descuento_automatico_revertido',v_old_automatic_discount,
        'motivo','El Dueño eligió el descuento total directamente desde Nómina → Salarios.'
      )
    );
  END IF;

  IF v_salary.estado='REVISION_MANUAL' AND NOT v_policy_exists THEN
    RAISE EXCEPTION 'La jornada sigue en revisión y no tiene un control económico activo que permita cuadrarla desde Nómina.'
      USING ERRCODE='23514';
  END IF;

  v_existing_total:=round(coalesce(v_salary.descuentos_aprobados,0),2);
  v_gross:=round(coalesce(v_salary.salario_neto,0)+v_existing_total,2);

  IF v_gross<=0 OR p_total_discount<v_existing_total OR p_total_discount>=v_gross THEN
    RAISE EXCEPTION 'El descuento total debe ser igual o mayor que el ya registrado y dejar un salario positivo.'
      USING ERRCODE='22023';
  END IF;

  v_new_discount:=round(p_total_discount-v_existing_total,2);
  IF v_new_discount>0 AND p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'No se pudo generar la referencia segura del descuento. Actualiza el navegador y vuelve a intentarlo.'
      USING ERRCODE='22023';
  END IF;

  IF v_policy_exists THEN
    v_preview:=public.bc7_payroll_economic_preview(p_salary_id,0);
    IF v_preview->>'estado' IS DISTINCT FROM 'RESUELTO' THEN
      RAISE EXCEPTION 'No se puede pagar todavía: %.',
        coalesce(v_preview->>'razon','EVIDENCIA_INCOMPLETA')
        USING ERRCODE='23514';
    END IF;

    v_difference:=round((v_preview->>'diferencia')::numeric,2);
    v_successor_difference:=round((v_preview->>'diferencia_sucesora')::numeric,2);
    v_available:=round(coalesce((v_preview->>'sobrante_disponible')::numeric,0),2);
    v_latest_date:=(v_preview->>'cobertura_hasta')::date;

    IF v_difference IS NULL OR v_available<0 OR v_latest_date IS NULL THEN
      RAISE EXCEPTION 'Falta evidencia suficiente para cuadrar el balance económico.'
        USING ERRCODE='23514';
    END IF;

    -- The user-selected deduction is the actual total to subtract now.
    -- Use previous surplus only for the part of the shortage the deduction
    -- does not cover. This avoids spending old surplus and then deducting it
    -- again through an unnecessarily large automatic discount.
    v_required_discount:=greatest(round(v_difference-v_available,2),0);
    IF v_new_discount<v_required_discount THEN
      RAISE EXCEPTION 'Para dejar el balance en cero o sobrante, el descuento mínimo de esta jornada es % CUP. No se aplicó ningún cambio.',
        to_char(round(v_existing_total+v_required_discount,2),'FM9999999990.00')
        USING ERRCODE='23514';
    END IF;

    v_compensation:=least(greatest(round(v_difference-v_new_discount,2),0),v_available);
    v_remaining:=greatest(round(v_difference-v_new_discount-v_compensation,2),0);
    IF v_remaining>0 THEN
      RAISE EXCEPTION 'El descuento elegido dejaría un faltante de % CUP. Aumenta el descuento antes de pagar.',
        to_char(v_remaining,'FM9999999990.00')
        USING ERRCODE='23514';
    END IF;

    v_motivo:='Descuento manual total autorizado por el Dueño desde Nómina: '
      ||to_char(round(p_total_discount,2),'FM9999999990.00')||' CUP.';

    -- Rebuild the economic resolution with no automatic salary deduction.
    -- The manual amount is booked through the existing audited discount RPC below.
    INSERT INTO public.bc_payroll_economic_resolution(
      salario_id,turno_id,sucesor_turno_id,diferencia,saldo_sucesor,
      descuento_previo_faltante,compensacion,descuento_automatico,
      estado,razon,revisado_por,motivo_revision
    ) VALUES (
      p_salary_id,v_salary.turno_id,v_salary.sucesor_turno_id,
      v_difference,v_successor_difference,0,v_compensation,0,
      'RESUELTO','DESCUENTO_MANUAL_DIRECTO',auth.uid(),v_motivo
    )
    ON CONFLICT(salario_id) DO UPDATE SET
      turno_id=excluded.turno_id,
      sucesor_turno_id=excluded.sucesor_turno_id,
      diferencia=excluded.diferencia,
      saldo_sucesor=excluded.saldo_sucesor,
      descuento_previo_faltante=0,
      compensacion=excluded.compensacion,
      descuento_automatico=0,
      estado='RESUELTO',
      razon='DESCUENTO_MANUAL_DIRECTO',
      revisado_por=auth.uid(),
      motivo_revision=excluded.motivo_revision,
      actualizado_en=now();

    v_allocation_left:=v_compensation;
    FOR v_item IN
      SELECT s.id,
        round(s.importe-s.reservado_apertura-coalesce(x.usado,0),2) AS disponible
      FROM public.bc_payroll_economic_surplus s
      LEFT JOIN LATERAL (
        SELECT sum(a.importe) AS usado
        FROM public.bc_payroll_economic_allocation a
        WHERE a.sobrante_id=s.id
      ) x ON true
      WHERE s.almacen_id=v_salary.almacen_id
        AND s.fecha<=v_latest_date
      ORDER BY s.fecha,s.turno_id NULLS FIRST,s.id
      FOR UPDATE OF s
    LOOP
      EXIT WHEN v_allocation_left<=0;
      v_take:=least(v_allocation_left,greatest(v_item.disponible,0));
      IF v_take>0 THEN
        INSERT INTO public.bc_payroll_economic_allocation(salario_id,sobrante_id,importe)
        VALUES(p_salary_id,v_item.id,v_take);
        v_allocation_left:=round(v_allocation_left-v_take,2);
      END IF;
    END LOOP;

    IF v_allocation_left<>0 THEN
      RAISE EXCEPTION 'El sobrante disponible cambió durante la operación. Actualiza y vuelve a intentar.'
        USING ERRCODE='40001';
    END IF;

    UPDATE public.bc_nomina_salarios
    SET estado='LISTO_PARA_PAGO',
        decision_descuento='PENDIENTE',
        decision_descuento_en=NULL,
        decision_descuento_por=NULL,
        snapshot=snapshot||jsonb_build_object(
          'compensacion_faltantes',jsonb_build_object(
            'estado','RESUELTO',
            'compensacion',v_compensation,
            'descuento_automatico',0,
            'descuento_manual_directo',round(p_total_discount,2),
            'sobrante_disponible',v_available,
            'cobertura_hasta',v_latest_date,
            'sucesor_turno_id',v_salary.sucesor_turno_id,
            'motivo_revision',v_motivo
          )
        ),
        actualizado_en=now()
    WHERE id=p_salary_id
    RETURNING * INTO v_salary;
  ELSE
    -- Warehouses without the economic policy keep the regular manual payroll
    -- controls; only already-ready salaries may be credited.
    IF v_salary.estado<>'LISTO_PARA_PAGO' THEN
      RAISE EXCEPTION 'La jornada todavía no está lista para pagar.'
        USING ERRCODE='23514';
    END IF;
    v_compensation:=0;
    v_difference:=NULL;
    v_available:=0;
    v_motivo:='Descuento manual autorizado por el Dueño desde Nómina.';
  END IF;

  -- Reuse the existing audited/idempotent discount operation. It subtracts only
  -- the new amount from the salary and economic turn, then creates any new surplus.
  v_discount_result:=public.bc7_payroll_confirm_discount_decision(
    p_salary_id,
    CASE WHEN v_new_discount>0 THEN v_new_discount ELSE NULL END,
    CASE WHEN v_new_discount>0 THEN p_idempotency_key ELSE NULL END
  );

  SELECT *
  INTO v_salary
  FROM public.bc_nomina_salarios
  WHERE id=p_salary_id;

  SELECT nullif(x.value->>'id','')::uuid
  INTO v_event_session_id
  FROM jsonb_array_elements(coalesce(v_salary.snapshot->'sesiones','[]'::jsonb)) AS x(value)
  WHERE x.value->>'estado'='COMPLETADA'
  ORDER BY x.value->>'fecha',x.value->>'id'
  LIMIT 1;

  INSERT INTO public.turno_eventos(
    turno_id,turno_sesion_id,actor_user_id,tipo,payload
  ) VALUES (
    v_salary.turno_id,v_event_session_id,auth.uid(),
    'NOMINA_DESCUENTO_TOTAL_MANUAL_DIRECTO',
    jsonb_build_object(
      'salary_id',p_salary_id,
      'descuento_total',round(p_total_discount,2),
      'descuento_nuevo',v_new_discount,
      'compensacion_sobrantes',v_compensation,
      'descuento_automatico',0,
      'sobrante_disponible_antes',v_available,
      'diferencia_turno_antes',v_difference,
      'diferencia_pendiente',CASE WHEN v_policy_exists THEN v_remaining ELSE NULL END,
      'salario_neto',v_salary.salario_neto,
      'decision',v_salary.decision_descuento
    )
  );

  RETURN jsonb_build_object(
    'ok',true,
    'decision',v_salary.decision_descuento,
    'descuento_total',round(v_salary.descuentos_aprobados,2),
    'descuento_nuevo',v_new_discount,
    'compensacion',v_compensation,
    'sobrante_disponible_antes',v_available,
    'salario_neto',v_salary.salario_neto,
    'estado',v_salary.estado,
    'discount_result',v_discount_result
  );
END
$function$;

REVOKE ALL ON FUNCTION public.bc7_payroll_prepare_manual_credit(uuid,numeric,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_payroll_prepare_manual_credit(uuid,numeric,uuid) TO authenticated;

COMMIT;
