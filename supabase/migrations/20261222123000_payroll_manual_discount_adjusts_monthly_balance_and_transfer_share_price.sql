-- Canonical function definitions for WhatsApp transfer prices and payroll discount integration.
BEGIN;

CREATE OR REPLACE FUNCTION public.bc7_payroll_confirm_discount_decision(p_salary_id uuid, p_amount numeric DEFAULT NULL::numeric, p_idempotency_key uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_store_id uuid;
  v_salary public.bc_nomina_salarios%ROWTYPE;
  v_existing public.bc_nomina_descuentos_adicionales%ROWTYPE;
  v_discount_id uuid;
  v_event_session_id uuid;
  v_economic_turn public.bc_payroll_economic_turn%ROWTYPE;
  v_snapshot_sessions integer;
  v_expected_sessions integer;
  v_snapshot_valid boolean;
  v_raw_difference numeric;
  v_manual_discount_total numeric;
  v_economic_evidence jsonb;
  v_new_economic_difference numeric;
  v_target_surplus numeric;
  v_surplus_id uuid;
  v_reserved_opening numeric;
  v_allocated numeric;
  v_resolution_count integer;
  v_old_net numeric(14,2);
  v_new_net numeric(14,2);
  v_new_discount_total numeric(14,2);
  v_actor uuid := auth.uid();
BEGIN
  PERFORM public.bc7_payroll_assert_admin();

  IF p_salary_id IS NULL THEN
    RAISE EXCEPTION 'Selecciona el salario que vas a preparar.'
      USING ERRCODE='22023';
  END IF;

  SELECT n.almacen_id
  INTO v_store_id
  FROM public.bc_nomina_salarios n
  WHERE n.id=p_salary_id;

  IF v_store_id IS NULL THEN
    RAISE EXCEPTION 'Salario no encontrado.'
      USING ERRCODE='23503';
  END IF;

  -- Serialize this decision with the existing CuevaCoin payment preparation.
  PERFORM pg_advisory_xact_lock(hashtextextended('bc-payroll-econ:'||v_store_id::text,0));

  SELECT *
  INTO v_salary
  FROM public.bc_nomina_salarios n
  WHERE n.id=p_salary_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Salario no encontrado.'
      USING ERRCODE='23503';
  END IF;


  SELECT nullif(x.value->>'id','')::uuid
  INTO v_event_session_id
  FROM jsonb_array_elements(coalesce(v_salary.snapshot->'sesiones','[]'::jsonb)) AS x(value)
  WHERE x.value->>'estado'='COMPLETADA'
  ORDER BY x.value->>'fecha',x.value->>'id'
  LIMIT 1;

  IF v_salary.estado <> 'LISTO_PARA_PAGO' THEN

    RAISE EXCEPTION 'Solo puedes decidir el descuento antes de iniciar el pago en CuevaCoin.'
      USING ERRCODE='23514';
  END IF;

  -- Safe replay after a lost response: the exact same key, salary and amount
  -- returns the already committed discount rather than applying it twice.
  IF p_amount IS NOT NULL AND p_idempotency_key IS NOT NULL THEN
    SELECT *
    INTO v_existing
    FROM public.bc_nomina_descuentos_adicionales d
    WHERE d.idempotency_key=p_idempotency_key
    FOR UPDATE;

    IF FOUND THEN
      IF v_existing.salary_id IS DISTINCT FROM p_salary_id
         OR v_existing.monto IS DISTINCT FROM round(p_amount,2) THEN
        RAISE EXCEPTION 'La referencia ya se utilizó con otros datos.'
          USING ERRCODE='23505';
      END IF;

      RETURN jsonb_build_object(
        'ok',true,'repetido',true,'decision','CON_DESCUENTO',
        'descuento',v_existing.monto,
        'salario_neto',v_salary.salario_neto,
        'id',v_existing.id
      );
    END IF;
  END IF;

  IF v_salary.decision_descuento <> 'PENDIENTE' THEN
    IF p_amount IS NULL AND v_salary.decision_descuento='SIN_DESCUENTO' THEN
      RETURN jsonb_build_object(
        'ok',true,'repetido',true,'decision','SIN_DESCUENTO',
        'salario_neto',v_salary.salario_neto
      );
    END IF;
    RAISE EXCEPTION 'La decisión sobre este salario ya fue registrada.'
      USING ERRCODE='23514';
  END IF;

  IF p_amount IS NULL THEN
    IF p_idempotency_key IS NOT NULL THEN
      RAISE EXCEPTION 'No se necesita una referencia para continuar sin descuento.'
        USING ERRCODE='22023';
    END IF;

    UPDATE public.bc_nomina_salarios
    SET decision_descuento='SIN_DESCUENTO',
        decision_descuento_en=now(),
        decision_descuento_por=v_actor,
        snapshot=snapshot || jsonb_build_object(
          'decision_descuento','SIN_DESCUENTO',
          'decision_descuento_en',now()
        ),
        actualizado_en=now()
    WHERE id=p_salary_id;

    INSERT INTO public.turno_eventos(
      turno_id, turno_sesion_id, actor_user_id, tipo, payload
    ) VALUES (
      v_salary.turno_id,
      v_event_session_id,
      v_actor,
      'NOMINA_DESCUENTO_CONFIRMADO_SIN_APLICAR',
      jsonb_build_object(
        'salary_id',p_salary_id,
        'salario_neto',v_salary.salario_neto,
        'decision','SIN_DESCUENTO'
      )
    );

    RETURN jsonb_build_object(
      'ok',true,'decision','SIN_DESCUENTO',
      'descuento',0,'salario_neto',v_salary.salario_neto
    );
  END IF;

  IF p_amount <= 0
     OR p_amount <> round(p_amount,2)
     OR p_amount >= v_salary.salario_neto
     OR v_salary.salario_neto IS NULL
     OR v_salary.salario_neto <= 0
     OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'Introduce un descuento positivo, con hasta dos decimales, inferior al salario neto.'
      USING ERRCODE='22023';
  END IF;

  v_old_net:=v_salary.salario_neto;
  v_new_net:=round(v_old_net-p_amount,2);
  v_new_discount_total:=round(v_salary.descuentos_aprobados+p_amount,2);

  INSERT INTO public.bc_nomina_descuentos_adicionales(
    salary_id,monto,idempotency_key,creado_por
  ) VALUES (
    p_salary_id,round(p_amount,2),p_idempotency_key,v_actor
  )
  RETURNING id INTO v_discount_id;

  UPDATE public.bc_nomina_salarios
  SET descuentos_aprobados=v_new_discount_total,
      salario_neto=v_new_net,
      decision_descuento='CON_DESCUENTO',
      decision_descuento_en=now(),
      decision_descuento_por=v_actor,
      snapshot=snapshot || jsonb_build_object(
        'descuentos_aprobados',v_new_discount_total,
        'salario_neto',v_new_net,
        'descuento_adicional',jsonb_build_object(
          'id',v_discount_id,
          'monto',round(p_amount,2),
          'creado_en',now()
        ),
        'decision_descuento','CON_DESCUENTO',
        'decision_descuento_en',now()
      ),
      actualizado_en=now()
  WHERE id=p_salary_id;

  SELECT *
  INTO v_economic_turn
  FROM public.bc_payroll_economic_turn
  WHERE turno_id=v_salary.turno_id
  FOR UPDATE;

  IF v_economic_turn.turno_id IS NOT NULL AND v_economic_turn.valido THEN
    SELECT
      count(DISTINCT x.value->>'id')::integer,
      coalesce(bool_and(
        jsonb_typeof(x.value->'liquidacion'->'diferencia') IS NOT DISTINCT FROM 'number'
        AND x.value->'liquidacion'->>'calculable' IS NOT DISTINCT FROM 'true'
      ),false),
      round(sum((x.value->'liquidacion'->>'diferencia')::numeric),2)
    INTO v_snapshot_sessions,v_snapshot_valid,v_raw_difference
    FROM jsonb_array_elements(coalesce(v_salary.snapshot->'sesiones','[]'::jsonb)) AS x(value)
    WHERE x.value->>'estado'='COMPLETADA';

    SELECT count(*)::integer
    INTO v_expected_sessions
    FROM public.turno_sesiones s
    WHERE s.turno_id=v_salary.turno_id
      AND s.bloque='JORNADA'
      AND s.estado='COMPLETADA';

    IF v_expected_sessions < 1
       OR v_snapshot_sessions <> v_expected_sessions
       OR NOT v_snapshot_valid
       OR v_raw_difference IS NULL THEN
      RAISE EXCEPTION 'No se aplicó el descuento: el balance mensual existe, pero la evidencia de jornadas no está completa para recalcularlo.'
        USING ERRCODE='23514';
    END IF;

    SELECT coalesce(sum(d.monto),0)
    INTO v_manual_discount_total
    FROM public.bc_nomina_descuentos_adicionales d
    WHERE d.salary_id=v_salary.id;

    v_new_economic_difference:=round(v_raw_difference-v_manual_discount_total,2);

    SELECT coalesce(jsonb_agg(x.value ORDER BY x.fecha,x.id),'[]'::jsonb)
    INTO v_economic_evidence
    FROM (
      SELECT
        jsonb_build_object(
          'salary_id',v_salary.id,
          'sesion_id',s.value->>'id',
          'diferencia',s.value->'liquidacion'->'diferencia',
          'descuento_salarial_adicional',
            CASE WHEN row_number() OVER (ORDER BY s.value->>'fecha',s.value->>'id')=1
                 THEN v_manual_discount_total ELSE 0 END
        ) AS value,
        s.value->>'fecha' AS fecha,
        s.value->>'id' AS id
      FROM jsonb_array_elements(coalesce(v_salary.snapshot->'sesiones','[]'::jsonb)) AS s(value)
      WHERE s.value->>'estado'='COMPLETADA'
    ) x;

    UPDATE public.bc_payroll_economic_turn
    SET diferencia=v_new_economic_difference,
        evidencia=v_economic_evidence
    WHERE turno_id=v_salary.turno_id;

    v_target_surplus:=greatest(round(-v_new_economic_difference,2),0);
    SELECT s.id,s.reservado_apertura
    INTO v_surplus_id,v_reserved_opening
    FROM public.bc_payroll_economic_surplus s
    WHERE s.turno_id=v_salary.turno_id
    FOR UPDATE;

    IF v_target_surplus>0 THEN
      IF v_surplus_id IS NULL THEN
        INSERT INTO public.bc_payroll_economic_surplus(
          almacen_id,turno_id,fecha,importe,reservado_apertura
        ) VALUES (
          v_salary.almacen_id,v_salary.turno_id,v_economic_turn.fecha_fin,
          v_target_surplus,0
        );
      ELSE
        SELECT coalesce(sum(a.importe),0)
        INTO v_allocated
        FROM public.bc_payroll_economic_allocation a
        WHERE a.sobrante_id=v_surplus_id;

        IF v_target_surplus < coalesce(v_reserved_opening,0)+coalesce(v_allocated,0) THEN
          RAISE EXCEPTION 'El descuento cambiaría un sobrante ya reservado. No se aplicó para proteger compensaciones existentes.'
            USING ERRCODE='23514';
        END IF;

        UPDATE public.bc_payroll_economic_surplus
        SET importe=v_target_surplus
        WHERE id=v_surplus_id;
      END IF;
    END IF;

    -- Refresh only the successor-balance cache; never rewrite compensation or paid wages.
    UPDATE public.bc_payroll_economic_resolution
    SET saldo_sucesor=v_new_economic_difference,
        actualizado_en=now()
    WHERE sucesor_turno_id=v_salary.turno_id;
    GET DIAGNOSTICS v_resolution_count=ROW_COUNT;
  END IF;

  INSERT INTO public.turno_eventos(
    turno_id, turno_sesion_id, actor_user_id, tipo, payload
  ) VALUES (
    v_salary.turno_id,
    v_event_session_id,
    v_actor,
    'NOMINA_DESCUENTO_ADICIONAL_APLICADO',
    jsonb_build_object(
      'salary_id',p_salary_id,
      'descuento_id',v_discount_id,
      'monto',round(p_amount,2),
      'salario_neto_anterior',v_old_net,
      'salario_neto_nuevo',v_new_net,
      'decision','CON_DESCUENTO'
    )
  );

  RETURN jsonb_build_object(
    'ok',true,'decision','CON_DESCUENTO',
    'descuento',round(p_amount,2),
    'salario_neto_anterior',v_old_net,
    'salario_neto',v_new_net,
    'id',v_discount_id
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.bc7_payroll_economic_capture(p_turno_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE t public.turnos%ROWTYPE;c public.bc_payroll_economic_policy%ROWTYPE;
 v_start date;v_end date;v_rows integer;v_sessions integer;v_expected integer;v_difference numeric;v_reserved numeric;
 v_valid boolean;v_evidence jsonb;v_manual_discount numeric:=0;
BEGIN
 SELECT * INTO t FROM public.turnos WHERE id=p_turno_id AND dias_turno IS NOT NULL
    AND coalesce(estado_maestro,estado)='CERRADO';
 IF NOT FOUND THEN RETURN; END IF;
 SELECT * INTO c FROM public.bc_payroll_economic_policy WHERE almacen_id=t.almacen_id;
 IF NOT FOUND THEN RETURN; END IF;
 IF EXISTS(SELECT 1 FROM public.bc_payroll_economic_turn WHERE turno_id=t.id) THEN RETURN; END IF;
 SELECT min(fecha_inicio),max(fecha_fin),count(*) INTO v_start,v_end,v_rows
 FROM public.bc_nomina_salarios WHERE turno_id=t.id;
 IF v_rows=0 OR v_start IS NULL OR v_end IS NULL OR v_start<c.inicio THEN RETURN; END IF;
 SELECT count(*) INTO v_expected FROM public.turno_sesiones
 WHERE turno_id=t.id AND bloque='JORNADA' AND estado='COMPLETADA';
 SELECT count(DISTINCT s->>'id'),
  coalesce(bool_and(jsonb_typeof(s->'liquidacion'->'diferencia') IS NOT DISTINCT FROM 'number'
     AND s->'liquidacion'->>'calculable' IS NOT DISTINCT FROM 'true'),false),
  sum(CASE WHEN jsonb_typeof(s->'liquidacion'->'diferencia')='number'
    THEN (s->'liquidacion'->>'diferencia')::numeric END),
  coalesce(jsonb_agg(jsonb_build_object('salario_id',n.id,'sesion_id',s->>'id','diferencia',s->'liquidacion'->'diferencia')
    ORDER BY s->>'fecha',s->>'id'),'[]'::jsonb)
 INTO v_sessions,v_valid,v_difference,v_evidence
 FROM public.bc_nomina_salarios n
 CROSS JOIN LATERAL jsonb_array_elements(coalesce(n.snapshot->'sesiones','[]'::jsonb)) s
 WHERE n.turno_id=t.id;
 -- Do not assign a whole-turn shortage to multiple employees or double count a session.
 v_valid:=coalesce(v_valid,false) AND v_rows=1 AND v_sessions>0 AND v_sessions=v_expected
   AND jsonb_array_length(v_evidence)=v_sessions
   AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v_evidence) e WHERE NOT EXISTS(
     SELECT 1 FROM public.turno_sesiones z WHERE z.turno_id=t.id AND z.almacen_id=t.almacen_id
       AND z.bloque='JORNADA' AND z.estado='COMPLETADA' AND z.id::text=e->>'sesion_id'));
 IF v_valid THEN
   SELECT coalesce(sum(d.monto),0) INTO v_manual_discount
   FROM public.bc_nomina_descuentos_adicionales d
   JOIN public.bc_nomina_salarios n ON n.id=d.salary_id
   WHERE n.turno_id=t.id;
   IF v_manual_discount>0 THEN
     v_difference:=round(v_difference-v_manual_discount,2);
     SELECT coalesce(jsonb_agg(x.value||jsonb_build_object('descuento_salarial_adicional',x.discount_amount) ORDER BY x.ordinality),'[]'::jsonb)
     INTO v_evidence
     FROM (
       SELECT e.value,CASE WHEN e.ordinality=1 THEN v_manual_discount ELSE 0 END discount_amount,e.ordinality
       FROM jsonb_array_elements(v_evidence) WITH ORDINALITY e(value,ordinality)
     ) x;
   END IF;
 END IF;

 INSERT INTO public.bc_payroll_economic_turn(turno_id,almacen_id,fecha_inicio,fecha_fin,diferencia,valido,evidencia)
 VALUES(t.id,t.almacen_id,v_start,v_end,CASE WHEN v_valid THEN round(v_difference,2) END,v_valid,v_evidence);
 IF v_valid AND v_difference<0 THEN
   SELECT least(round(-v_difference,2),greatest(c.saldo_inicial-coalesce(sum(reservado_apertura),0),0)) INTO v_reserved
     FROM public.bc_payroll_economic_surplus WHERE almacen_id=t.almacen_id;
   INSERT INTO public.bc_payroll_economic_surplus(almacen_id,turno_id,fecha,importe,reservado_apertura)
   VALUES(t.almacen_id,t.id,v_end,round(-v_difference,2),v_reserved);
 END IF;
END $function$;

CREATE OR REPLACE FUNCTION public.bc7_payroll_economic_month(p_mes date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_month date;v_next date;v_rows jsonb;v_policies jsonb;v_summary jsonb;v_eligible jsonb;v_coverage jsonb;
BEGIN
 PERFORM public.bc7_payroll_assert_admin();
 IF p_mes IS NULL THEN RAISE EXCEPTION 'Mes requerido.' USING ERRCODE='23514'; END IF;
 v_month:=date_trunc('month',p_mes)::date;v_next:=(v_month+interval '1 month')::date;
 SELECT coalesce(jsonb_agg(jsonb_build_object(
   'salario_id',n.id,'turno_id',n.turno_id,'almacen_id',n.almacen_id,'almacen',a.nombre,
   'dependienta',u.nombre,'fecha_inicio',n.fecha_inicio,'fecha_fin',n.fecha_fin,'salario_bruto',n.salario_bruto,
   'descuentos',n.descuentos_aprobados,'salario_neto',n.salario_neto,
   'neto_certificado',CASE WHEN n.estado IN ('LISTO_PARA_PAGO','PROCESANDO','PAGADO') THEN n.salario_neto END,
   'estado',n.estado,'pagado_en',n.pagado_en,
   'transaccion_id',n.cuevacoin_transaccion_id,'diferencia',CASE
    WHEN EXISTS(SELECT 1 FROM public.bc_payroll_economic_turn et WHERE et.turno_id=n.turno_id AND et.valido)
      THEN (SELECT et.diferencia FROM public.bc_payroll_economic_turn et WHERE et.turno_id=n.turno_id AND et.valido)
    ELSE q.diferencia-coalesce((SELECT sum(d.monto) FROM public.bc_nomina_descuentos_adicionales d WHERE d.salary_id=n.id),0)
   END,
   'descuento_salarial_adicional',coalesce((SELECT sum(d.monto) FROM public.bc_nomina_descuentos_adicionales d WHERE d.salary_id=n.id),0),
   'ganancia_limpia',q.ganancia,
   'ventas',q.ventas,'efectivo',q.efectivo,'gastos',q.gastos,'reinversiones',q.reinversiones,'bajas_costo_estimado',q.bajas_costo,'bajas_venta',q.bajas_venta,
   'aplica_ganancia_limpia',true,'diferencia_congelada', (select sum((s->'liquidacion'->>'diferencia')::numeric) from jsonb_array_elements(n.snapshot->'sesiones') s), 'ganancia_limpia_estimada',q.estimada,
   'ganancia_limpia_estado',q.ganancia_estado,'compensacion',r.compensacion,'descuento_automatico',r.descuento_automatico,
   'descuento_previo_faltante',r.descuento_previo_faltante,'revision',r.razon,'sucesor_turno_id',n.sucesor_turno_id,
   'fuentes_compensacion',coalesce((SELECT jsonb_agg(jsonb_build_object('turno_id',s.turno_id,'fecha',s.fecha,'importe',l.importe) ORDER BY s.fecha,s.id)
      FROM public.bc_payroll_economic_allocation l JOIN public.bc_payroll_economic_surplus s ON s.id=l.sobrante_id WHERE l.salario_id=n.id),'[]'::jsonb)
 ) ORDER BY n.fecha_fin,n.turno_id,n.id),'[]'::jsonb) INTO v_rows
 FROM public.bc_nomina_salarios n JOIN public.almacenes a ON a.id=n.almacen_id JOIN public.usuarios u ON u.id=n.usuario_id
 LEFT JOIN public.bc_payroll_economic_resolution r ON r.salario_id=n.id
 LEFT JOIN LATERAL (
   SELECT case when bool_and(jsonb_typeof(s->'liquidacion'->'ventas_estimadas') is not distinct from 'number') then sum((s->'liquidacion'->>'ventas_estimadas')::numeric) end ventas,case when bool_and(jsonb_typeof(s->'liquidacion'->'dinero_recogido_total') is not distinct from 'number') then sum((s->'liquidacion'->>'dinero_recogido_total')::numeric) end efectivo,case when bool_and(jsonb_typeof(s->'liquidacion'->'gastos_aprobados') is not distinct from 'number') then sum((s->'liquidacion'->>'gastos_aprobados')::numeric) end gastos,case when bool_and(jsonb_typeof(s->'liquidacion'->'reinversiones_aprobadas') is not distinct from 'number') then sum((s->'liquidacion'->>'reinversiones_aprobadas')::numeric) end reinversiones,
 CASE WHEN bool_and(coalesce(s->'liquidacion'->>'ganancia_limpia',s->'liquidacion'->>'ganancia_limpia_estimada') is not null) THEN sum(coalesce(s->'liquidacion'->>'ganancia_limpia',s->'liquidacion'->>'ganancia_limpia_estimada')::numeric) END estimada,
 CASE WHEN count(*)>0 AND bool_and(s->'liquidacion'->>'calculable' IS NOT DISTINCT FROM 'true') AND bool_and(jsonb_typeof(s->'liquidacion'->'diferencia') IS NOT DISTINCT FROM 'number') THEN sum((s->'liquidacion'->>'diferencia')::numeric) END diferencia,
    CASE WHEN count(*)>0 AND bool_and(jsonb_typeof(s->'liquidacion'->'ganancia_limpia') IS NOT DISTINCT FROM 'number') THEN sum((s->'liquidacion'->>'ganancia_limpia')::numeric) END ganancia,
    CASE WHEN count(*)>0 AND bool_and(bl.completo) THEN sum(bl.costo) END bajas_costo,
    CASE WHEN count(*)>0 AND bool_and(jsonb_typeof(s->'liquidacion'->'bajas_venta') IS NOT DISTINCT FROM 'number') THEN sum((s->'liquidacion'->>'bajas_venta')::numeric) END bajas_venta,
    CASE WHEN count(*)>0 AND bool_and(s->'liquidacion'->>'ganancia_limpia_estado' IS NOT DISTINCT FROM 'COMPLETA') THEN 'COMPLETA' ELSE 'PENDIENTE' END ganancia_estado
   FROM jsonb_array_elements(coalesce(n.snapshot->'sesiones','[]'::jsonb)) orig
   CROSS JOIN LATERAL (SELECT CASE WHEN n.fecha_inicio>='2026-11-30' AND n.almacen_id='672a50ad-3dc5-4f19-9f03-064cb97aa406' AND (NOT EXISTS(SELECT 1 FROM public.bc_payroll_economic_turn et WHERE et.turno_id=n.turno_id) OR NOT (orig->'liquidacion' ? 'ganancia_limpia_estado'))
   THEN (SELECT x FROM jsonb_array_elements(public.bc7_obtener_revision_jornada(n.turno_id)->'sesiones') x WHERE x->>'id'=orig->>'id') ELSE orig END s OFFSET 0) actual
   LEFT JOIN LATERAL (
     SELECT count(*)>0 AND coalesce(bool_and(jsonb_typeof(l->'bajas_aprobadas') IS NOT DISTINCT FROM 'number' AND
       ((l->>'bajas_aprobadas')::numeric=0 OR jsonb_typeof(l->'costo_unitario_estimado') IS NOT DISTINCT FROM 'number')),false) completo,
       sum(CASE WHEN jsonb_typeof(l->'bajas_aprobadas')='number' AND (l->>'bajas_aprobadas')::numeric=0 THEN 0
         WHEN jsonb_typeof(l->'bajas_aprobadas')='number' AND jsonb_typeof(l->'costo_unitario_estimado')='number'
         THEN (l->>'bajas_aprobadas')::numeric*(l->>'costo_unitario_estimado')::numeric END) costo
     FROM jsonb_array_elements(coalesce(s->'liquidacion'->'lineas','[]'::jsonb)) l
   ) bl ON true
 ) q ON true
 WHERE n.fecha_fin>=v_month AND n.fecha_fin<v_next;
 SELECT coalesce(jsonb_agg(jsonb_build_object('almacen_id',c.almacen_id,'almacen',a.nombre,'inicio',c.inicio,'saldo_inicial',c.saldo_inicial,
  'saldo_apertura',CASE WHEN v_next>c.inicio AND NOT public.bc7_payroll_economic_has_gap(c.almacen_id,c.inicio,v_month) THEN c.saldo_inicial+
    coalesce((SELECT sum(t.diferencia) FROM public.bc_payroll_economic_turn t WHERE t.almacen_id=c.almacen_id AND t.fecha_fin<v_month),0)-
    coalesce((SELECT sum(r.descuento_previo_faltante+r.descuento_automatico) FROM public.bc_payroll_economic_resolution r
      JOIN public.bc_payroll_economic_turn t ON t.turno_id=r.turno_id WHERE t.almacen_id=c.almacen_id AND t.fecha_fin<v_month AND r.estado='RESUELTO'),0) END,
  'saldo_cierre',CASE WHEN c.inicio<v_next AND NOT public.bc7_payroll_economic_has_gap(c.almacen_id,c.inicio,v_next) AND NOT EXISTS(SELECT 1 FROM public.bc_payroll_economic_turn t
      WHERE t.almacen_id=c.almacen_id AND t.fecha_fin<v_next AND NOT t.valido) THEN c.saldo_inicial+
    coalesce((SELECT sum(t.diferencia) FROM public.bc_payroll_economic_turn t WHERE t.almacen_id=c.almacen_id AND t.fecha_fin<v_next),0)-
    coalesce((SELECT sum(r.descuento_previo_faltante+r.descuento_automatico) FROM public.bc_payroll_economic_resolution r
      JOIN public.bc_payroll_economic_turn t ON t.turno_id=r.turno_id WHERE t.almacen_id=c.almacen_id AND t.fecha_fin<v_next AND r.estado='RESUELTO'),0) END,
  'sobrante_disponible',coalesce((SELECT sum(s.importe-s.reservado_apertura-coalesce((SELECT sum(l.importe) FROM public.bc_payroll_economic_allocation l WHERE l.sobrante_id=s.id),0))
    FROM public.bc_payroll_economic_surplus s WHERE s.almacen_id=c.almacen_id AND s.fecha<v_next),0)
 ) ORDER BY a.nombre),'[]'::jsonb) INTO v_policies
 FROM public.bc_payroll_economic_policy c JOIN public.almacenes a ON a.id=c.almacen_id WHERE c.inicio<v_next;
 SELECT jsonb_build_object('jornadas',count(DISTINCT x->>'turno_id'),'salarios',count(*),
   'salario_bruto',coalesce(sum((x->>'salario_bruto')::numeric),0),'descuentos',coalesce(sum((x->>'descuentos')::numeric),0),
   'salario_neto',CASE WHEN bool_and(x->>'salario_neto' IS NOT NULL) THEN sum((x->>'salario_neto')::numeric) END,
   'pagados',count(*) FILTER(WHERE x->>'estado'='PAGADO'),
   'salario_pagado',coalesce(sum((x->>'salario_neto')::numeric) FILTER(WHERE x->>'estado'='PAGADO'),0),
   'neto_listo',coalesce(sum((x->>'neto_certificado')::numeric) FILTER(WHERE x->>'estado' IN ('LISTO_PARA_PAGO','PROCESANDO')),0),
   'salarios_retenidos',count(*) FILTER(WHERE x->>'estado' IN ('RETENIDO','REVISION_MANUAL')),
   'neto_retenido_provisional',coalesce(sum((x->>'salario_neto')::numeric) FILTER(WHERE x->>'estado' IN ('RETENIDO','REVISION_MANUAL')),0),
   'descuentos_automaticos',coalesce(sum((x->>'descuento_automatico')::numeric),0),
   'ganancia_limpia',CASE WHEN count(*) FILTER(WHERE x->>'aplica_ganancia_limpia'='true')>0 AND
     bool_and(x->>'ganancia_limpia' IS NOT NULL) FILTER(WHERE x->>'aplica_ganancia_limpia'='true')
     THEN sum((x->>'ganancia_limpia')::numeric) FILTER(WHERE x->>'aplica_ganancia_limpia'='true') END,
   'bajas_venta',CASE WHEN count(*) FILTER(WHERE x->>'aplica_ganancia_limpia'='true')>0 AND
     bool_and(x->>'bajas_venta' IS NOT NULL) FILTER(WHERE x->>'aplica_ganancia_limpia'='true')
     THEN sum((x->>'bajas_venta')::numeric) FILTER(WHERE x->>'aplica_ganancia_limpia'='true') END,
   'ganancia_jornadas_en_politica',count(DISTINCT x->>'turno_id') FILTER(WHERE x->>'aplica_ganancia_limpia'='true'),
   'ganancia_jornadas_con_importe',count(DISTINCT x->>'turno_id') FILTER(WHERE x->>'aplica_ganancia_limpia'='true' AND x->>'ganancia_limpia' IS NOT NULL),
   'ganancia_criterio','DEVENGO_BAJAS_VENTA_V1',
   'bajas_costo_estimado',CASE WHEN count(*)>0 AND bool_and(x->>'bajas_costo_estimado' IS NOT NULL) THEN sum((x->>'bajas_costo_estimado')::numeric) END,
   'diferencia',CASE WHEN count(*)>0 AND bool_and(x->>'diferencia' IS NOT NULL) THEN sum((x->>'diferencia')::numeric) END)
 INTO v_summary FROM jsonb_array_elements(v_rows) x;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'nombre',a.nombre,
   'inicio_minimo',coalesce((select n.fecha_inicio from public.bc_nomina_salarios n where n.almacen_id=a.id and n.estado='RETENIDO' and n.sucesor_turno_id is null order by n.fecha_fin desc limit 1),(now() AT TIME ZONE 'America/Havana')::date)) ORDER BY a.nombre),'[]'::jsonb)
 INTO v_eligible FROM public.almacenes a WHERE a.activo AND NOT EXISTS(
   SELECT 1 FROM public.bc_payroll_economic_policy c WHERE c.almacen_id=a.id);
 -- Coverage includes approved closed turns, not merely frozen wage rows.
 WITH closed AS (
   SELECT t.id,max(coalesce(p.fecha_fin,p.fecha)) fecha_fin
   FROM public.turnos t JOIN public.turno_jornada_programacion p ON p.turno_id=t.id
   WHERE t.dias_turno IS NOT NULL AND coalesce(t.estado_maestro,t.estado)='CERRADO'
     AND p.trabaja AND p.estado<>'CANCELADA'
     AND EXISTS(SELECT 1 FROM public.turno_sesiones j WHERE j.turno_id=t.id AND j.bloque='JORNADA' AND j.estado='COMPLETADA')
   GROUP BY t.id
 ), covered AS (
   SELECT c.id,EXISTS(SELECT 1 FROM public.bc_nomina_salarios n WHERE n.turno_id=c.id AND n.fecha_fin>=v_month AND n.fecha_fin<v_next) congelado
   FROM closed c WHERE c.fecha_fin>=v_month AND c.fecha_fin<v_next
 )
 SELECT jsonb_build_object('turnos_aprobados',count(*),'turnos_sin_nomina',count(*) FILTER(WHERE NOT congelado),
    'turnos_con_nomina',count(*) FILTER(WHERE congelado)) INTO v_coverage FROM covered;
 RETURN jsonb_build_object('mes',v_month,'filas',v_rows,'resumen',v_summary,'cobertura',v_coverage,'almacenes',v_policies,'almacenes_configurables',v_eligible,'criterio_mes','fecha_fin_turno','criterio_saldo','recalculado_con_resoluciones_actuales');
