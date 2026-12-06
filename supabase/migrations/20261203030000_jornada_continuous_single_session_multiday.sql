-- One continuous session for a multi-day Jornada with the same responsible.
-- Daily cash and operational tranches stay date-specific; inventory opens and closes once.
BEGIN;

CREATE OR REPLACE FUNCTION public.bc5_crear_jornada_unica(p_almacen_id uuid, p_fecha_inicio date, p_dias integer, p_programacion jsonb DEFAULT NULL::jsonb, p_observacion text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_cfg public.turno_jornada_configuracion; v_patron public.turno_jornada_patrones;
  v_patron_dia public.turno_jornada_patron_dias; v_item jsonb; v_row jsonb := '[]'::jsonb;
  v_dia integer; v_fecha date; v_offset integer; v_trabaja boolean; v_responsable uuid;
  v_patron_id uuid; v_turno public.turnos; v_programacion public.turno_jornada_programacion;
  v_sesion public.turno_sesiones; v_laborables integer := 0; v_descansos integer := 0;
  v_error text;
  v_blocks jsonb := '[]'::jsonb;
  v_block jsonb;
  v_can_extend boolean;
BEGIN
  IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() THEN
    RAISE EXCEPTION 'Solo ADMIN autenticado puede crear una jornada programada.'
      USING ERRCODE = '42501';
  END IF;
  IF p_fecha_inicio IS NULL OR p_dias IS NULL OR p_dias NOT BETWEEN 2 AND 31 THEN
    RAISE EXCEPTION 'La programación debe abarcar entre 2 y 31 días.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.almacenes WHERE id=p_almacen_id AND activo=true) THEN
    RAISE EXCEPTION 'Almacén inexistente o inactivo.' USING ERRCODE = '23503';
  END IF;
  INSERT INTO public.turno_jornada_configuracion (almacen_id)
  VALUES (p_almacen_id) ON CONFLICT (almacen_id) DO NOTHING;
  SELECT * INTO v_cfg FROM public.turno_jornada_configuracion WHERE almacen_id=p_almacen_id;
  IF p_fecha_inicio < (now() AT TIME ZONE v_cfg.zona_horaria)::date THEN
    RAISE EXCEPTION 'No se admiten jornadas retroactivas; use una corrección auditada.'
      USING ERRCODE = '22023';
  END IF;
  IF p_programacion IS NULL THEN
    SELECT * INTO v_patron FROM public.turno_jornada_patrones
    WHERE almacen_id=p_almacen_id AND activo;
    IF NOT FOUND THEN RAISE EXCEPTION 'No existe patrón activo ni programación explícita.'
      USING ERRCODE = 'P0002'; END IF;
    v_patron_id := v_patron.id;
  ELSE
    IF jsonb_typeof(p_programacion) <> 'array' OR jsonb_array_length(p_programacion) <> p_dias THEN
      RAISE EXCEPTION 'La programación explícita debe tener una entrada por día.' USING ERRCODE = '22023';
    END IF;
    SELECT count(DISTINCT (x.value->>'numero_dia')::integer)
      INTO v_laborables FROM jsonb_array_elements(p_programacion) AS x(value);
    IF v_laborables <> p_dias THEN
      RAISE EXCEPTION 'Debe existir exactamente una entrada por cada día de 1 a N.' USING ERRCODE = '22023';
    END IF;
    v_laborables := 0;
    v_patron_id := NULL;
  END IF;

  FOR v_dia IN 1..p_dias LOOP
    v_fecha := p_fecha_inicio + (v_dia-1);
    IF p_programacion IS NULL THEN
      v_offset := (((v_fecha-v_patron.fecha_ancla) % v_patron.largo_ciclo)
                   + v_patron.largo_ciclo) % v_patron.largo_ciclo + 1;
      SELECT * INTO v_patron_dia FROM public.turno_jornada_patron_dias
      WHERE patron_id=v_patron.id AND numero_dia=v_offset;
      IF NOT FOUND THEN RAISE EXCEPTION 'Patrón incompleto en día %.',v_offset USING ERRCODE = '23514'; END IF;
      v_trabaja := v_patron_dia.trabaja; v_responsable := v_patron_dia.responsable_id;
    ELSE
      SELECT x.value INTO v_item FROM jsonb_array_elements(p_programacion) AS x(value)
      WHERE (x.value->>'numero_dia')::integer=v_dia;
      IF v_item IS NULL OR jsonb_typeof(v_item)<>'object'
         OR coalesce(v_item->>'trabaja','') NOT IN ('true','false') THEN
        RAISE EXCEPTION 'Entrada inválida para el día %.',v_dia USING ERRCODE = '22023';
      END IF;
      v_trabaja := (v_item->>'trabaja')::boolean;
      v_responsable := nullif(v_item->>'responsable_id','')::uuid;
    END IF;
    IF v_trabaja AND v_responsable IS NULL THEN
      RAISE EXCEPTION 'Día % laborable requiere responsable explícito.',v_dia USING ERRCODE = '22023';
    END IF;
    IF NOT v_trabaja AND v_responsable IS NOT NULL THEN
      RAISE EXCEPTION 'Día % de descanso no puede tener responsable.',v_dia USING ERRCODE = '22023';
    END IF;
    IF v_trabaja AND NOT public.bc5_jornada_responsable_elegible(v_responsable) THEN
      RAISE EXCEPTION 'Responsable no elegible para el día %.',v_dia USING ERRCODE = '42501';
    END IF;
    IF EXISTS (SELECT 1 FROM public.turno_jornada_programacion p
      WHERE p.almacen_id=p_almacen_id AND p.fecha=v_fecha AND p.estado IN ('PROGRAMADA','DESCANSO')) THEN
      RAISE EXCEPTION 'Ya existe programación para el almacén en %.',v_fecha USING ERRCODE = '23505';
    END IF;
    IF v_trabaja AND EXISTS (
      SELECT 1 FROM public.turno_sesiones s
      JOIN public.turno_asignaciones a ON a.turno_sesion_id=s.id
      JOIN public.turnos t ON t.id=s.turno_id
      WHERE s.fecha=v_fecha AND s.jornada_programacion_id IS NULL
        AND s.estado NOT IN ('COMPLETADA','CANCELADA') AND a.usuario_id=v_responsable
        AND a.retirado_at IS NULL AND COALESCE(t.estado_maestro,t.estado) NOT IN ('CERRADO','CANCELADO')) THEN
      RAISE EXCEPTION 'El responsable tiene una asignación legacy pendiente en %.',v_fecha USING ERRCODE = '23505';
    END IF;
    v_row := v_row || jsonb_build_array(jsonb_build_object(
      'numero_dia',v_dia,'fecha',v_fecha,'fecha_fin',v_fecha,'trabaja',v_trabaja,
      'responsable_id',v_responsable,'estado',CASE WHEN v_trabaja THEN 'PROGRAMADA' ELSE 'DESCANSO' END,
      'hora_inicio_prevista',v_cfg.hora_inicio,'hora_fin_prevista',v_cfg.hora_fin,
      'zona_horaria',v_cfg.zona_horaria,'patron_id',v_patron_id));
  END LOOP;

  -- Consolidate consecutive work dates only when the same responsible person
  -- has the same hours and timezone throughout the uninterrupted period.
  FOR v_item IN
    SELECT value FROM jsonb_array_elements(v_row) AS x(value)
    ORDER BY (value->>'numero_dia')::integer
  LOOP
    v_can_extend := v_block IS NOT NULL
      AND coalesce(v_block->>'trabaja','false')='true'
      AND coalesce(v_item->>'trabaja','false')='true'
      AND v_block->>'responsable_id'=v_item->>'responsable_id'
      AND v_block->>'hora_inicio_prevista'=v_item->>'hora_inicio_prevista'
      AND v_block->>'hora_fin_prevista'=v_item->>'hora_fin_prevista'
      AND v_block->>'zona_horaria'=v_item->>'zona_horaria'
      AND v_block->>'patron_id' IS NOT DISTINCT FROM v_item->>'patron_id'
      AND (v_block->>'fecha_fin')::date + 1 = (v_item->>'fecha')::date;

    IF v_can_extend THEN
      v_block:=jsonb_set(v_block,'{fecha_fin}',to_jsonb((v_item->>'fecha')::date),true);
    ELSE
      IF v_block IS NOT NULL THEN
        v_blocks:=v_blocks||jsonb_build_array(v_block);
      END IF;
      v_block:=v_item;
    END IF;
  END LOOP;
  IF v_block IS NOT NULL THEN
    v_blocks:=v_blocks||jsonb_build_array(v_block);
  END IF;

  -- Administrative review of a completed master Turn is independent from the next schedule.
  -- Date/responsible conflicts and the active-session unique index remain enforced.
  BEGIN
    INSERT INTO public.turnos
      (usuario_id,usuario_nombre,almacen_id,fecha,estado,creado_por,created_by,estado_maestro,dias_turno)
    VALUES (auth.uid(),NULL,p_almacen_id,p_fecha_inicio,'PROGRAMADO',auth.uid(),auth.uid(),'PROGRAMADO',p_dias)
    RETURNING * INTO v_turno;
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_error = MESSAGE_TEXT;
    RAISE EXCEPTION '%', v_error USING ERRCODE = '23505';
  END;

  FOR v_item IN
    SELECT value FROM jsonb_array_elements(v_blocks) AS x(value)
    ORDER BY (value->>'numero_dia')::integer
  LOOP
    INSERT INTO public.turno_jornada_programacion
      (turno_id,almacen_id,numero_dia,fecha,fecha_fin,trabaja,responsable_id,
       hora_inicio_prevista,hora_fin_prevista,zona_horaria,patron_id,estado,motivo_ajuste,
       creado_por,actualizado_por)
    VALUES (v_turno.id,p_almacen_id,(v_item->>'numero_dia')::integer,(v_item->>'fecha')::date,
       nullif((v_item->>'fecha_fin')::date,(v_item->>'fecha')::date),
       (v_item->>'trabaja')::boolean,nullif(v_item->>'responsable_id','')::uuid,
       (v_item->>'hora_inicio_prevista')::time,(v_item->>'hora_fin_prevista')::time,
       v_item->>'zona_horaria',nullif(v_item->>'patron_id','')::uuid,v_item->>'estado',
       nullif(trim(p_observacion),''),auth.uid(),auth.uid())
    RETURNING * INTO v_programacion;
    IF v_programacion.trabaja THEN
      INSERT INTO public.turno_sesiones
        (turno_id,almacen_id,numero_dia,bloque,fecha,estado,jornada_programacion_id)
      VALUES (v_turno.id,p_almacen_id,v_programacion.numero_dia,'JORNADA',
        v_programacion.fecha,'PROGRAMADA',v_programacion.id)
      RETURNING * INTO v_sesion;
      INSERT INTO public.turno_asignaciones
        (turno_sesion_id,turno_id,usuario_id,asignado_por)
      VALUES (v_sesion.id,v_turno.id,v_programacion.responsable_id,auth.uid());
      v_laborables := v_laborables + (coalesce(v_programacion.fecha_fin,v_programacion.fecha)-v_programacion.fecha+1);
    ELSE v_descansos := v_descansos + (coalesce(v_programacion.fecha_fin,v_programacion.fecha)-v_programacion.fecha+1);
    END IF;
    INSERT INTO public.turno_jornada_eventos
      (almacen_id,programacion_id,patron_id,actor_user_id,tipo,motivo,estado_despues)
    VALUES (p_almacen_id,v_programacion.id,v_patron_id,auth.uid(),
      CASE WHEN v_programacion.trabaja THEN 'JORNADA_PROGRAMADA' ELSE 'DESCANSO_PROGRAMADO' END,
      coalesce(nullif(trim(p_observacion),''),'Programación creada por ADMIN'),
      to_jsonb(v_programacion));
  END LOOP;
  INSERT INTO public.turno_eventos (turno_id,actor_user_id,tipo,payload)
  VALUES (v_turno.id,auth.uid(),'JORNADA_UNICA_CREADA',jsonb_build_object(
    'modelo','JORNADA','hora_inicio',v_cfg.hora_inicio,'hora_fin',v_cfg.hora_fin,
    'zona_horaria',v_cfg.zona_horaria,'dias_total',p_dias,'dias_laborables',v_laborables,
    'dias_descanso',v_descansos,'patron_id',v_patron_id,'observacion',p_observacion));
  RETURN jsonb_build_object('turno_id',v_turno.id,'almacen_id',p_almacen_id,
    'fecha_inicio',p_fecha_inicio,'dias_total',p_dias,'dias_laborables',v_laborables,
    'dias_descanso',v_descansos,'hora_inicio',v_cfg.hora_inicio,'hora_fin',v_cfg.hora_fin,
    'zona_horaria',v_cfg.zona_horaria,'estado','PROGRAMADO');
END;
$function$;


CREATE OR REPLACE FUNCTION public.bc5_reprogramar_periodo_jornada(p_turno_id uuid, p_fecha_inicio date, p_motivo text, p_idempotency_key uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_turno public.turnos;
  v_cfg public.turno_jornada_configuracion;
  v_payload jsonb;
  v_existing_payload jsonb;
  v_existing_result jsonb;
  v_local_today date;
  v_delta integer;
  v_days integer;
  v_min_day integer;
  v_max_day integer;
  v_end_date date;
  v_row public.turno_jornada_programacion;
  v_updated public.turno_jornada_programacion;
  v_session_id uuid;
  v_session_state text;
  v_rows_moved integer := 0;
  v_coverage_total integer := 0;
  v_coverage_start date;
  v_coverage_end date;
  v_before jsonb;
  v_after jsonb;
  v_result jsonb;
BEGIN
  IF v_uid IS NULL OR NOT public.bc_actor_is_admin() THEN
    RAISE EXCEPTION 'Solo ADMIN autenticado puede mover el período de una Jornada.'
      USING ERRCODE = '42501';
  END IF;
  IF p_turno_id IS NULL OR p_fecha_inicio IS NULL
     OR p_idempotency_key IS NULL
     OR nullif(btrim(coalesce(p_motivo,'')),'') IS NULL
     OR length(p_motivo) > 1000 THEN
    RAISE EXCEPTION 'Turno, nueva fecha, motivo y llave de idempotencia son obligatorios; el motivo admite hasta 1000 caracteres.'
      USING ERRCODE = '22023';
  END IF;

  v_payload := jsonb_build_object(
    'turno_id',p_turno_id,
    'fecha_inicio',p_fecha_inicio,
    'motivo',btrim(p_motivo)
  );

  -- Serialize a retry using the same actor/key before touching any Jornada row.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'bc5-period-reschedule:' || v_uid::text || ':' || p_idempotency_key::text, 0
  ));

  SELECT payload,resultado
    INTO v_existing_payload,v_existing_result
  FROM public.turno_jornada_reprogramacion_idempotencia
  WHERE actor_user_id=v_uid AND idempotency_key=p_idempotency_key
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing_payload IS DISTINCT FROM v_payload THEN
      RAISE EXCEPTION 'La llave de idempotencia ya fue utilizada con otra operación.'
        USING ERRCODE = '22023';
    END IF;
    RETURN v_existing_result || jsonb_build_object('idempotente',true);
  END IF;

  SELECT * INTO v_turno
  FROM public.turnos
  WHERE id=p_turno_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Turno no encontrado.' USING ERRCODE = 'P0002';
  END IF;

  -- Match the lock order of normal Jornada start (session -> programming -> master).
  -- NOWAIT deliberately converts concurrent opens/edits into a safe retry, rather
  -- than allowing a deadlock or moving dates while a session is being opened.
  BEGIN
    PERFORM s.id
    FROM public.turno_sesiones s
    WHERE s.turno_id=p_turno_id
    ORDER BY s.numero_dia,s.id
    FOR UPDATE NOWAIT;

    PERFORM p.id
    FROM public.turno_jornada_programacion p
    WHERE p.turno_id=p_turno_id
    ORDER BY p.numero_dia,p.id
    FOR UPDATE NOWAIT;

    SELECT * INTO v_turno
    FROM public.turnos
    WHERE id=p_turno_id
    FOR UPDATE NOWAIT;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Turno no encontrado.' USING ERRCODE = 'P0002';
    END IF;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'La Jornada se está abriendo o editando en este momento. No se movió ninguna fecha; vuelve a intentarlo.'
      USING ERRCODE = '55P03';
  END;

  IF coalesce(v_turno.estado_maestro,v_turno.estado) NOT IN ('PROGRAMADO','PENDIENTE') THEN
    RAISE EXCEPTION 'Solo se puede mover un período que todavía no ha comenzado.'
      USING ERRCODE = '23514';
  END IF;
  IF v_turno.dias_turno IS NULL OR v_turno.dias_turno NOT BETWEEN 1 AND 31 THEN
    RAISE EXCEPTION 'El Turno no tiene una duración válida para reprogramar.'
      USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.turno_sesiones s
    WHERE s.turno_id=p_turno_id
      AND (s.bloque <> 'JORNADA' OR s.jornada_programacion_id IS NULL)
  ) THEN
    RAISE EXCEPTION 'El Turno contiene sesiones del modelo anterior; no se puede mover como Jornada única.'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_cfg
  FROM public.turno_jornada_configuracion
  WHERE almacen_id=v_turno.almacen_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No existe configuración horaria para el almacén de esta Jornada.'
      USING ERRCODE = 'P0002';
  END IF;
  v_local_today := (now() AT TIME ZONE v_cfg.zona_horaria)::date;
  IF p_fecha_inicio < v_local_today THEN
    RAISE EXCEPTION 'No se admiten fechas de inicio pasadas. Usa una corrección retroactiva auditada.'
      USING ERRCODE = '22023';
  END IF;
  v_delta := p_fecha_inicio - v_turno.fecha;
  IF v_delta = 0 THEN
    RAISE EXCEPTION 'El período ya comienza en esa fecha; no hay nada que mover.'
      USING ERRCODE = '22023';
  END IF;

  v_end_date:=v_turno.fecha+(v_turno.dias_turno-1);
  SELECT count(DISTINCT covered.day_value)::integer,
         count(*)::integer,
         min(covered.day_value),
         max(covered.day_value)
    INTO v_days,v_coverage_total,v_coverage_start,v_coverage_end
  FROM (
    SELECT day_series.day_value::date AS day_value
    FROM public.turno_jornada_programacion p
    CROSS JOIN LATERAL generate_series(
      p.fecha::timestamp,
      coalesce(p.fecha_fin,p.fecha)::timestamp,
      interval '1 day'
    ) AS day_series(day_value)
    WHERE p.turno_id=p_turno_id AND p.estado IN ('PROGRAMADA','DESCANSO')
  ) covered;
  IF v_days<>v_turno.dias_turno
     OR v_coverage_total<>v_days
     OR v_coverage_start<>v_turno.fecha
     OR v_coverage_end<>v_end_date THEN
    RAISE EXCEPTION 'La programación no cubre exactamente una vez cada fecha del Turno; no se puede reprogramar.'
      USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM public.turno_jornada_programacion p
    WHERE p.turno_id=p_turno_id
      AND (
        p.almacen_id IS DISTINCT FROM v_turno.almacen_id
        OR p.fecha IS DISTINCT FROM v_turno.fecha + (p.numero_dia - 1)
        OR coalesce(p.fecha_fin,p.fecha)<p.fecha
        OR coalesce(p.fecha_fin,p.fecha)>v_end_date
        OR p.estado='CANCELADA'
        OR (p.trabaja AND (p.estado<>'PROGRAMADA' OR p.responsable_id IS NULL))
        OR (NOT p.trabaja AND (p.estado<>'DESCANSO' OR p.responsable_id IS NOT NULL))
      )
  ) THEN
    RAISE EXCEPTION 'La programación contiene un rango consolidado, fechas, estados o responsables inconsistentes; corrígela antes de mover el período.'
      USING ERRCODE = '23514';
  END IF;

  -- A working day must have one matching not-yet-started Jornada session.
  -- A rest day may have no session or a CANCELADA child kept as history.
  IF EXISTS (
    SELECT 1
    FROM public.turno_jornada_programacion p
    LEFT JOIN public.turno_sesiones s
      ON s.jornada_programacion_id=p.id AND s.turno_id=p.turno_id
    WHERE p.turno_id=p_turno_id
      AND (
        (p.trabaja AND (
          s.id IS NULL OR s.almacen_id IS DISTINCT FROM p.almacen_id
          OR s.numero_dia IS DISTINCT FROM p.numero_dia
          OR s.fecha IS DISTINCT FROM p.fecha
          OR s.bloque<>'JORNADA'
          OR s.estado NOT IN ('PENDIENTE','PROGRAMADA')
        ))
        OR
        (NOT p.trabaja AND s.id IS NOT NULL AND (
          s.bloque<>'JORNADA' OR s.estado<>'CANCELADA'
        ))
      )
  ) THEN
    RAISE EXCEPTION 'Una sesión no coincide con su día programado o ya cambió de estado. El período no se puede mover.'
      USING ERRCODE = '23514';
  END IF;

  -- Any trace of actual work or a physical/financial action makes the period immutable.
  IF EXISTS (
    SELECT 1
    FROM public.turno_sesiones s
    WHERE s.turno_id=p_turno_id
      AND (
        EXISTS (SELECT 1 FROM public.turno_tramos t WHERE t.turno_sesion_id=s.id)
        OR EXISTS (SELECT 1 FROM public.turno_jornada_inventario_cortes c WHERE c.turno_sesion_id=s.id)
        OR EXISTS (SELECT 1 FROM public.turno_declaraciones d WHERE d.turno_sesion_id=s.id)
        OR EXISTS (SELECT 1 FROM public.turno_eventos e WHERE e.turno_sesion_id=s.id)
      )
  ) THEN
    RAISE EXCEPTION 'El período ya tiene actividad, inventario o registros financieros; no se pueden mover sus fechas.'
      USING ERRCODE = '23514';
  END IF;

  -- Descending for a forward move and ascending for a backward move. This
  -- vacates overlapping source dates before the partial unique indexes are hit.
  IF v_delta > 0 THEN
    FOR v_row IN
      SELECT * FROM public.turno_jornada_programacion
      WHERE turno_id=p_turno_id
      ORDER BY fecha DESC,numero_dia DESC
    LOOP
      v_before := to_jsonb(v_row);
      SELECT s.id,s.estado INTO v_session_id,v_session_state
      FROM public.turno_sesiones s
      WHERE s.jornada_programacion_id=v_row.id AND s.turno_id=p_turno_id
      ORDER BY s.id LIMIT 1;

      UPDATE public.turno_jornada_programacion
      SET fecha=fecha+v_delta,
          fecha_fin=CASE WHEN fecha_fin IS NULL THEN NULL ELSE fecha_fin+v_delta END,
          actualizado_por=v_uid,
          actualizado_en=now()
      WHERE id=v_row.id
      RETURNING * INTO v_updated;

      -- A cancelled child on a rest day is retained at its original date as
      -- historical evidence; the live schedule row is what moves on the board.
      IF v_row.trabaja THEN
        UPDATE public.turno_sesiones
        SET fecha=v_updated.fecha,updated_at=now()
        WHERE id=v_session_id;
      END IF;

      v_after := to_jsonb(v_updated) || jsonb_build_object(
        'sesion_id',v_session_id,
        'sesion_estado',v_session_state,
        'sesion_fecha_movida',v_row.trabaja
      );
      INSERT INTO public.turno_jornada_eventos
        (almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues)
      VALUES
        (v_updated.almacen_id,v_updated.id,v_uid,'JORNADA_PERIODO_REPROGRAMADO',
         btrim(p_motivo),
         v_before,
         v_after || jsonb_build_object(
           'fecha_inicio_anterior',v_turno.fecha,
           'fecha_inicio_nueva',p_fecha_inicio,
           'desplazamiento_dias',v_delta
         ));
      v_rows_moved := v_rows_moved + 1;
    END LOOP;
  ELSE
    FOR v_row IN
      SELECT * FROM public.turno_jornada_programacion
      WHERE turno_id=p_turno_id
      ORDER BY fecha ASC,numero_dia ASC
    LOOP
      v_before := to_jsonb(v_row);
      SELECT s.id,s.estado INTO v_session_id,v_session_state
      FROM public.turno_sesiones s
      WHERE s.jornada_programacion_id=v_row.id AND s.turno_id=p_turno_id
      ORDER BY s.id LIMIT 1;

      UPDATE public.turno_jornada_programacion
      SET fecha=fecha+v_delta,
          fecha_fin=CASE WHEN fecha_fin IS NULL THEN NULL ELSE fecha_fin+v_delta END,
          actualizado_por=v_uid,
          actualizado_en=now()
      WHERE id=v_row.id
      RETURNING * INTO v_updated;

      IF v_row.trabaja THEN
        UPDATE public.turno_sesiones
        SET fecha=v_updated.fecha,updated_at=now()
        WHERE id=v_session_id;
      END IF;

      v_after := to_jsonb(v_updated) || jsonb_build_object(
        'sesion_id',v_session_id,
        'sesion_estado',v_session_state,
        'sesion_fecha_movida',v_row.trabaja
      );
      INSERT INTO public.turno_jornada_eventos
        (almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues)
      VALUES
        (v_updated.almacen_id,v_updated.id,v_uid,'JORNADA_PERIODO_REPROGRAMADO',
         btrim(p_motivo),
         v_before,
         v_after || jsonb_build_object(
           'fecha_inicio_anterior',v_turno.fecha,
           'fecha_inicio_nueva',p_fecha_inicio,
           'desplazamiento_dias',v_delta
         ));
      v_rows_moved := v_rows_moved + 1;
    END LOOP;
  END IF;

  UPDATE public.turnos
  SET fecha=p_fecha_inicio,actualizado_en=now()
  WHERE id=p_turno_id;

  v_result := jsonb_build_object(
    'turno_id',p_turno_id,
    'fecha_inicio_anterior',v_turno.fecha,
    'fecha_inicio',p_fecha_inicio,
    'fecha_fin',v_end_date+v_delta,
    'dias_total',v_turno.dias_turno,
    'desplazamiento_dias',v_delta,
    'filas_movidas',v_rows_moved,
    'idempotente',false
  );

  INSERT INTO public.turno_jornada_reprogramacion_idempotencia
    (actor_user_id,idempotency_key,turno_id,payload,resultado)
  VALUES (v_uid,p_idempotency_key,p_turno_id,v_payload,v_result);

  RETURN v_result;
