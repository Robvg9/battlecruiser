\set ON_ERROR_STOP on
DO $jornada_multiday_single_session$
DECLARE
  v_admin uuid:='20000000-0000-0000-0000-000000000001';
  v_worker uuid:=gen_random_uuid();
  v_warehouse uuid:=gen_random_uuid();
  v_consolidation_warehouse uuid:=gen_random_uuid();
  v_source_turn uuid:=gen_random_uuid();
  v_source_session uuid:=gen_random_uuid();
  v_source_cut uuid:=gen_random_uuid();
  v_turn uuid;
  v_program uuid;
  v_session uuid;
  v_session2 uuid;
  v_program2 uuid;
  v_assignment2 uuid;
  v_delivery uuid;
  v_initial uuid;
  v_tranche1 uuid;
  v_cash_id uuid;
  v_key uuid:=gen_random_uuid();
  v_result jsonb;
  v_retry jsonb;
  v_rows jsonb;
  v_stock_before numeric;
  v_stock_after numeric;
  v_program_count integer;
  v_session_count integer;
  v_date_end date;
  v_definition text;
  v_start_warehouse uuid:=gen_random_uuid();
  v_start_turn uuid;
  v_start_program uuid;
  v_start_session uuid;
  v_start_cut uuid;
  v_start_tranche uuid;
  v_start_date date;
  v_start_programs integer;
  v_start_sessions integer;
  v_auto_close_count integer := 0;
