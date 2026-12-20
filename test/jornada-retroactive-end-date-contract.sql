\set ON_ERROR_STOP on
DO $test$
DECLARE
  admin_id uuid := gen_random_uuid(); worker_id uuid := gen_random_uuid(); warehouse_id uuid := gen_random_uuid();
  future_worker_id uuid := gen_random_uuid(); future_warehouse_id uuid := gen_random_uuid();
  manual_worker_id uuid := gen_random_uuid(); manual_warehouse_id uuid := gen_random_uuid();
  final_worker_id uuid := gen_random_uuid(); final_warehouse_id uuid := gen_random_uuid();
  tid uuid := gen_random_uuid(); sid uuid := gen_random_uuid(); pid uuid := gen_random_uuid(); trid uuid := gen_random_uuid();
  ftid uuid := gen_random_uuid(); fsid uuid := gen_random_uuid(); fpid uuid := gen_random_uuid(); ftrid uuid := gen_random_uuid();
  mtid uuid := gen_random_uuid(); msid uuid := gen_random_uuid(); mpid uuid := gen_random_uuid(); mtrid uuid := gen_random_uuid();
  xid uuid := gen_random_uuid(); xsid uuid := gen_random_uuid(); xpid uuid := gen_random_uuid(); xtrid uuid := gen_random_uuid();
  start_day date := (now() AT TIME ZONE 'America/Havana')::date - 5;
  old_end date := (now() AT TIME ZONE 'America/Havana')::date - 3;
  retro_end date := (now() AT TIME ZONE 'America/Havana')::date - 1;
  future_start date := (now() AT TIME ZONE 'America/Havana')::date - 2;
  future_old_end date := (now() AT TIME ZONE 'America/Havana')::date - 1;
  future_end date := (now() AT TIME ZONE 'America/Havana')::date + 1;
  close_at timestamptz; key_id uuid := gen_random_uuid();
  result jsonb; retry_result jsonb; refused boolean;