END;
$function$;


CREATE OR REPLACE FUNCTION public.bc5_mis_jornadas(p_fecha_inicio date, p_fecha_fin date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_result jsonb;
  v_is_admin boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Usuario no autenticado.' USING ERRCODE = '42501';
  END IF;
  IF p_fecha_inicio IS NULL OR p_fecha_fin IS NULL
     OR p_fecha_fin < p_fecha_inicio OR p_fecha_fin - p_fecha_inicio > 30 THEN
    RAISE EXCEPTION 'El rango de consulta debe contener entre 1 y 31 días.'
      USING ERRCODE = '22023';
  END IF;
  v_is_admin := public.bc_actor_is_admin();
  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id',p.id,'turno_id',p.turno_id,'almacen_id',p.almacen_id,
      'numero_dia',p.numero_dia,'fecha',p.fecha,'fecha_fin',coalesce(p.fecha_fin,p.fecha),'trabaja',p.trabaja,
      -- Workers never receive another person's user ID through this read RPC.
      'responsable_id',CASE WHEN v_is_admin OR p.responsable_id=auth.uid()
                            THEN p.responsable_id ELSE NULL END,
      'hora_inicio_prevista',p.hora_inicio_prevista,
      'hora_fin_prevista',p.hora_fin_prevista,'zona_horaria',p.zona_horaria,
      'patron_id',p.patron_id,'estado',p.estado,'motivo_ajuste',p.motivo_ajuste,
      'sesion_id',s.id,'sesion_estado',s.estado,
      'turno_estado',t.estado,'turno_estado_maestro',t.estado_maestro,
      'pago_estado',payroll.estado,'pago_pagado_en',payroll.pagado_en,
      'estado_visual',CASE
        WHEN s.estado='EN_CURSO' THEN 'LIVE'
        WHEN t.estado_maestro='CERRADO' AND payroll.pagado_en IS NOT NULL THEN 'PAGADO'
        WHEN t.estado_maestro='CERRADO' THEN 'PENDIENTE_PAGO'
        WHEN s.estado IN ('CERRADA_OPERATIVAMENTE','COMPLETADA','CERRADA','CERRADO') THEN 'PENDIENTE_CUADRE'
        ELSE 'PROGRAMADA'
      END,
      'es_responsable',p.responsable_id=auth.uid()
    ) ORDER BY p.fecha,p.numero_dia
  ),'[]'::jsonb)
  INTO v_result
  FROM public.turno_jornada_programacion p
  LEFT JOIN public.turno_sesiones s ON s.jornada_programacion_id=p.id
  LEFT JOIN public.turnos t ON t.id=p.turno_id
  LEFT JOIN LATERAL (
    SELECT ns.estado,ns.pagado_en
    FROM public.bc_nomina_salarios ns
    WHERE ns.turno_id=p.turno_id AND ns.usuario_id=p.responsable_id
    ORDER BY ns.creado_en DESC
    LIMIT 1
  ) payroll ON true
  WHERE p.fecha<=p_fecha_fin AND coalesce(p.fecha_fin,p.fecha)>=p_fecha_inicio
    AND p.estado<>'CANCELADA'
    AND (
      v_is_admin
      OR p.responsable_id=auth.uid()
      OR (
        p.patron_id IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM public.turno_jornada_patron_dias d
          WHERE d.patron_id=p.patron_id AND d.responsable_id=auth.uid()
        )
      )
    );
  RETURN v_result;