BEGIN
  PERFORM set_config('request.jwt.claim.sub',v_admin::text,false);
  PERFORM set_config('test.bc_admin','true',false);

  -- Use a unique Dependienta identity so unrelated fixtures cannot create an
  -- active tranche that collides with this test's fail-closed attendance gate.
  INSERT INTO auth.users(id) VALUES(v_worker);
  INSERT INTO public.usuarios(id,activo,role_id)
  VALUES(v_worker,true,'30000000-0000-0000-0000-000000000002');

  -- Normal creation: consecutive dates under the same responsible are one block/session.
  INSERT INTO public.almacenes(id,nombre,tipo,activo)
  VALUES(v_warehouse,'Fixture Jornada Continua','minorista',true);
  INSERT INTO public.turno_jornada_configuracion(almacen_id)
  VALUES(v_warehouse) ON CONFLICT(almacen_id) DO NOTHING;
  INSERT INTO public.almacen_dependienta_configuracion(
    almacen_id,usuario_id,activo,salario_porcentaje_permanente,creado_por,actualizado_por
  ) VALUES(v_warehouse,v_worker,true,5,v_admin,v_admin);

  v_result:=public.bc5_crear_jornada_unica(
    v_warehouse,DATE '2099-04-15',2,
    jsonb_build_array(
      jsonb_build_object('numero_dia',1,'trabaja',true,'responsable_id',v_worker),
      jsonb_build_object('numero_dia',2,'trabaja',true,'responsable_id',v_worker)
    ),
    'Contrato PostgreSQL 17: una jornada continua de dos fechas para una responsable.'
  );
  v_turn:=(v_result->>'turno_id')::uuid;

  SELECT count(*),(array_agg(id ORDER BY numero_dia))[1],min(fecha_fin)
    INTO v_program_count,v_program,v_date_end
  FROM public.turno_jornada_programacion WHERE turno_id=v_turn;
  SELECT count(*),(array_agg(id ORDER BY numero_dia))[1] INTO v_session_count,v_session
  FROM public.turno_sesiones WHERE turno_id=v_turn AND bloque='JORNADA';

  IF v_program_count<>1 OR v_session_count<>1 OR v_date_end<>DATE '2099-04-16'
     OR (SELECT dias_turno FROM public.turnos WHERE id=v_turn)<>2
     OR (v_result->>'dias_laborables')::integer<>2 THEN
    RAISE EXCEPTION 'FAIL: same responsible on consecutive dates must persist as one program block/session; result=% programs=% sessions=% end=%',
      v_result,v_program_count,v_session_count,v_date_end;
  END IF;

  v_rows:=public.bc5_mis_jornadas(DATE '2099-04-16',DATE '2099-04-16');
  IF (
       SELECT count(*) FROM jsonb_array_elements(v_rows) AS item(value)
       WHERE item.value->>'turno_id'=v_turn::text
     )<>1 OR NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(v_rows) AS item(value)
       WHERE item.value->>'turno_id'=v_turn::text
         AND item.value->>'fecha'='2099-04-15'
         AND item.value->>'fecha_fin'='2099-04-16'
         AND item.value->>'sesion_id'=v_session::text
     ) THEN
    RAISE EXCEPTION 'FAIL: personal Jornada calendar must show exactly one continuous range for this parent Turn; rows=%',v_rows;
  END IF;

  v_result:=public.bc5_reprogramar_periodo_jornada(
    v_turn,DATE '2099-04-16',
    'Contrato PostgreSQL 17: mover un bloque continuo sin fragmentarlo.',
    gen_random_uuid()
  );
  IF (v_result->>'filas_movidas')::integer<>1
     OR (SELECT fecha FROM public.turno_jornada_programacion WHERE turno_id=v_turn)<>DATE '2099-04-16'
     OR (SELECT fecha_fin FROM public.turno_jornada_programacion WHERE turno_id=v_turn)<>DATE '2099-04-17'
     OR (SELECT fecha FROM public.turno_sesiones WHERE id=v_session)<>DATE '2099-04-16' THEN
    RAISE EXCEPTION 'FAIL: rescheduling must move the full parent range and its one canonical session; result=%',v_result;
  END IF;

  -- Use a separate warehouse so the future-programming scenario above
  -- cannot interfere with the historical active-turn uniqueness gate.
  INSERT INTO public.almacenes(id,nombre,tipo,activo)
  VALUES(v_consolidation_warehouse,'Fixture Jornada Histórica','minorista',true);
  INSERT INTO public.turno_jornada_configuracion(almacen_id)
  VALUES(v_consolidation_warehouse) ON CONFLICT(almacen_id) DO NOTHING;
  INSERT INTO public.almacen_dependienta_configuracion(
    almacen_id,usuario_id,activo,salario_porcentaje_permanente,creado_por,actualizado_por
  ) VALUES(v_consolidation_warehouse,v_worker,true,5,v_admin,v_admin);

  -- Historical two-session mis-model: one accepted physical opening receipt,
  -- one approved day-1 cash row, an auto-sealed first day, and an untouched day 2.
  INSERT INTO public.turnos(
    id,usuario_id,usuario_nombre,almacen_id,fecha,estado,creado_por,created_by,
    estado_maestro,dias_turno,apertura_real
  ) VALUES(
    v_source_turn,v_admin,'Source Turn',v_consolidation_warehouse,DATE '2026-11-27',
    'CERRADO',v_admin,v_admin,'CERRADO',NULL,TIMESTAMPTZ '2026-11-27 12:00:00+00'
  );
  INSERT INTO public.turno_sesiones(
    id,turno_id,almacen_id,numero_dia,bloque,fecha,estado
  ) VALUES(
    v_source_session,v_source_turn,v_consolidation_warehouse,1,'TARDE',DATE '2026-11-27','COMPLETADA'
  );
  INSERT INTO public.turno_jornada_inventario_cortes(
    id,turno_sesion_id,tipo,estado,creado_por,confirmado_por,observacion
  ) VALUES(
    v_source_cut,v_source_session,'FINAL','CONFIRMADO',v_admin,v_admin,'Source FINAL for accepted physical receipt.'
  );
  INSERT INTO public.turno_jornada_inventario_lineas(
    corte_id,producto_id,cantidad_contada,stock_sistema
  ) VALUES(v_source_cut,'31000000-0000-0000-0000-000000000001',5,10);

  INSERT INTO public.turnos(
    usuario_id,usuario_nombre,almacen_id,fecha,estado,creado_por,created_by,
    estado_maestro,dias_turno,apertura_real
  ) VALUES(
    v_admin,'Dueño fixture',v_consolidation_warehouse,DATE '2026-11-28','ABIERTO',v_admin,v_admin,
    'EN_CURSO',2,TIMESTAMPTZ '2026-11-28 12:00:00+00'
  ) RETURNING id INTO v_turn;

  INSERT INTO public.turno_jornada_programacion(
    turno_id,almacen_id,numero_dia,fecha,trabaja,responsable_id,
    hora_inicio_prevista,hora_fin_prevista,zona_horaria,estado,
    creado_por,actualizado_por,salario_porcentaje
  ) VALUES(
    v_turn,v_consolidation_warehouse,1,DATE '2026-11-28',true,v_worker,
    TIME '07:00',TIME '23:00','America/Havana','PROGRAMADA',
    v_admin,v_admin,5
  ) RETURNING id INTO v_program;

  INSERT INTO public.turno_jornada_programacion(
    turno_id,almacen_id,numero_dia,fecha,trabaja,responsable_id,
    hora_inicio_prevista,hora_fin_prevista,zona_horaria,estado,
    creado_por,actualizado_por,salario_porcentaje
  ) VALUES(
    v_turn,v_consolidation_warehouse,2,DATE '2026-11-29',true,v_worker,
    TIME '07:00',TIME '23:00','America/Havana','PROGRAMADA',
    v_admin,v_admin,5
  ) RETURNING id INTO v_program2;

  INSERT INTO public.turno_sesiones(
    turno_id,almacen_id,numero_dia,bloque,fecha,estado,
    jornada_programacion_id,apertura_retroactiva,
    cierre_operativo_at,corte_operativo_at,cierre_operativo_origen
  ) VALUES(
    v_turn,v_consolidation_warehouse,1,'JORNADA',DATE '2026-11-28','CERRADA_OPERATIVAMENTE',
    v_program,true,
    TIMESTAMPTZ '2026-12-02 21:08:00+00',
    TIMESTAMPTZ '2026-11-29 04:00:00+00','AUTO_HORA_FIN'
  ) RETURNING id INTO v_session;

  INSERT INTO public.turno_sesiones(
    turno_id,almacen_id,numero_dia,bloque,fecha,estado,jornada_programacion_id
  ) VALUES(
    v_turn,v_consolidation_warehouse,2,'JORNADA',DATE '2026-11-29','PROGRAMADA',v_program2
  ) RETURNING id INTO v_session2;

  INSERT INTO public.turno_asignaciones(turno_sesion_id,turno_id,usuario_id,asignado_por)
  VALUES(v_session,v_turn,v_worker,v_admin);
  INSERT INTO public.turno_asignaciones(turno_sesion_id,turno_id,usuario_id,asignado_por)
  VALUES(v_session2,v_turn,v_worker,v_admin) RETURNING id INTO v_assignment2;

  INSERT INTO public.turno_jornada_inventario_entregas(
    almacen_id,turno_id,origen_sesion_id,origen_corte_id,destino_sesion_id,
    fecha_destino,estado,creado_por
  ) VALUES(
    v_consolidation_warehouse,v_source_turn,v_source_session,v_source_cut,v_session,
    DATE '2026-11-28','ACEPTADA',v_admin
  ) RETURNING id INTO v_delivery;

  INSERT INTO public.turno_jornada_inventario_entrega_lineas(
    entrega_id,producto_id,cantidad_declarada,cantidad_efectiva
  ) VALUES(v_delivery,'31000000-0000-0000-0000-000000000001',5,5);

  INSERT INTO public.turno_jornada_inventario_recepciones(
    entrega_id,intento,recibido_por,estado,observacion,decision_por,decision_en,
    decision_motivo,idempotency_key,payload_hash
  ) VALUES(
    v_delivery,1,v_worker,'ACEPTADA','Receipt fixture 61/61 equivalent.',
    v_admin,now(),'Owner accepted exact physical receipt.',gen_random_uuid(),'fixture-receipt-sha256'
  );

  INSERT INTO public.turno_jornada_inventario_cortes(
    id,turno_sesion_id,tipo,estado,creado_por,confirmado_por,
    observacion,origen_corte_id
  ) VALUES(
    gen_random_uuid(),v_session,'INICIAL','CONFIRMADO',v_admin,v_admin,
    'Single opening cut retained from the accepted source delivery.',v_source_cut
  ) RETURNING id INTO v_initial;

  INSERT INTO public.turno_jornada_inventario_lineas(
    corte_id,producto_id,cantidad_contada,stock_sistema
  ) VALUES(v_initial,'31000000-0000-0000-0000-000000000001',5,10);

  INSERT INTO public.turno_tramos(
    turno_sesion_id,turno_id,usuario_id,tipo,estado,inicio_at,fin_at
  ) VALUES(
    v_session,v_turn,v_worker,'NORMAL','COMPLETADO',
    TIMESTAMPTZ '2026-11-28 12:00:00+00',
    TIMESTAMPTZ '2026-11-29 04:00:00+00'
  ) RETURNING id INTO v_tranche1;

  INSERT INTO public.turno_jornada_entregas_diarias(
    turno_sesion_id,turno_tramo_id,almacen_id,fecha,monto_declarado,monto_aprobado,
    estado,observacion,creado_por,creado_nombre,revisado_por,revisado_nombre,
    comentario_revision,fecha_revision,idempotency_key
  ) VALUES(
    v_session,v_tranche1,v_consolidation_warehouse,DATE '2026-11-28',45360,45360,
    'APROBADA','Day 1 cash preserved by multi-day consolidation.',
    v_admin,'Dueño fixture',v_admin,'Dueño fixture',
    'Documentary test approval',now(),gen_random_uuid()
  ) RETURNING id INTO v_cash_id;

  SELECT coalesce(sum(cantidad),0) INTO v_stock_before FROM public.stock
  WHERE producto_id='31000000-0000-0000-0000-000000000001';

  v_result:=public.bc7_admin_consolidar_jornada_multidia(
    v_turn,v_session,v_session2,
    'Corrección histórica: ambas fechas pertenecen a una sola jornada continua.',
    v_key
  );

  IF coalesce((v_result->>'ok')::boolean,false) IS NOT TRUE
     OR (v_result->>'sesiones_operativas')::integer<>1
     OR (v_result->>'inventarios_iniciales')::integer<>1
     OR (v_result->>'inventarios_intermedios')::integer<>0
     OR (v_result->>'stock_global_modificado')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'FAIL: consolidated parent Jornada result is invalid: %',v_result;
  END IF;

  IF (SELECT fecha_fin FROM public.turno_jornada_programacion WHERE id=v_program)<>DATE '2026-11-29'
     OR (SELECT estado FROM public.turno_jornada_programacion WHERE id=v_program2)<>'CANCELADA'
     OR (SELECT estado FROM public.turno_sesiones WHERE id=v_session2)<>'CANCELADA'
     OR (SELECT retirado_at FROM public.turno_asignaciones WHERE id=v_assignment2) IS NULL THEN
    RAISE EXCEPTION 'FAIL: empty duplicate day must be archived, not deleted, and the canonical range must include day 2.';
  END IF;

  IF (SELECT count(*) FROM public.turno_sesiones
      WHERE turno_id=v_turn AND estado<>'CANCELADA')<>1
     OR (SELECT count(*) FROM public.turno_jornada_inventario_cortes
         WHERE turno_sesion_id=v_session)<>1
     OR (SELECT count(*) FROM public.turno_jornada_inventario_cortes
         WHERE turno_sesion_id=v_session AND tipo='FINAL')<>0
     OR EXISTS (SELECT 1 FROM public.turno_jornada_inventario_cortes
         WHERE turno_sesion_id=v_session2)
     OR EXISTS (SELECT 1 FROM public.turno_jornada_inventario_entregas
         WHERE origen_sesion_id=v_session) THEN
    RAISE EXCEPTION 'FAIL: one opening cut only; no day-1 final, day-2 initial, or same-turn inventory handover may exist.';
  END IF;

  IF (SELECT count(*) FROM public.turno_tramos
      WHERE turno_sesion_id=v_session AND estado='COMPLETADO')<>2
     OR (SELECT corte_operativo_at FROM public.turno_sesiones WHERE id=v_session)
        IS DISTINCT FROM TIMESTAMPTZ '2026-11-30 04:00:00+00' THEN
    RAISE EXCEPTION 'FAIL: the day-2 tranche and the final operational cutoff must extend through Nov 29 23:00 Havana.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.turno_jornada_entregas_diarias
    WHERE id=v_cash_id AND turno_sesion_id=v_session
      AND fecha=DATE '2026-11-28' AND monto_aprobado=45360 AND estado='APROBADA'
  ) OR EXISTS (
    SELECT 1 FROM public.turno_jornada_entregas_diarias
    WHERE turno_sesion_id=v_session AND fecha=DATE '2026-11-29'
  ) THEN
    RAISE EXCEPTION 'FAIL: day-1 approved cash remains unchanged; day-2 cash remains a separate not-yet-entered date row.';
  END IF;

  v_retry:=public.bc7_admin_consolidar_jornada_multidia(
    v_turn,v_session,v_session2,
    'Corrección histórica: ambas fechas pertenecen a una sola jornada continua.',
    v_key
  );
  IF (v_retry->>'idempotente')::boolean IS DISTINCT FROM true
     OR (SELECT count(*) FROM public.turno_tramos WHERE turno_sesion_id=v_session)<>2 THEN
    RAISE EXCEPTION 'FAIL: retry must return the same result without duplicating the day-2 tranche.';
  END IF;

  SELECT coalesce(sum(cantidad),0) INTO v_stock_after FROM public.stock
  WHERE producto_id='31000000-0000-0000-0000-000000000001';
  IF v_stock_before IS DISTINCT FROM v_stock_after THEN
    RAISE EXCEPTION 'FAIL: consolidation must never mutate global stock (% -> %).',v_stock_before,v_stock_after;
  END IF;

  v_rows:=public.bc5_mis_jornadas(DATE '2026-11-29',DATE '2026-11-29');
  IF (
       SELECT count(*) FROM jsonb_array_elements(v_rows) AS item(value)
       WHERE item.value->>'turno_id'=v_turn::text
     )<>1 OR NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(v_rows) AS item(value)
       WHERE item.value->>'turno_id'=v_turn::text
         AND item.value->>'fecha'='2026-11-28'
         AND item.value->>'fecha_fin'='2026-11-29'
         AND item.value->>'sesion_id'=v_session::text
     ) THEN
    RAISE EXCEPTION 'FAIL: personal calendar must expose one canonical Nov 28–29 Jornada for this master Turn only; rows=%',v_rows;
  END IF;

  -- Static security/anti-regression assertions protect the fail-closed gate and ACL.
  v_definition:=pg_get_functiondef('public.bc7_admin_consolidar_jornada_multidia(uuid,uuid,uuid,text,uuid)'::regprocedure);
  IF v_definition NOT LIKE '%information_schema.columns%'
     OR v_definition NOT LIKE '%sesion_id%'
     OR v_definition NOT LIKE '%No se movió ni canceló ningún registro%'
     OR v_definition LIKE '%DELETE FROM public.%' THEN
    RAISE EXCEPTION 'FAIL: consolidation must keep its dynamic session-reference gate and avoid hard deletes.';
  END IF;
  IF has_function_privilege('anon','public.bc7_admin_consolidar_jornada_multidia(uuid,uuid,uuid,text,uuid)','EXECUTE')
     OR NOT has_function_privilege('authenticated','public.bc7_admin_consolidar_jornada_multidia(uuid,uuid,uuid,text,uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'FAIL: consolidation RPC must be callable by authenticated users but not anon.';
  END IF;


  -- End-to-end creation + start for a fresh two-day schedule. The responsible,
  -- not ADMIN, starts the one canonical session after its one opening cut exists.
  INSERT INTO public.almacenes(id,nombre,tipo,activo)
  VALUES(v_start_warehouse,'Fixture Jornada Start Multi-day','minorista',true);
  INSERT INTO public.turno_jornada_configuracion(almacen_id)
  VALUES(v_start_warehouse) ON CONFLICT(almacen_id) DO NOTHING;
  INSERT INTO public.almacen_dependienta_configuracion(
    almacen_id,usuario_id,activo,salario_porcentaje_permanente,creado_por,actualizado_por
  ) VALUES(v_start_warehouse,v_worker,true,5,v_admin,v_admin);

  v_start_date:=(now() AT TIME ZONE 'America/Havana')::date;
  v_result:=public.bc5_crear_jornada_unica(
    v_start_warehouse,v_start_date,2,
    jsonb_build_array(
      jsonb_build_object('numero_dia',1,'trabaja',true,'responsable_id',v_worker),
      jsonb_build_object('numero_dia',2,'trabaja',true,'responsable_id',v_worker)
    ),
    'Contrato PostgreSQL 17: creación y apertura real de una jornada continua de dos fechas.'
  );
  v_start_turn:=(v_result->>'turno_id')::uuid;

  SELECT count(*),(array_agg(id ORDER BY numero_dia))[1]
    INTO v_start_programs,v_start_program
  FROM public.turno_jornada_programacion
  WHERE turno_id=v_start_turn AND estado='PROGRAMADA';
  SELECT count(*),(array_agg(id ORDER BY numero_dia))[1]
    INTO v_start_sessions,v_start_session
  FROM public.turno_sesiones
  WHERE turno_id=v_start_turn AND bloque='JORNADA';

  IF v_start_programs<>1 OR v_start_sessions<>1
     OR (SELECT fecha_fin FROM public.turno_jornada_programacion WHERE id=v_start_program)<>v_start_date+1
     OR (SELECT dias_turno FROM public.turnos WHERE id=v_start_turn)<>2 THEN
    RAISE EXCEPTION 'FAIL: two consecutive dates for the same responsible must persist as one schedule and one session before start.';
  END IF;

  INSERT INTO public.turno_jornada_inventario_cortes(
    turno_sesion_id,tipo,estado,creado_por,confirmado_por,observacion
  ) VALUES(
    v_start_session,'INICIAL','CONFIRMADO',v_admin,v_admin,
    'Single opening snapshot required before multi-day start.'
  ) RETURNING id INTO v_start_cut;

  -- The app's active-responsible path invokes bc5_iniciar_jornada as the assigned worker.
  PERFORM set_config('request.jwt.claim.sub',v_worker::text,false);
  PERFORM set_config('test.bc_admin','false',false);
  v_auto_close_count := public.bc5_cerrar_jornadas_operativas_vencidas();
  IF v_auto_close_count > 0 AND NOT EXISTS (
    SELECT 1 FROM public.turno_eventos e
    WHERE e.actor_user_id=v_worker
      AND e.tipo='JORNADA_CERRADA_OPERATIVAMENTE'
      AND e.payload->>'actor'='SYSTEM'
      AND e.payload->>'origen'='AUTO_HORA_FIN'
  ) THEN
    RAISE EXCEPTION 'FAIL: automatic Jornada closure must attribute its system audit event to the initiating worker.';
  END IF;

  SELECT (public.bc5_iniciar_jornada(
    v_start_session,
    'CI PostgreSQL 17: apertura fuera del minuto programado, con excepción auditada.'
  )).id INTO v_start_tranche;

  IF v_start_tranche IS NULL
     OR (SELECT estado FROM public.turno_sesiones WHERE id=v_start_session)<>'EN_CURSO'
     OR (SELECT coalesce(estado_maestro,estado) FROM public.turnos WHERE id=v_start_turn)<>'EN_CURSO'
     OR (SELECT count(*) FROM public.turno_sesiones WHERE turno_id=v_start_turn AND bloque='JORNADA')<>1
     OR (SELECT count(*) FROM public.turno_tramos
         WHERE turno_sesion_id=v_start_session AND estado='ACTIVO')<>1
     OR (SELECT count(*) FROM public.turno_tramos
         WHERE turno_id=v_start_turn AND estado='ACTIVO')<>1 THEN
    RAISE EXCEPTION 'FAIL: starting the two-day Jornada must open exactly one canonical session and one active tranche.';
  END IF;

  -- Close only the disposable test rows so later Step 7 contracts do not inherit
  -- an active responsible or active master Turn.
  PERFORM set_config('request.jwt.claim.sub',v_admin::text,false);
  PERFORM set_config('test.bc_admin','true',false);
  UPDATE public.turno_tramos SET estado='COMPLETADO',fin_at=now()
  WHERE id=v_start_tranche;
  INSERT INTO public.turno_jornada_inventario_cortes(
    turno_sesion_id,tipo,estado,creado_por,confirmado_por,observacion
  ) VALUES(
    v_start_session,'FINAL','CONFIRMADO',v_admin,v_admin,
    'Final snapshot used only to close the disposable multi-day start fixture.'
  );
  UPDATE public.turno_sesiones SET estado='COMPLETADA',updated_at=now()
  WHERE id=v_start_session;
  EXECUTE 'ALTER TABLE public.turnos DISABLE TRIGGER USER';
  UPDATE public.turnos SET estado='CERRADO',estado_maestro='CERRADO',actualizado_en=now()
  WHERE id=v_start_turn;
  EXECUTE 'ALTER TABLE public.turnos ENABLE TRIGGER USER';

  RAISE NOTICE 'PASS Jornada continuity + live start: same responsible dates => one session; range reschedules atomically; audited historical consolidation preserves opening cut and daily cash, archives empty duplicate, creates one schedule-derived day-2 tranche, blocks repeated inventory handovers, and does not touch stock; a fresh two-day program starts through one active canonical session.';
END
$jornada_multiday_single_session$;
