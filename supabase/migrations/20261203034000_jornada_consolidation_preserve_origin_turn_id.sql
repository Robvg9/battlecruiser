-- Preserve the source Turn reference of accepted inventory handovers.
-- turno_jornada_inventario_entregas.turno_id is the SOURCE master Turn;
-- destino_sesion_id identifies a receiving session in a different master Turn.
BEGIN;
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
  IF NOT FOUND
     OR v_delivery.fecha_destino IS DISTINCT FROM v_first.fecha
     OR v_delivery.origen_corte_id IS DISTINCT FROM v_initial.origen_corte_id
     OR v_delivery.origen_corte_id IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM public.turno_jornada_inventario_cortes source_cut
       WHERE source_cut.id=v_delivery.origen_corte_id
         AND source_cut.turno_sesion_id=v_delivery.origen_sesion_id
         AND source_cut.tipo='FINAL' AND source_cut.estado='CONFIRMADO'
     )
     OR NOT EXISTS (
       SELECT 1 FROM public.turno_sesiones source_session
       WHERE source_session.id=v_delivery.origen_sesion_id
         AND source_session.turno_id=v_delivery.turno_id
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
COMMIT;