END;
$function$;


CREATE OR REPLACE FUNCTION public.bc7_admin_consolidar_jornada_multidia(
  p_turno_id uuid,
  p_sesion_canonica_id uuid,
  p_sesion_vacia_id uuid,
  p_motivo text,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid:=auth.uid();
  v_turn public.turnos;
  v_first public.turno_sesiones;
  v_second public.turno_sesiones;
  v_first_program public.turno_jornada_programacion;
  v_second_program public.turno_jornada_programacion;
  v_initial public.turno_jornada_inventario_cortes;
  v_delivery public.turno_jornada_inventario_entregas;
  v_first_tranche public.turno_tramos;
  v_second_tranche public.turno_tramos;
  v_start_at timestamptz;
  v_end_at timestamptz;
  v_now timestamptz:=clock_timestamp();
  v_reason text:=btrim(coalesce(p_motivo,''));
  v_payload jsonb;
  v_existing jsonb;
  v_result jsonb;
  v_has_reference boolean;
  v_ref record;
  v_initial_line_count integer;
  v_delivery_line_count integer;
  v_line_mismatch_count integer;
  v_assignments_before jsonb;
  v_first_tranche_count integer;
BEGIN
  IF v_uid IS NULL OR NOT public.bc_actor_is_admin() THEN
    RAISE EXCEPTION 'Solo ADMIN autenticado puede consolidar una Jornada ya iniciada.'
      USING ERRCODE='42501';
  END IF;
  IF p_turno_id IS NULL OR p_sesion_canonica_id IS NULL OR p_sesion_vacia_id IS NULL
     OR p_sesion_canonica_id=p_sesion_vacia_id
     OR p_idempotency_key IS NULL OR length(v_reason)<5 OR length(v_reason)>1000 THEN
    RAISE EXCEPTION 'Turno, dos sesiones distintas, motivo de 5–1000 caracteres y clave de idempotencia son obligatorios.'
      USING ERRCODE='22023';
  END IF;

  v_payload:=jsonb_build_object(
    'turno_id',p_turno_id,
    'sesion_canonica_id',p_sesion_canonica_id,
    'sesion_vacia_id',p_sesion_vacia_id,
    'motivo',v_reason
  );
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'bc7-jornada-consolidate:'||v_uid::text||':'||p_idempotency_key::text,0
  ));

  SELECT e.payload INTO v_existing
  FROM public.turno_eventos e
  WHERE e.actor_user_id=v_uid
    AND e.tipo='JORNADA_MULTIDIA_CONSOLIDADA_ADMIN'
    AND e.payload->>'idempotency_key'=p_idempotency_key::text
  ORDER BY e.created_at DESC LIMIT 1
  FOR UPDATE;
  IF FOUND THEN
    IF v_existing->'request' IS DISTINCT FROM v_payload THEN
      RAISE EXCEPTION 'La clave de idempotencia ya se usó para otra consolidación.'
        USING ERRCODE='23505';
    END IF;
    RETURN coalesce(v_existing->'result','{}'::jsonb)||jsonb_build_object('idempotente',true);
  END IF;

  SELECT * INTO v_turn FROM public.turnos WHERE id=p_turno_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Turno maestro no encontrado.' USING ERRCODE='23503';
  END IF;

  -- Keep the session -> programming -> parent-turn lock order used by the
  -- ordinary start/reprogramming RPCs. A concurrent transition fails closed.
  BEGIN
    PERFORM s.id FROM public.turno_sesiones s
    WHERE s.id=ANY(ARRAY[p_sesion_canonica_id,p_sesion_vacia_id])
    ORDER BY s.id FOR UPDATE NOWAIT;

    PERFORM p.id FROM public.turno_jornada_programacion p
    WHERE p.turno_id=p_turno_id
    ORDER BY p.numero_dia,p.id FOR UPDATE NOWAIT;

    SELECT * INTO v_turn FROM public.turnos WHERE id=p_turno_id FOR UPDATE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'La Jornada se está abriendo o editando. No se cambió ningún registro; vuelve a intentarlo.'
      USING ERRCODE='55P03';
  END;

  IF v_turn.id IS NULL OR v_turn.dias_turno<>2
     OR v_turn.estado<>'ABIERTO'
     OR coalesce(v_turn.estado_maestro,v_turn.estado)<>'EN_CURSO'
     OR v_turn.almacen_id IS NULL THEN
    RAISE EXCEPTION 'La consolidación solo aplica a un Turno maestro de dos días que permanece abierto.'
      USING ERRCODE='23514';
  END IF;

  SELECT * INTO v_first FROM public.turno_sesiones
  WHERE id=p_sesion_canonica_id AND turno_id=p_turno_id;
  SELECT * INTO v_second FROM public.turno_sesiones
  WHERE id=p_sesion_vacia_id AND turno_id=p_turno_id;
  IF v_first.id IS NULL OR v_second.id IS NULL THEN
    RAISE EXCEPTION 'Las dos sesiones deben pertenecer al mismo Turno maestro.'
      USING ERRCODE='23503';
  END IF;
  SELECT * INTO v_first_program FROM public.turno_jornada_programacion
  WHERE id=v_first.jornada_programacion_id AND turno_id=p_turno_id;
  SELECT * INTO v_second_program FROM public.turno_jornada_programacion
  WHERE id=v_second.jornada_programacion_id AND turno_id=p_turno_id;

  IF v_first_program.id IS NULL OR v_second_program.id IS NULL
     OR v_first.bloque<>'JORNADA' OR v_second.bloque<>'JORNADA'
     OR v_first.numero_dia<>1 OR v_second.numero_dia<>2
     OR v_first_program.numero_dia<>1 OR v_second_program.numero_dia<>2
     OR v_turn.fecha IS DISTINCT FROM v_first.fecha
     OR v_first.fecha IS DISTINCT FROM v_first_program.fecha
     OR v_second.fecha IS DISTINCT FROM v_first.fecha+1
     OR v_second_program.fecha IS DISTINCT FROM v_second.fecha
     OR v_first_program.trabaja IS DISTINCT FROM true
     OR v_second_program.trabaja IS DISTINCT FROM true
     OR v_first_program.estado<>'PROGRAMADA'
     OR v_second_program.estado<>'PROGRAMADA'
     OR v_first_program.responsable_id IS DISTINCT FROM v_second_program.responsable_id
     OR v_first_program.hora_inicio_prevista IS DISTINCT FROM v_second_program.hora_inicio_prevista
     OR v_first_program.hora_fin_prevista IS DISTINCT FROM v_second_program.hora_fin_prevista
     OR v_first_program.zona_horaria IS DISTINCT FROM v_second_program.zona_horaria
     OR v_first_program.salario_porcentaje IS DISTINCT FROM v_second_program.salario_porcentaje
     OR v_first.almacen_id IS DISTINCT FROM v_second.almacen_id
     OR v_first_program.almacen_id IS DISTINCT FROM v_second_program.almacen_id
     OR v_first_program.almacen_id IS DISTINCT FROM v_first.almacen_id
     OR (v_first_program.fecha_fin IS NOT NULL AND v_first_program.fecha_fin<>v_first_program.fecha)
     OR (v_second_program.fecha_fin IS NOT NULL AND v_second_program.fecha_fin<>v_second_program.fecha) THEN
    RAISE EXCEPTION 'Las dos sesiones no son días consecutivos con la misma responsable, horario, almacén y condiciones de jornada.'
      USING ERRCODE='23514';
  END IF;

  IF v_first.estado<>'CERRADA_OPERATIVAMENTE'
     OR v_first.cierre_operativo_origen<>'AUTO_HORA_FIN'
     OR v_first.corte_operativo_at IS DISTINCT FROM
        ((v_first_program.fecha+v_first_program.hora_fin_prevista)
          AT TIME ZONE coalesce(nullif(v_first_program.zona_horaria,''),'America/Havana'))
     OR v_second.estado<>'PROGRAMADA'
     OR v_second.corte_operativo_at IS NOT NULL
     OR v_second.cierre_operativo_at IS NOT NULL THEN
    RAISE EXCEPTION 'El día 1 debe conservar su cierre automático horario y el día 2 debe seguir vacío y programado.'
      USING ERRCODE='23514';
  END IF;

  SELECT * INTO v_initial
  FROM public.turno_jornada_inventario_cortes
  WHERE turno_sesion_id=v_first.id AND tipo='INICIAL' AND estado='CONFIRMADO';
  IF NOT FOUND OR (
    SELECT count(*) FROM public.turno_jornada_inventario_cortes
    WHERE turno_sesion_id=v_first.id
  )<>1 OR EXISTS (
    SELECT 1 FROM public.turno_jornada_inventario_cortes
    WHERE turno_sesion_id=v_second.id
  ) THEN
    RAISE EXCEPTION 'La sesión canónica debe tener exactamente un inventario INICIAL confirmado; el segundo día no puede tener cortes.'
      USING ERRCODE='23514';
  END IF;

  SELECT * INTO v_delivery
  FROM public.turno_jornada_inventario_entregas
  WHERE destino_sesion_id=v_first.id AND estado='ACEPTADA'
  ORDER BY creado_en DESC LIMIT 1;
  IF NOT FOUND OR v_delivery.turno_id IS DISTINCT FROM p_turno_id
     OR v_delivery.fecha_destino IS DISTINCT FROM v_first.fecha
     OR v_delivery.origen_corte_id IS DISTINCT FROM v_initial.origen_corte_id
     OR v_delivery.origen_corte_id IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM public.turno_jornada_inventario_cortes source_cut
       WHERE source_cut.id=v_delivery.origen_corte_id
         AND source_cut.turno_sesion_id=v_delivery.origen_sesion_id
         AND source_cut.tipo='FINAL' AND source_cut.estado='CONFIRMADO'
     ) THEN
    RAISE EXCEPTION 'La recepción aceptada del inventario inicial no coincide con el corte FINAL de origen.'
      USING ERRCODE='23514';
  END IF;

  SELECT count(*) INTO v_initial_line_count
  FROM public.turno_jornada_inventario_lineas
  WHERE corte_id=v_initial.id;
  SELECT count(*) INTO v_delivery_line_count
  FROM public.turno_jornada_inventario_entrega_lineas
  WHERE entrega_id=v_delivery.id
    AND cantidad_efectiva IS NOT NULL;
  SELECT count(*)::integer INTO v_line_mismatch_count
  FROM public.turno_jornada_inventario_lineas il
  LEFT JOIN public.turno_jornada_inventario_entrega_lineas dl
    ON dl.entrega_id=v_delivery.id AND dl.producto_id=il.producto_id
  WHERE il.corte_id=v_initial.id
    AND (dl.id IS NULL OR dl.cantidad_efectiva IS DISTINCT FROM il.cantidad_contada);

  IF v_initial_line_count=0
     OR v_delivery_line_count<>v_initial_line_count
     OR v_line_mismatch_count<>0
     OR EXISTS (
       SELECT 1 FROM public.turno_jornada_inventario_entrega_lineas dl
       WHERE dl.entrega_id=v_delivery.id
         AND NOT EXISTS (
           SELECT 1 FROM public.turno_jornada_inventario_lineas il
           WHERE il.corte_id=v_initial.id AND il.producto_id=dl.producto_id
         )
     ) THEN
    RAISE EXCEPTION 'El inventario inicial no coincide exactamente con la recepción aceptada (iniciales %, líneas efectivas %, diferencias %). No se consolidó la Jornada.',
      v_initial_line_count,v_delivery_line_count,v_line_mismatch_count
      USING ERRCODE='23514';
  END IF;

  SELECT * INTO v_first_tranche
  FROM public.turno_tramos
  WHERE turno_sesion_id=v_first.id
    AND estado='COMPLETADO'
    AND fin_at=v_first.corte_operativo_at
  ORDER BY inicio_at DESC,created_at DESC
  LIMIT 1 FOR UPDATE;
  SELECT count(*) INTO v_first_tranche_count
  FROM public.turno_tramos WHERE turno_sesion_id=v_first.id;
  IF v_first_tranche.id IS NULL OR v_first_tranche_count<>1
     OR v_first_tranche.usuario_id IS DISTINCT FROM v_first_program.responsable_id
     OR v_first_tranche.inicio_at IS DISTINCT FROM
       ((v_first_program.fecha+v_first_program.hora_inicio_prevista)
         AT TIME ZONE coalesce(nullif(v_first_program.zona_horaria,''),'America/Havana'))
     OR EXISTS (SELECT 1 FROM public.turno_tramos
       WHERE turno_sesion_id=v_second.id) THEN
    RAISE EXCEPTION 'El día 1 debe conservar un único tramo programado ya completado y el día 2 no puede tener tramos previos.'
      USING ERRCODE='23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.turno_asignaciones a
    WHERE a.turno_sesion_id=v_first.id
      AND a.usuario_id=v_first_program.responsable_id AND a.retirado_at IS NULL
  ) OR NOT EXISTS (
    SELECT 1 FROM public.turno_asignaciones a
    WHERE a.turno_sesion_id=v_second.id
      AND a.usuario_id=v_second_program.responsable_id AND a.retirado_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Ambas sesiones deben conservar la misma responsable asignada.'
      USING ERRCODE='23514';
  END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY a.asignado_at,a.id),'[]'::jsonb)
  INTO v_assignments_before
  FROM public.turno_asignaciones a WHERE a.turno_sesion_id=v_second.id;

  -- Fail closed if the second daily session already has any operational rows.
  -- Include both modern turno_sesion_id and legacy sesion_id references.
  FOR v_ref IN
    SELECT c.table_name,c.column_name
    FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_schema=c.table_schema AND t.table_name=c.table_name
    WHERE c.table_schema='public' AND t.table_type='BASE TABLE'
      AND c.data_type='uuid'
      AND c.column_name IN ('turno_sesion_id','sesion_id','origen_sesion_id','destino_sesion_id')
      AND c.table_name NOT IN ('turno_asignaciones','turnos')
    ORDER BY c.table_name,c.column_name
  LOOP
    EXECUTE format('SELECT EXISTS(SELECT 1 FROM public.%I WHERE %I=$1)',
      v_ref.table_name,v_ref.column_name)
      INTO v_has_reference USING v_second.id;
    IF v_has_reference THEN
      RAISE EXCEPTION 'La sesión del día 2 ya tiene actividad o referencias en %. No se movió ni canceló ningún registro.',v_ref.table_name
        USING ERRCODE='23514';
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM public.turno_tramos tr
    WHERE tr.usuario_id=v_first_program.responsable_id AND tr.estado='ACTIVO'
  ) THEN
    RAISE EXCEPTION 'La responsable tiene otro tramo activo; la consolidación se detuvo.'
      USING ERRCODE='23514';
  END IF;

  v_start_at:=(v_second_program.fecha+v_second_program.hora_inicio_prevista)
    AT TIME ZONE coalesce(nullif(v_second_program.zona_horaria,''),'America/Havana');
  v_end_at:=(v_second_program.fecha+v_second_program.hora_fin_prevista)
    AT TIME ZONE coalesce(nullif(v_second_program.zona_horaria,''),'America/Havana');
  IF v_start_at<=v_first.corte_operativo_at OR v_end_at>v_now THEN
    RAISE EXCEPTION 'El tramo reconstruido del día 2 debe ser posterior al día 1 y pertenecer a un horario que ya terminó.'
      USING ERRCODE='23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.turno_jornada_entregas_diarias e
    WHERE e.turno_sesion_id=v_first.id
      AND e.fecha=v_first_program.fecha
      AND e.estado='APROBADA' AND e.monto_aprobado IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'El efectivo aprobado del día 1 debe conservarse dentro de la sesión canónica antes de consolidar.'
      USING ERRCODE='23514';
  END IF;

  UPDATE public.turno_jornada_programacion
  SET estado='CANCELADA',
      motivo_ajuste=concat_ws(E'\n',nullif(motivo_ajuste,''),'Archivada por consolidación auditada dentro de la jornada continua.'),
      actualizado_por=v_uid,actualizado_en=v_now
  WHERE id=v_second_program.id AND estado='PROGRAMADA';

  UPDATE public.turno_sesiones
  SET estado='CANCELADA',updated_at=v_now
  WHERE id=v_second.id AND estado='PROGRAMADA';

  UPDATE public.turno_asignaciones
  SET retirado_at=v_now,
      motivo=concat_ws(' · ',nullif(motivo,''),'Retirada: sesión diaria archivada al consolidar la jornada.')
  WHERE turno_sesion_id=v_second.id AND retirado_at IS NULL;

  UPDATE public.turno_jornada_programacion
  SET fecha_fin=v_second_program.fecha,
      motivo_ajuste=concat_ws(E'\n',nullif(motivo_ajuste,''),'Período continuo consolidado hasta '||v_second_program.fecha::text||': '||v_reason),
      actualizado_por=v_uid,actualizado_en=v_now
  WHERE id=v_first_program.id;

  INSERT INTO public.turno_tramos(
    turno_sesion_id,turno_id,usuario_id,tipo,estado,inicio_at,fin_at
  ) VALUES (
    v_first.id,v_first.turno_id,v_first_program.responsable_id,'NORMAL','COMPLETADO',
    v_start_at,v_end_at
  ) RETURNING * INTO v_second_tranche;

  UPDATE public.turno_sesiones
  SET corte_operativo_at=v_end_at,updated_at=v_now
  WHERE id=v_first.id;

  v_result:=jsonb_build_object(
    'ok',true,'turno_id',v_turn.id,
    'sesion_canonica_id',v_first.id,'sesion_archivada_id',v_second.id,
    'programacion_canonica_id',v_first_program.id,
    'programacion_archivada_id',v_second_program.id,
    'corte_inicial_id',v_initial.id,'entrega_inicial_id',v_delivery.id,
    'tramo_dia_1_id',v_first_tranche.id,'tramo_dia_2_id',v_second_tranche.id,
    'fecha_inicio',v_first_program.fecha,'fecha_fin',v_second_program.fecha,
    'corte_operativo_at',v_end_at,'sesiones_operativas',1,
    'inventarios_iniciales',1,'inventarios_intermedios',0,
    'entregas_inventario_intermedias',0,'stock_global_modificado',false,
    'tramo_dia_2_origen','HORARIO_PROGRAMADO_RECONSTRUIDO_ADMIN'
  );

  INSERT INTO public.turno_eventos(
    turno_id,turno_sesion_id,turno_tramo_id,actor_user_id,tipo,payload,idempotency_key
  ) VALUES (
    v_turn.id,v_first.id,v_second_tranche.id,v_uid,'JORNADA_MULTIDIA_CONSOLIDADA_ADMIN',
    jsonb_build_object(
      'request',v_payload,'result',v_result,
      'idempotency_key',p_idempotency_key::text,
      'cierre_operativo_original',to_jsonb(v_first),
      'sesion_archivada_original',to_jsonb(v_second),
      'programacion_archivada_original',to_jsonb(v_second_program),
      'asignaciones_archivadas_originales',v_assignments_before,
      'tramo_dia_2_reconstruido_desde_horario_programado',true,
      'no_es_verificacion_biometrica',true,
      'corte_inicial_modificado',false,'recepcion_repetida',false,
      'inventario_intermedio_creado',false,'stock_global_modificado',false,
      'motivo',v_reason
    ),
    p_idempotency_key::text
  );

  INSERT INTO public.turno_jornada_eventos(
    almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues
  ) VALUES (
    v_first_program.almacen_id,v_first_program.id,v_uid,'JORNADA_MULTIDIA_CONSOLIDADA_ADMIN',
    v_reason,
    jsonb_build_object('sesion_28_estado','CERRADA_OPERATIVAMENTE','sesion_29_estado','PROGRAMADA',
      'fecha_fin_original',v_first_program.fecha_fin,'inventario_final_dia_28',false),
    v_result
  );

  RETURN v_result||jsonb_build_object('idempotente',false);
END;
$function$;

REVOKE ALL ON FUNCTION public.bc7_admin_consolidar_jornada_multidia(uuid,uuid,uuid,text,uuid)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bc7_admin_consolidar_jornada_multidia(uuid,uuid,uuid,text,uuid)
  TO authenticated;


COMMENT ON FUNCTION public.bc5_crear_jornada_unica(uuid,date,integer,jsonb,text) IS
'Consecutive dates with the same responsible and schedule are persisted as one continuous parent Jornada/session, with one opening and one final inventory cut.';
COMMENT ON FUNCTION public.bc7_admin_consolidar_jornada_multidia(uuid,uuid,uuid,text,uuid) IS
'ADMIN-only idempotent historical consolidation of consecutive Jornada days into one session. Preserves opening inventory and dated cash, archives the empty duplicate, creates an audited schedule-derived day-2 tranche, and never changes stock.';

COMMIT;