BEGIN
  PERFORM set_config('test.uid', admin_id::text, false);
  PERFORM set_config('test.admin', 'yes', false);
  INSERT INTO public.usuarios(id, nombre) VALUES
    (admin_id, 'Synthetic admin'), (worker_id, 'Retro worker'),
    (future_worker_id, 'Future worker'), (manual_worker_id, 'Manual-close worker'),
    (final_worker_id, 'Final-cut worker');
  INSERT INTO public.almacenes(id, nombre, tipo) VALUES
    (warehouse_id, 'Retro warehouse', 'minorista'),
    (future_warehouse_id, 'Future warehouse', 'minorista'),
    (manual_warehouse_id, 'Manual-close warehouse', 'minorista'),
    (final_warehouse_id, 'Final-cut warehouse', 'minorista');

  -- Backdated correction preserves the real operational close and inventory.
  close_at := (old_end + time '23:00') AT TIME ZONE 'America/Havana';
  INSERT INTO public.turnos(id, estado, estado_maestro, fecha, cierre_real, dias_turno, actualizado_en)
  VALUES (tid, 'ABIERTO', 'EN_CURSO', start_day, NULL, old_end - start_day + 1, now());
  INSERT INTO public.turno_jornada_programacion(
    id, turno_id, almacen_id, numero_dia, fecha, fecha_fin, trabaja, responsable_id,
    hora_fin_prevista, zona_horaria, estado, actualizado_en, actualizado_por
  ) VALUES (pid, tid, warehouse_id, 1, start_day, old_end, true, worker_id,
    time '23:00', 'America/Havana', 'PROGRAMADA', now(), admin_id);
  INSERT INTO public.turno_sesiones(
    id, turno_id, almacen_id, numero_dia, bloque, fecha, estado, jornada_programacion_id,
    cierre_forzado, cierre_operativo_at, corte_operativo_at, cierre_operativo_origen, updated_at
  ) VALUES (sid, tid, warehouse_id, 1, 'JORNADA', start_day, 'CERRADA_OPERATIVAMENTE', pid,
    false, close_at, close_at, 'AUTO_HORA_FIN', now());
  INSERT INTO public.turno_asignaciones(turno_sesion_id, usuario_id, retirado_at) VALUES (sid, worker_id, NULL);
  INSERT INTO public.turno_tramos(id, turno_sesion_id, turno_id, usuario_id, estado, inicio_at, fin_at)
  VALUES (trid, sid, tid, worker_id, 'COMPLETADO',
    (start_day + time '07:00') AT TIME ZONE 'America/Havana', close_at);
  INSERT INTO public.turno_jornada_inventario_cortes(turno_sesion_id, tipo, estado)
  VALUES (sid, 'INICIAL', 'CONFIRMADO');

  result := public.bc7_admin_ampliar_jornada(
    sid, old_end, retro_end, 'Corrección retroactiva por continuidad laboral', key_id
  );
  retry_result := public.bc7_admin_ampliar_jornada(
    sid, old_end, retro_end, 'Corrección retroactiva por continuidad laboral', key_id
  );
  IF result <> retry_result OR result->>'retroactiva' <> 'true'
     OR result->>'reabierta' <> 'false' OR result->>'cierre_operativo_conservado' <> 'true'
     OR (SELECT fecha_fin FROM public.turno_jornada_programacion WHERE id = pid) <> retro_end
     OR (SELECT dias_turno FROM public.turnos WHERE id = tid) <> retro_end - start_day + 1
     OR (SELECT estado FROM public.turno_sesiones WHERE id = sid) <> 'CERRADA_OPERATIVAMENTE'
     OR (SELECT cierre_operativo_at FROM public.turno_sesiones WHERE id = sid) <> close_at
     OR (SELECT corte_operativo_at FROM public.turno_sesiones WHERE id = sid) <> close_at
     OR (SELECT estado FROM public.turno_tramos WHERE id = trid) <> 'COMPLETADO'
     OR (SELECT fin_at FROM public.turno_tramos WHERE id = trid) <> close_at
     OR (SELECT count(*) FROM public.turno_jornada_inventario_cortes
         WHERE turno_sesion_id = sid AND tipo = 'INICIAL' AND estado = 'CONFIRMADO') <> 1
     OR (SELECT count(*) FROM public.turno_jornada_eventos
         WHERE programacion_id = pid AND tipo = 'JORNADA_FIN_AMPLIADO') <> 1 THEN
    RAISE EXCEPTION 'Retroactive correction changed protected data or failed';
  END IF;
  refused := false;
  BEGIN
    PERFORM public.bc7_admin_ampliar_jornada(sid, retro_end, retro_end + 1, 'Second change blocked', gen_random_uuid());
  EXCEPTION WHEN OTHERS THEN refused := true;
  END;
  IF NOT refused THEN RAISE EXCEPTION 'Second distinct extension was allowed'; END IF;

  -- A future extension still reopens a safe automatic closure.
  close_at := (future_old_end + time '23:00') AT TIME ZONE 'America/Havana';
  INSERT INTO public.turnos(id, estado, estado_maestro, fecha, cierre_real, dias_turno, actualizado_en)
  VALUES (ftid, 'ABIERTO', 'EN_CURSO', future_start, NULL, future_old_end - future_start + 1, now());
  INSERT INTO public.turno_jornada_programacion(
    id, turno_id, almacen_id, numero_dia, fecha, fecha_fin, trabaja, responsable_id,
    hora_fin_prevista, zona_horaria, estado, actualizado_en, actualizado_por
  ) VALUES (fpid, ftid, future_warehouse_id, 1, future_start, future_old_end, true, future_worker_id,
    time '23:00', 'America/Havana', 'PROGRAMADA', now(), admin_id);
  INSERT INTO public.turno_sesiones(
    id, turno_id, almacen_id, numero_dia, bloque, fecha, estado, jornada_programacion_id,
    cierre_forzado, cierre_operativo_at, corte_operativo_at, cierre_operativo_origen, updated_at
  ) VALUES (fsid, ftid, future_warehouse_id, 1, 'JORNADA', future_start, 'CERRADA_OPERATIVAMENTE', fpid,
    false, close_at, close_at, 'AUTO_HORA_FIN', now());
  INSERT INTO public.turno_asignaciones(turno_sesion_id, usuario_id, retirado_at) VALUES (fsid, future_worker_id, NULL);
  INSERT INTO public.turno_tramos(id, turno_sesion_id, turno_id, usuario_id, estado, inicio_at, fin_at)
  VALUES (ftrid, fsid, ftid, future_worker_id, 'COMPLETADO',
    (future_start + time '07:00') AT TIME ZONE 'America/Havana', close_at);
  INSERT INTO public.turno_jornada_inventario_cortes(turno_sesion_id, tipo, estado)
  VALUES (fsid, 'INICIAL', 'CONFIRMADO');
  result := public.bc7_admin_ampliar_jornada(fsid, future_old_end, future_end, 'Future extension test', gen_random_uuid());
  IF result->>'retroactiva' <> 'false' OR result->>'reabierta' <> 'true'
     OR (SELECT estado FROM public.turno_sesiones WHERE id = fsid) <> 'EN_CURSO'
     OR (SELECT estado FROM public.turno_tramos WHERE id = ftrid) <> 'ACTIVO'
     OR (SELECT fin_at FROM public.turno_tramos WHERE id = ftrid) IS NOT NULL
     OR (SELECT cierre_operativo_at FROM public.turno_sesiones WHERE id = fsid) IS NOT NULL THEN
    RAISE EXCEPTION 'Future extension did not reopen automatic close';
  END IF;

  -- Manual closure and final inventory remain hard stops.
  INSERT INTO public.turnos(id, estado, estado_maestro, fecha, cierre_real, dias_turno, actualizado_en)
  VALUES (mtid, 'ABIERTO', 'EN_CURSO', start_day, NULL, old_end - start_day + 1, now());
  INSERT INTO public.turno_jornada_programacion(
    id, turno_id, almacen_id, numero_dia, fecha, fecha_fin, trabaja, responsable_id,
    hora_fin_prevista, zona_horaria, estado, actualizado_en, actualizado_por
  ) VALUES (mpid, mtid, manual_warehouse_id, 1, start_day, old_end, true, manual_worker_id,
    time '23:00', 'America/Havana', 'PROGRAMADA', now(), admin_id);
  INSERT INTO public.turno_sesiones(
    id, turno_id, almacen_id, numero_dia, bloque, fecha, estado, jornada_programacion_id,
    cierre_forzado, cierre_operativo_at, corte_operativo_at, cierre_operativo_origen, updated_at
  ) VALUES (msid, mtid, manual_warehouse_id, 1, 'JORNADA', start_day, 'CERRADA_OPERATIVAMENTE', mpid,
    false, close_at, close_at, 'MANUAL', now());
  INSERT INTO public.turno_asignaciones(turno_sesion_id, usuario_id, retirado_at) VALUES (msid, manual_worker_id, NULL);
  INSERT INTO public.turno_tramos(id, turno_sesion_id, turno_id, usuario_id, estado, inicio_at, fin_at)
  VALUES (mtrid, msid, mtid, manual_worker_id, 'COMPLETADO',
    (start_day + time '07:00') AT TIME ZONE 'America/Havana', close_at);
  INSERT INTO public.turno_jornada_inventario_cortes(turno_sesion_id, tipo, estado)
  VALUES (msid, 'INICIAL', 'CONFIRMADO');
  refused := false;
  BEGIN
    PERFORM public.bc7_admin_ampliar_jornada(msid, old_end, retro_end, 'Manual close denied', gen_random_uuid());
  EXCEPTION WHEN OTHERS THEN refused := true;
  END;
  IF NOT refused THEN RAISE EXCEPTION 'Manual closure was changed'; END IF;

  INSERT INTO public.turnos(id, estado, estado_maestro, fecha, cierre_real, dias_turno, actualizado_en)
  VALUES (xid, 'ABIERTO', 'EN_CURSO', start_day, NULL, old_end - start_day + 1, now());
  INSERT INTO public.turno_jornada_programacion(
    id, turno_id, almacen_id, numero_dia, fecha, fecha_fin, trabaja, responsable_id,
    hora_fin_prevista, zona_horaria, estado, actualizado_en, actualizado_por
  ) VALUES (xpid, xid, final_warehouse_id, 1, start_day, old_end, true, final_worker_id,
    time '23:00', 'America/Havana', 'PROGRAMADA', now(), admin_id);
  INSERT INTO public.turno_sesiones(
    id, turno_id, almacen_id, numero_dia, bloque, fecha, estado, jornada_programacion_id,
    cierre_forzado, cierre_operativo_at, corte_operativo_at, cierre_operativo_origen, updated_at
  ) VALUES (xsid, xid, final_warehouse_id, 1, 'JORNADA', start_day, 'CERRADA_OPERATIVAMENTE', xpid,
    false, close_at, close_at, 'AUTO_HORA_FIN', now());
  INSERT INTO public.turno_asignaciones(turno_sesion_id, usuario_id, retirado_at) VALUES (xsid, final_worker_id, NULL);
  INSERT INTO public.turno_tramos(id, turno_sesion_id, turno_id, usuario_id, estado, inicio_at, fin_at)
  VALUES (xtrid, xsid, xid, final_worker_id, 'COMPLETADO',
    (start_day + time '07:00') AT TIME ZONE 'America/Havana', close_at);
  INSERT INTO public.turno_jornada_inventario_cortes(turno_sesion_id, tipo, estado)
  VALUES (xsid, 'INICIAL', 'CONFIRMADO'), (xsid, 'FINAL', 'CONFIRMADO');
  refused := false;
  BEGIN
    PERFORM public.bc7_admin_ampliar_jornada(xsid, old_end, retro_end, 'Final cut denied', gen_random_uuid());
  EXCEPTION WHEN OTHERS THEN refused := true;
  END;
  IF NOT refused THEN RAISE EXCEPTION 'Final inventory cut was bypassed'; END IF;

  PERFORM set_config('test.uid', worker_id::text, false);
  PERFORM set_config('test.admin', 'no', false);
  refused := false;
  BEGIN
    PERFORM public.bc7_admin_ampliar_jornada(msid, old_end, retro_end, 'Worker denied', gen_random_uuid());
  EXCEPTION WHEN insufficient_privilege THEN refused := true;
  END;
  IF NOT refused THEN RAISE EXCEPTION 'Non-admin extension was allowed'; END IF;
  IF has_function_privilege('anon', 'public.bc7_admin_ampliar_jornada(uuid,date,date,text,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Anonymous execution remains granted';
  END IF;
  RAISE NOTICE 'JORNADA_RETROACTIVE_EXTENSION_PASS: preservation, idempotency, one-shot, future reopen, manual/final/admin guards';
END;
$test$;
