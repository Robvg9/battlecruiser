-- Keep the monthly economic snapshot synchronized with an audited FINAL inventory correction
-- after the frozen salary snapshot has been recalculated.
CREATE OR REPLACE FUNCTION public.bc7_payroll_sync_economic_turn_after_final_inventory_correction(
  p_turno_id uuid,
  p_turno_sesion_id uuid,
  p_producto_id uuid,
  p_actor_id uuid,
  p_correction_id uuid
)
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

  v_new_reserved := least(
    v_target_surplus,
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

REVOKE ALL ON FUNCTION public.bc7_payroll_sync_economic_turn_after_final_inventory_correction(uuid, uuid, uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated;

-- Replace the payroll trigger so the sequence is: salary snapshot, then monthly
-- economic snapshot and successor-resolution balance.
-- Deactivating an old overlay is skipped because the paired correction flow
-- immediately inserts its replacement active overlay.
CREATE OR REPLACE FUNCTION public.bc7_payroll_refresh_after_final_inventory_correction()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_session_id uuid;
  v_product_id uuid;
  v_actor_id uuid;
  v_type text;
  v_store_id uuid;
  v_turn_id uuid;
  v_correction_id uuid;
BEGIN
  IF TG_OP = 'UPDATE'
     AND OLD.tipo = 'FINAL'
     AND OLD.vigente IS TRUE
     AND NEW.vigente IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    v_session_id := OLD.turno_sesion_id;
    v_product_id := OLD.producto_id;
    v_actor_id := OLD.creado_por;
    v_type := OLD.tipo;
  ELSE
    v_session_id := NEW.turno_sesion_id;
    v_product_id := NEW.producto_id;
    v_actor_id := NEW.creado_por;
    v_type := NEW.tipo;
  END IF;

  IF v_type <> 'FINAL' THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;

  IF TG_OP <> 'DELETE' AND NEW.vigente IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() THEN
    RAISE EXCEPTION 'Solo Dueño/Admin puede rectificar inventario que afecta una nómina.'
      USING ERRCODE = '42501';
  END IF;

  SELECT s.turno_id, s.almacen_id
  INTO v_turn_id, v_store_id
  FROM public.turno_sesiones s
  WHERE s.id = v_session_id;

  IF v_turn_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('bc-payroll-econ:' || v_store_id::text, 0));

    PERFORM public.bc7_payroll_reconcile_salary_after_final_inventory_correction(
      v_session_id, v_product_id, v_actor_id
    );

    SELECT c.id
    INTO v_correction_id
    FROM public.turno_jornada_inventario_correcciones c
    WHERE c.turno_sesion_id = v_session_id
      AND c.tipo = 'FINAL'
      AND c.producto_id = v_product_id
      AND c.vigente
    ORDER BY c.creado_en DESC, c.id DESC
    LIMIT 1;

    PERFORM public.bc7_payroll_sync_economic_turn_after_final_inventory_correction(
      v_turn_id, v_session_id, v_product_id, v_actor_id, v_correction_id
    );
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.bc7_payroll_refresh_after_final_inventory_correction()
  FROM PUBLIC, anon, authenticated;