END $function$;

CREATE OR REPLACE FUNCTION public.obtener_transferencia_compartir(p_transferencia_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_result jsonb;
begin
  if not (
    public.tiene_permiso('transferencias','ver')
    or exists (
      select 1 from public.transferencias tx
      where tx.id = p_transferencia_id and tx.creado_por = auth.uid()
    )
  ) then
    raise exception 'Sin permiso para consultar esta transferencia' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'id', t.id,
    'fecha', t.fecha,
    'almacen', ad.nombre,
    'recibe', ur.nombre,
    'lineas', coalesce(
      jsonb_agg(
        jsonb_build_object('nombre', p.nombre, 'cantidad', tl.cantidad, 'precio_venta', p.precio_normal)
        order by p.nombre
      ) filter (where tl.id is not null),
      '[]'::jsonb
    )
  )
  into v_result
  from public.transferencias t
  join public.almacenes ad on ad.id = t.almacen_destino_id
  left join public.usuarios ur on ur.id = t.recibido_por
  left join public.transferencias_lineas tl on tl.transferencia_id = t.id
  left join public.productos p on p.id = tl.producto_id
  where t.id = p_transferencia_id
  group by t.id, t.fecha, ad.nombre, ur.nombre;

  if v_result is null then
    raise exception 'No se encontró la transferencia para compartir.';
  end if;
  return v_result;
end;
$function$;

COMMIT;
