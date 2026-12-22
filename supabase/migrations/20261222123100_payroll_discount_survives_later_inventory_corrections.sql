-- Canonical payroll economics reconciliation after subsequent final-inventory corrections.
BEGIN;

CREATE OR REPLACE FUNCTION public.bc7_payroll_sync_economic_turn_after_final_inventory_correction(p_turno_id uuid, p_turno_sesion_id uuid, p_producto_id uuid, p_actor_id uuid, p_correction_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_store_id uuid;
  v_salary_count integer := 0;
  v_salary public.bc_nomina_salarios%ROWTYPE;
  v_economic public.bc_payroll_economic_turn%ROWTYPE;
  v_policy public.bc_payroll_economic_policy%ROWTYPE;
  v_expected integer := 0;
  v_snapshot_sessions integer := 0;
  v_snapshot_valid boolean := false;
  v_new_difference numeric;
  v_raw_difference numeric;
  v_manual_discount numeric := 0;
  v_raw_target_surplus numeric := 0;
  v_evidence jsonb := '[]'::jsonb;
  v_surplus_id uuid;
  v_old_surplus numeric := 0;
  v_old_reserved numeric := 0;
  v_allocated numeric := 0;
  v_other_reserved numeric := 0;
  v_target_surplus numeric := 0;
  v_new_reserved numeric := 0;
  v_resolutions_updated integer := 0;
BEGIN
  IF p_turno_id IS NULL THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'TURN_NOT_PROVIDED');
  END IF;

  SELECT n.almacen_id
  INTO v_store_id
  FROM public.bc_nomina_salarios n
  WHERE n.turno_id = p_turno_id
  ORDER BY n.creado_en DESC, n.id
  LIMIT 1;

  IF v_store_id IS NULL THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'SALARY_NOT_FOUND');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('bc-payroll-econ:' || v_store_id::text, 0));

  SELECT count(*)::integer
  INTO v_salary_count
  FROM public.bc_nomina_salarios n
  WHERE n.turno_id = p_turno_id;

  IF v_salary_count <> 1 THEN
    RAISE EXCEPTION 'No se puede sincronizar el balance económico: el turno debe tener exactamente una nómina congelada.'
      USING ERRCODE = '23514';
  END IF;

  SELECT *
  INTO v_salary
  FROM public.bc_nomina_salarios n
  WHERE n.turno_id = p_turno_id
  FOR UPDATE;

  SELECT *
  INTO v_economic
  FROM public.bc_payroll_economic_turn e
  WHERE e.turno_id = p_turno_id
  FOR UPDATE;

  -- Before economic capture there is no frozen monthly row to refresh.
  -- A later capture will consume the already-corrected salary snapshot.
  IF NOT FOUND THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'ECONOMIC_TURN_NOT_CAPTURED');
  END IF;

  -- Invalid historical rows are deliberately not certified by an inventory
  -- correction. Their evidence gap must be resolved separately.
  IF NOT v_economic.valido THEN
    RETURN jsonb_build_object('updated', false, 'reason', 'ECONOMIC_TURN_ALREADY_INVALID');
  END IF;

  SELECT count(*)::integer
  INTO v_expected
  FROM public.turno_sesiones s
  WHERE s.turno_id = p_turno_id
    AND s.bloque = 'JORNADA'
    AND s.estado = 'COMPLETADA';

  SELECT
    count(DISTINCT s.value->>'id')::integer,
    coalesce(bool_and(
      jsonb_typeof(s.value->'liquidacion'->'diferencia') IS NOT DISTINCT FROM 'number'
      AND s.value->'liquidacion'->>'calculable' IS NOT DISTINCT FROM 'true'
    ), false),
    round(sum(
      CASE
        WHEN jsonb_typeof(s.value->'liquidacion'->'diferencia') = 'number'
        THEN (s.value->'liquidacion'->>'diferencia')::numeric
      END
    ), 2),
    coalesce(jsonb_agg(
      jsonb_build_object(
        'salary_id', v_salary.id,
        'sesion_id', s.value->>'id',
        'diferencia', s.value->'liquidacion'->'diferencia',
        'rectificacion_inventario', CASE
          WHEN s.value->>'id' = p_turno_sesion_id::text THEN
            jsonb_build_object(
              'producto_id', p_producto_id,
              'correction_id', p_correction_id,
              'recalculado_en', now()
            )
          ELSE NULL
        END
      )
      ORDER BY s.value->>'fecha', s.value->>'id'
    ), '[]'::jsonb)
  INTO v_snapshot_sessions, v_snapshot_valid, v_new_difference, v_evidence
  FROM jsonb_array_elements(coalesce(v_salary.snapshot->'sesiones', '[]'::jsonb)) AS s(value)
  WHERE s.value->>'estado' = 'COMPLETADA';

  IF v_expected < 1
     OR v_snapshot_sessions <> v_expected
     OR NOT v_snapshot_valid
     OR v_new_difference IS NULL
     OR jsonb_array_length(v_evidence) <> v_expected THEN
    RAISE EXCEPTION 'No se puede sincronizar el balance económico: la nómina recalculada no contiene evidencia completa y calculable para todas las jornadas.'
      USING ERRCODE = '23514';
  END IF;

  IF p_turno_sesion_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
       FROM jsonb_array_elements(v_evidence) e(value)
       WHERE e.value->>'sesion_id' = p_turno_sesion_id::text
     ) THEN
    RAISE EXCEPTION 'No se puede sincronizar el balance económico: la jornada rectificada no aparece en el snapshot salarial.'
      USING ERRCODE = '23514';
  END IF;

  v_raw_difference := round(v_new_difference,2);
  SELECT coalesce(sum(d.monto),0)
  INTO v_manual_discount
  FROM public.bc_nomina_descuentos_adicionales d
  WHERE d.salary_id=v_salary.id;

  v_new_difference := round(v_raw_difference-v_manual_discount,2);
  v_raw_target_surplus := greatest(round(-v_raw_difference,2),0);

  IF v_manual_discount>0 THEN
    SELECT coalesce(jsonb_agg(x.value||jsonb_build_object('descuento_salarial_adicional',x.discount_amount) ORDER BY x.ordinality),'[]'::jsonb)
    INTO v_evidence
    FROM (
      SELECT e.value,
        CASE WHEN e.ordinality=1 THEN v_manual_discount ELSE 0 END AS discount_amount,
        e.ordinality
      FROM jsonb_array_elements(v_evidence) WITH ORDINALITY e(value,ordinality)
    ) x;
  END IF;

  SELECT *
  INTO v_policy
  FROM public.bc_payroll_economic_policy c
  WHERE c.almacen_id = v_store_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No se puede sincronizar el balance económico: falta la política de apertura del almacén.'
      USING ERRCODE = '23514';
  END IF;

  v_new_difference := round(v_new_difference, 2);
  v_target_surplus := greatest(round(-v_new_difference, 2), 0);

  SELECT s.id, s.importe, s.reservado_apertura
  INTO v_surplus_id, v_old_surplus, v_old_reserved
  FROM public.bc_payroll_economic_surplus s
  WHERE s.turno_id = p_turno_id
  FOR UPDATE;

  IF v_surplus_id IS NOT NULL THEN
    SELECT coalesce(sum(a.importe), 0)
    INTO v_allocated
    FROM public.bc_payroll_economic_allocation a
    WHERE a.sobrante_id = v_surplus_id;
  END IF;

  IF v_target_surplus < v_allocated THEN
    RAISE EXCEPTION 'La rectificación cambiaría un sobrante que ya fue utilizado por una compensación. Se canceló la rectificación para proteger las asignaciones existentes.'
      USING ERRCODE = '23514';
  END IF;

  SELECT coalesce(sum(s.reservado_apertura), 0)
  INTO v_other_reserved
  FROM public.bc_payroll_economic_surplus s
  WHERE s.almacen_id = v_store_id
    AND s.id IS DISTINCT FROM v_surplus_id;

  -- Manual payroll deductions create new surplus, not opening funds.
  v_new_reserved := least(
    v_raw_target_surplus,
    greatest(v_policy.saldo_inicial - v_other_reserved, 0)
  );
  v_new_reserved := least(v_new_reserved, greatest(v_target_surplus - v_allocated, 0));

  IF v_target_surplus = 0 THEN
    IF v_surplus_id IS NOT NULL THEN
      IF v_allocated > 0 THEN
        RAISE EXCEPTION 'No se puede retirar el sobrante: ya tiene asignaciones económicas.'
          USING ERRCODE = '23514';
      END IF;
      DELETE FROM public.bc_payroll_economic_surplus
      WHERE id = v_surplus_id;
    END IF;
  ELSE
    INSERT INTO public.bc_payroll_economic_surplus(
      almacen_id, turno_id, fecha, importe, reservado_apertura
    )
    VALUES (
      v_store_id, p_turno_id, v_economic.fecha_fin,
      v_target_surplus, v_new_reserved
    )
    ON CONFLICT (turno_id) DO UPDATE
    SET almacen_id = EXCLUDED.almacen_id,
        fecha = EXCLUDED.fecha,
        importe = EXCLUDED.importe,
        reservado_apertura = EXCLUDED.reservado_apertura;
  END IF;

  UPDATE public.bc_payroll_economic_turn
  SET diferencia = v_new_difference,
      valido = true,
      evidencia = v_evidence
  WHERE turno_id = p_turno_id;

  -- A successor correction changes the cached successor balance on any prior
  -- resolution, but never rewrites its compensation, discount, allocation or payment.
  UPDATE public.bc_payroll_economic_resolution
  SET saldo_sucesor = v_new_difference,
      actualizado_en = now()
  WHERE sucesor_turno_id = p_turno_id;

  GET DIAGNOSTICS v_resolutions_updated = ROW_COUNT;

  INSERT INTO public.turno_eventos(
    turno_id, turno_sesion_id, actor_user_id, tipo, payload
  ) VALUES (
    p_turno_id,
    p_turno_sesion_id,
    p_actor_id,
    'BALANCE_ECONOMICO_MENSUAL_RECONCILIADO_RECTIFICACION_INVENTARIO',
    jsonb_build_object(
      'fuente', 'bc7_payroll_sync_economic_turn_after_final_inventory_correction',
      'producto_id', p_producto_id,
      'correction_id', p_correction_id,
      'diferencia_economica_anterior', v_economic.diferencia,
      'diferencia_economica_nueva', v_new_difference,
      'diferencia_sin_descuento', v_raw_difference,
      'descuento_salarial_adicional', v_manual_discount,
      'sobrante_anterior', v_old_surplus,
      'sobrante_nuevo', v_target_surplus,
      'reserva_apertura_nueva', v_new_reserved,
      'resoluciones_sucesoras_actualizadas', v_resolutions_updated,
      'compensaciones_y_asignaciones_reescritas', false,
      'salarios_pagados_modificados', false
    )
  );

  RETURN jsonb_build_object(
    'updated', true,
    'turno_id', p_turno_id,
    'diferencia_anterior', v_economic.diferencia,
    'diferencia_nueva', v_new_difference,
    'sobrante_anterior', v_old_surplus,
    'sobrante_nuevo', v_target_surplus,
    'reserva_apertura_nueva', v_new_reserved,
    'resoluciones_sucesoras_actualizadas', v_resolutions_updated
  );
END;
$function$;

COMMIT;
