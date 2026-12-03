-- Same-turn multi-day Jornada inventory continuity.
-- Keep daily sessions/tranches separate for per-date operations and cash.
-- A parent Turn owns a single INITIAL, a single FINAL and one settlement window.

CREATE OR REPLACE FUNCTION public.bc5_iniciar_jornada(p_turno_sesion_id uuid, p_motivo_excepcion text DEFAULT NULL::text)
 RETURNS turno_tramos
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sesion public.turno_sesiones;
  v_programacion public.turno_jornada_programacion;
  v_asignacion public.turno_asignaciones;
  v_tramo public.turno_tramos;
  v_turno public.turnos;
  v_local timestamp without time zone;
  v_ahora_minuto time;
  v_anterior public.turno_sesiones;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Usuario no autenticado.' USING ERRCODE = '42501';
  END IF;
  PERFORM public.bc5_cerrar_jornadas_operativas_vencidas();
  SELECT * INTO v_sesion FROM public.turno_sesiones
  WHERE id=p_turno_sesion_id FOR UPDATE;
  IF NOT FOUND OR v_sesion.bloque<>'JORNADA' OR v_sesion.jornada_programacion_id IS NULL THEN
    RAISE EXCEPTION 'No es una sesión de jornada única válida.' USING ERRCODE = '23503';
  END IF;
  SELECT * INTO v_programacion FROM public.turno_jornada_programacion
  WHERE id=v_sesion.jornada_programacion_id FOR SHARE;
  IF NOT FOUND OR v_programacion.estado<>'PROGRAMADA' OR NOT v_programacion.trabaja THEN
    RAISE EXCEPTION 'La jornada no está programada para trabajar.' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO v_turno FROM public.turnos WHERE id=v_sesion.turno_id FOR UPDATE;
  IF NOT FOUND OR coalesce(v_turno.estado_maestro,v_turno.estado) NOT IN ('PROGRAMADO','EN_CURSO') THEN
    RAISE EXCEPTION 'El Turno no está disponible para iniciar.' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO v_asignacion FROM public.turno_asignaciones
  WHERE turno_sesion_id=v_sesion.id AND usuario_id=auth.uid() AND retirado_at IS NULL
  ORDER BY asignado_at DESC NULLS LAST,created_at DESC NULLS LAST LIMIT 1;
  IF NOT FOUND OR v_asignacion.usuario_id IS DISTINCT FROM v_programacion.responsable_id THEN
    RAISE EXCEPTION 'Solo el responsable actual programado puede iniciar esta jornada.' USING ERRCODE = '42501';
  END IF;
  IF v_sesion.estado NOT IN ('PENDIENTE','PROGRAMADA') THEN
    RAISE EXCEPTION 'La jornada no está disponible para iniciar (estado: %).',v_sesion.estado
      USING ERRCODE = '23514';
  END IF;
  v_local := now() AT TIME ZONE v_programacion.zona_horaria;
  v_ahora_minuto := date_trunc('minute',v_local)::time;
  IF v_programacion.fecha > v_local::date THEN
    RAISE EXCEPTION 'Esta jornada todavía no puede abrirse. Su fecha programada es %.',v_programacion.fecha
      USING ERRCODE = '23514';
  END IF;
  IF (v_local::date <> v_programacion.fecha OR v_ahora_minuto <> v_programacion.hora_inicio_prevista)
     AND trim(coalesce(p_motivo_excepcion,'')) = '' THEN
    RAISE EXCEPTION 'Apertura fuera de fecha u horario: debe registrar el motivo antes de iniciar.'
      USING ERRCODE = '23514';
  END IF;
  SELECT * INTO v_anterior FROM public.turno_sesiones s
  WHERE s.turno_id=v_sesion.turno_id AND s.id<>v_sesion.id
    AND s.numero_dia<v_sesion.numero_dia
    AND s.estado NOT IN ('COMPLETADA','CANCELADA','CERRADA_OPERATIVAMENTE')
  ORDER BY s.numero_dia DESC LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'No puede abrirse la jornada: el día operativo anterior sigue sin completar.'
      USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.almacenes a
    WHERE a.id=v_sesion.almacen_id AND a.tipo='minorista'
  ) AND NOT EXISTS (
    SELECT 1 FROM public.turno_sesiones parent_session
    JOIN public.turno_jornada_inventario_cortes c ON c.turno_sesion_id=parent_session.id
    WHERE parent_session.turno_id=v_sesion.turno_id
      AND parent_session.bloque='JORNADA'
      AND c.tipo='INICIAL' AND c.estado='CONFIRMADO'
  ) THEN
    RAISE EXCEPTION 'Antes de iniciar, completa y confirma el inventario inicial o la recepción física de la entrega.'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (SELECT 1 FROM public.turno_tramos t
      WHERE t.turno_sesion_id=v_sesion.id AND t.estado='ACTIVO') THEN
    RAISE EXCEPTION 'La jornada ya tiene un tramo activo.' USING ERRCODE = '23505';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.turno_sesiones s
    JOIN public.turno_tramos t ON t.turno_sesion_id=s.id
    WHERE s.almacen_id=v_sesion.almacen_id AND s.id<>v_sesion.id
      AND s.bloque='JORNADA' AND s.estado='EN_CURSO' AND t.estado='ACTIVO'
  ) THEN
    RAISE EXCEPTION 'Una jornada operativa anterior sigue activa para este almacén.' USING ERRCODE='23505';
  END IF;
  IF EXISTS (SELECT 1 FROM public.turno_tramos t WHERE t.usuario_id=auth.uid() AND t.estado='ACTIVO') THEN
    RAISE EXCEPTION 'La persona ya tiene otra jornada o sesión activa.' USING ERRCODE = '23505';
  END IF;
  INSERT INTO public.turno_tramos(turno_sesion_id,turno_id,usuario_id,tipo,estado)
  VALUES (v_sesion.id,v_sesion.turno_id,auth.uid(),'NORMAL','ACTIVO')
  RETURNING * INTO v_tramo;
  UPDATE public.turno_sesiones SET estado='EN_CURSO',updated_at=now() WHERE id=v_sesion.id;
  UPDATE public.turnos SET estado='ABIERTO',estado_maestro='EN_CURSO',
    apertura_real=coalesce(apertura_real,now()),actualizado_en=now()
  WHERE id=v_sesion.turno_id;
  INSERT INTO public.turno_eventos(turno_id,turno_sesion_id,turno_tramo_id,actor_user_id,tipo,payload)
  VALUES (v_sesion.turno_id,v_sesion.id,v_tramo.id,auth.uid(),
    CASE WHEN v_ahora_minuto=v_programacion.hora_inicio_prevista
      THEN 'JORNADA_INICIADA' ELSE 'JORNADA_INICIADA_CON_EXCEPCION' END,
    jsonb_build_object('fecha_programada',v_programacion.fecha,
      'fecha_real',v_local::date,'apertura_retroactiva',v_local::date>v_programacion.fecha,
      'hora_programada',v_programacion.hora_inicio_prevista,
      'hora_real',v_ahora_minuto,'zona_horaria',v_programacion.zona_horaria,
      'motivo',nullif(trim(p_motivo_excepcion),'')));
  INSERT INTO public.turno_jornada_eventos
    (almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues)
  VALUES (v_programacion.almacen_id,v_programacion.id,auth.uid(),
    CASE WHEN v_ahora_minuto=v_programacion.hora_inicio_prevista
      THEN 'JORNADA_INICIADA' ELSE 'JORNADA_INICIADA_CON_EXCEPCION' END,
    nullif(trim(p_motivo_excepcion),''),
    jsonb_build_object('estado_sesion',v_sesion.estado),
    jsonb_build_object('estado_sesion','EN_CURSO','tramo_id',v_tramo.id,'hora_real',v_ahora_minuto));
  RETURN v_tramo;
END;
$function$


CREATE OR REPLACE FUNCTION public.bc7_preparar_entrega_inventario_jornada()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_programacion public.turno_jornada_programacion;
  v_destino uuid;
  v_entrega uuid;
  v_fecha_destino date;
BEGIN
  IF NEW.tipo <> 'FINAL' THEN RETURN NEW; END IF;

  SELECT * INTO v_s
  FROM public.turno_sesiones
  WHERE id=NEW.turno_sesion_id AND bloque='JORNADA'
    AND jornada_programacion_id IS NOT NULL;

  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT * INTO v_programacion
  FROM public.turno_jornada_programacion
  WHERE id=v_s.jornada_programacion_id;
  IF NOT FOUND THEN RETURN NEW; END IF;

  -- Daily sessions inside one parent Turn share one physical inventory.
  -- Only the last day of a parent Turn may prepare a successor handover.
  IF EXISTS (
    SELECT 1 FROM public.turno_sesiones same_turn_later
    WHERE same_turn_later.turno_id=v_s.turno_id
      AND same_turn_later.bloque='JORNADA'
      AND same_turn_later.numero_dia>v_s.numero_dia
      AND same_turn_later.estado<>'CANCELADA'
  ) THEN
    RETURN NEW;
  END IF;

  v_fecha_destino:=coalesce(v_programacion.fecha_fin,v_programacion.fecha)+1;

  SELECT s.id INTO v_destino
  FROM public.turno_sesiones s
  WHERE s.turno_id=v_s.turno_id
    AND s.numero_dia=v_s.numero_dia+1
    AND s.fecha=v_fecha_destino
    AND s.almacen_id=v_s.almacen_id
    AND s.bloque='JORNADA'
    AND s.jornada_programacion_id IS NOT NULL
    AND s.estado IN ('PENDIENTE','PROGRAMADA')
  ORDER BY s.id
  LIMIT 1;

  -- An existing INITIAL is historical and is never linked or rewritten.
  IF v_destino IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.turno_jornada_inventario_cortes c
    WHERE c.turno_sesion_id=v_destino AND c.tipo='INICIAL'
  ) THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.turno_jornada_inventario_entregas
    (almacen_id,turno_id,origen_sesion_id,origen_corte_id,destino_sesion_id,fecha_destino,
     estado,creado_por)
  VALUES
    (v_s.almacen_id,v_s.turno_id,v_s.id,NEW.id,v_destino,v_fecha_destino,
     CASE WHEN v_destino IS NULL THEN 'PENDIENTE_PROGRAMACION' ELSE 'PENDIENTE_RECEPCION' END,
     NEW.confirmado_por)
  ON CONFLICT (origen_sesion_id) DO NOTHING
  RETURNING id INTO v_entrega;

  IF v_entrega IS NULL THEN
    SELECT id INTO v_entrega
    FROM public.turno_jornada_inventario_entregas
    WHERE origen_sesion_id=v_s.id;
  END IF;

  -- Copy the current effective FINAL, not only the immutable raw count.
  -- A correction is honored only when it already exists at handover time.
  -- The ON CONFLICT guard makes deferred-trigger retries idempotent while
  -- preserving any delivery that has already had a physical receipt attempt.
  INSERT INTO public.turno_jornada_inventario_entrega_lineas
    (entrega_id,producto_id,cantidad_declarada)
  SELECT v_entrega,l.producto_id,coalesce(c.cantidad_corregida,l.cantidad_contada)
  FROM public.turno_jornada_inventario_lineas l
  LEFT JOIN public.turno_jornada_inventario_correcciones c
    ON c.turno_sesion_id=v_s.id
   AND c.tipo='FINAL'
   AND c.producto_id=l.producto_id
   AND c.vigente=true
  WHERE l.corte_id=NEW.id
  ON CONFLICT (entrega_id,producto_id) DO UPDATE
    SET cantidad_declarada=EXCLUDED.cantidad_declarada,
        cantidad_efectiva=NULL
    WHERE EXISTS (
      SELECT 1
      FROM public.turno_jornada_inventario_entregas e
      WHERE e.id=EXCLUDED.entrega_id
        AND e.estado IN ('PENDIENTE_PROGRAMACION','PENDIENTE_RECEPCION')
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.turno_jornada_inventario_recepciones r
      WHERE r.entrega_id=EXCLUDED.entrega_id
    );

  IF EXISTS (
    SELECT 1 FROM public.turno_jornada_eventos
    WHERE tipo='INVENTARIO_ENTREGA_PREPARADA'
      AND estado_despues->>'entrega_id'=v_entrega::text
  ) THEN
    RETURN NEW;
  END IF;

  IF v_entrega IS NOT NULL THEN
    INSERT INTO public.turno_jornada_eventos
      (almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues)
    VALUES
      (v_s.almacen_id,v_s.jornada_programacion_id,NEW.confirmado_por,
       'INVENTARIO_ENTREGA_PREPARADA',
       'Entrega compartida generada desde el inventario final efectivo confirmado.',
       jsonb_build_object('sesion_origen_id',v_s.id,'corte_final_id',NEW.id),
       jsonb_build_object('entrega_id',v_entrega,'sesion_destino_id',v_destino,
         'fecha_destino',v_fecha_destino,'usa_correccion_final_vigente',EXISTS(
           SELECT 1 FROM public.turno_jornada_inventario_correcciones c
           WHERE c.turno_sesion_id=v_s.id AND c.tipo='FINAL' AND c.vigente=true
         )));
  END IF;

  RETURN NEW;
END;
$function$


CREATE OR REPLACE FUNCTION public.bc5_vincular_inicial_sucesora_como_final_anterior(p_turno_sesion_id uuid, p_motivo text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_old public.turno_sesiones;
  v_next public.turno_sesiones;
  v_initial public.turno_jornada_inventario_cortes;
  v_existing public.turno_jornada_inventario_cortes;
  v_final_id uuid;
  v_note text:=nullif(left(btrim(coalesce(p_motivo,'')),1000),'');
  v_movement_exists boolean:=false;
BEGIN
  IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() THEN
    RAISE EXCEPTION 'Solo el Dueño/Admin puede vincular el conteo físico entre Jornadas.' USING ERRCODE='42501';
  END IF;
  IF v_note IS NULL OR length(v_note)<5 THEN
    RAISE EXCEPTION 'Explica por qué se vincula el conteo inicial siguiente como inventario final anterior.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_old
  FROM public.turno_sesiones
  WHERE id=p_turno_sesion_id AND bloque='JORNADA'
    AND estado='CERRADA_OPERATIVAMENTE'
    AND corte_operativo_at IS NOT NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'La Jornada anterior debe estar sellada operativamente antes de vincular inventarios.' USING ERRCODE='23514';
  END IF;

  SELECT * INTO v_existing
  FROM public.turno_jornada_inventario_cortes
  WHERE turno_sesion_id=v_old.id AND tipo='FINAL';
  IF FOUND THEN
    RETURN jsonb_build_object('ok',true,'idempotente',true,'corte_final_id',v_existing.id,
      'origen_corte_sucesora_id',v_existing.corte_sucesora_origen_id);
  END IF;

  SELECT s.* INTO v_next
  FROM public.turno_sesiones s
  JOIN public.turno_jornada_inventario_cortes c
    ON c.turno_sesion_id=s.id AND c.tipo='INICIAL' AND c.estado='CONFIRMADO'
  WHERE s.almacen_id=v_old.almacen_id
    AND s.turno_id<>v_old.turno_id
    AND s.bloque='JORNADA'
    AND s.id<>v_old.id
    AND s.fecha>v_old.fecha
    AND c.confirmado_en>=v_old.corte_operativo_at
  ORDER BY c.confirmado_en ASC,s.fecha ASC,s.id
  LIMIT 1
  FOR UPDATE OF s;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No existe un conteo inicial físico confirmado en la siguiente Jornada.' USING ERRCODE='23514';
  END IF;

  SELECT * INTO v_initial
  FROM public.turno_jornada_inventario_cortes
  WHERE turno_sesion_id=v_next.id AND tipo='INICIAL' AND estado='CONFIRMADO'
  FOR SHARE;

  IF v_initial.id IS NULL OR v_initial.confirmado_por IS NULL THEN
    RAISE EXCEPTION 'El conteo inicial sucesor no tiene evidencia física confirmada.' USING ERRCODE='23514';
  END IF;

  -- Do not infer the prior closing stock if any stock-changing activity occurred
  -- after its operational cutoff and before the successor's actual physical count.
  SELECT EXISTS (
    SELECT 1 FROM public.transferencias t
    WHERE (t.almacen_origen_id=v_old.almacen_id OR t.almacen_destino_id=v_old.almacen_id)
      AND t.fecha>v_old.corte_operativo_at AND t.fecha<=v_initial.confirmado_en
    UNION ALL
    SELECT 1 FROM public.lotes_compra lc
    WHERE lc.almacen_id=v_old.almacen_id
      AND lc.fecha_compra>v_old.corte_operativo_at AND lc.fecha_compra<=v_initial.confirmado_en
    UNION ALL
    SELECT 1 FROM public.ventas v
    WHERE v.almacen_id=v_old.almacen_id
      AND v.fecha>v_old.corte_operativo_at AND v.fecha<=v_initial.confirmado_en
    UNION ALL
    SELECT 1 FROM public.vales_salida vs
    WHERE vs.almacen_id=v_old.almacen_id
      AND vs.fecha>v_old.corte_operativo_at AND vs.fecha<=v_initial.confirmado_en
    UNION ALL
    SELECT 1 FROM public.mermas mm
    WHERE mm.almacen_id=v_old.almacen_id
      AND coalesce(mm.fecha_revision,mm.actualizado_en,mm.creado_en)>v_old.corte_operativo_at
      AND coalesce(mm.fecha_revision,mm.actualizado_en,mm.creado_en)<=v_initial.confirmado_en
    UNION ALL
    SELECT 1 FROM public.bajas bb
    WHERE bb.almacen_id=v_old.almacen_id
      AND coalesce(bb.fecha_revision,bb.actualizado_en,bb.creado_en)>v_old.corte_operativo_at
      AND coalesce(bb.fecha_revision,bb.actualizado_en,bb.creado_en)<=v_initial.confirmado_en
    UNION ALL
    SELECT 1 FROM public.reinversiones r
    WHERE r.almacen_id=v_old.almacen_id
      AND r.fecha>v_old.corte_operativo_at AND r.fecha<=v_initial.confirmado_en
  ) INTO v_movement_exists;

  IF v_movement_exists THEN
    RAISE EXCEPTION 'No se puede vincular automáticamente: hubo movimientos de stock entre el sello de la Jornada anterior y el conteo físico inicial siguiente. Requiere conciliación histórica manual.' USING ERRCODE='23514';
  END IF;

  INSERT INTO public.turno_jornada_inventario_cortes
    (turno_sesion_id,tipo,estado,creado_por,confirmado_por,confirmado_en,
     observacion,corte_sucesora_origen_id)
  VALUES
    (v_old.id,'FINAL','CONFIRMADO',auth.uid(),v_initial.confirmado_por,
     v_initial.confirmado_en,
     'Conteo físico inicial de la Jornada sucesora vinculado por ADMIN. Hora real del conteo: '||
       v_initial.confirmado_en::text||'. No hubo movimientos de stock registrados desde el corte operativo anterior. Motivo: '||v_note,
     v_initial.id)
  RETURNING id INTO v_final_id;

  INSERT INTO public.turno_jornada_inventario_lineas
    (corte_id,producto_id,cantidad_contada,stock_sistema)
  SELECT v_final_id,l.producto_id,l.cantidad_contada,l.stock_sistema
  FROM public.turno_jornada_inventario_lineas l
  WHERE l.corte_id=v_initial.id;

  INSERT INTO public.turno_eventos
    (turno_id,turno_sesion_id,actor_user_id,tipo,payload)
  VALUES
    (v_old.turno_id,v_old.id,auth.uid(),'JORNADA_FINAL_VINCULADO_A_INICIAL_SUcesORA',
     jsonb_build_object(
       'corte_final_id',v_final_id,
       'corte_inicial_origen_id',v_initial.id,
       'sesion_sucesora_id',v_next.id,
       'conteo_fisico_at',v_initial.confirmado_en,
       'corte_operativo_anterior_at',v_old.corte_operativo_at,
       'sin_movimientos_stock_intermedios',true,
       'motivo',v_note
     ));

  RETURN jsonb_build_object('ok',true,'idempotente',false,'corte_final_id',v_final_id,
    'corte_inicial_origen_id',v_initial.id,'sesion_sucesora_id',v_next.id,
    'conteo_fisico_at',v_initial.confirmado_en);
END;
$function$


CREATE OR REPLACE FUNCTION public.bc7_guardar_inventario_jornada(p_turno_sesion_id uuid, p_tipo text, p_lineas jsonb, p_observacion text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_p public.turno_jornada_programacion;
  v_tramo public.turno_tramos;
  v_period_end date;
  v_timezone text := 'America/Havana';
  v_uid uuid:=auth.uid();
  v_existing public.turno_jornada_inventario_cortes;
  v_corte_id uuid; v_origen_corte_id uuid; v_grouped boolean:=false;
  v_expected integer; v_count integer; v_distinct integer;
  v_gastos_done boolean:=false; v_reinvestments_done boolean:=false; v_bajas_done boolean:=false;
  v_cash_days integer:=0; v_expected_days integer:=0;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Debes iniciar sesión.' USING ERRCODE='42501'; END IF;
  IF upper(coalesce(p_tipo,'')) NOT IN ('INICIAL','FINAL') THEN RAISE EXCEPTION 'Tipo de inventario inválido.' USING ERRCODE='22023'; END IF;
  IF p_lineas IS NULL OR jsonb_typeof(p_lineas)<>'array' THEN RAISE EXCEPTION 'El conteo debe ser una lista de productos y cantidades.' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_s FROM public.turno_sesiones WHERE id=p_turno_sesion_id FOR UPDATE;
  IF NOT FOUND OR v_s.bloque<>'JORNADA' OR v_s.jornada_programacion_id IS NULL THEN
    RAISE EXCEPTION 'La sesión no corresponde al modelo de jornada única.' USING ERRCODE='23503';
  END IF;
  SELECT * INTO v_p
  FROM public.turno_jornada_programacion p
  WHERE p.id=v_s.jornada_programacion_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No se encontró la programación de la Jornada.' USING ERRCODE='23503';
  END IF;
  v_period_end:=coalesce(v_p.fecha_fin,v_p.fecha);
  v_timezone:=coalesce(nullif(v_p.zona_horaria,''),'America/Havana');
  IF NOT public.bc_actor_is_admin() AND (
    NOT public.tiene_permiso('turnos','ver')
    OR v_p.responsable_id IS DISTINCT FROM v_uid
    OR NOT EXISTS (SELECT 1 FROM public.turno_asignaciones a
      WHERE a.turno_sesion_id=v_s.id AND a.usuario_id=v_uid AND a.retirado_at IS NULL)
  ) THEN RAISE EXCEPTION 'Solo la responsable actualmente asignada con turnos.ver puede registrar este inventario.' USING ERRCODE='42501'; END IF;
  IF upper(p_tipo)='FINAL' AND NOT public.bc_actor_is_admin() THEN
    v_tramo:=public.bc7_validar_tramo_responsable_jornada(v_s.id);
    IF v_tramo.usuario_id IS DISTINCT FROM v_uid THEN
      RAISE EXCEPTION 'El inventario final solo puede enviarlo la responsable del tramo activo de esta Jornada.' USING ERRCODE='42501';
    END IF;
  END IF;
  SELECT * INTO v_existing FROM public.turno_jornada_inventario_cortes
  WHERE turno_sesion_id=v_s.id AND tipo=upper(p_tipo) FOR UPDATE;
  IF FOUND THEN
    RETURN jsonb_build_object('id',v_existing.id,'tipo',v_existing.tipo,'estado',v_existing.estado,
      'origen_corte_id',v_existing.origen_corte_id,'idempotente',true,
      'mensaje','El conteo ya estaba confirmado; no se sobrescribió.');
  END IF;
  IF upper(p_tipo)='INICIAL' AND EXISTS (
    SELECT 1 FROM public.turno_sesiones parent_session
    JOIN public.turno_jornada_inventario_cortes initial_cut ON initial_cut.turno_sesion_id=parent_session.id
    WHERE parent_session.turno_id=v_s.turno_id AND parent_session.bloque='JORNADA'
      AND initial_cut.tipo='INICIAL' AND initial_cut.estado='CONFIRMADO'
  ) THEN
    RAISE EXCEPTION 'El Turno ya tiene un inventario inicial confirmado. Sus días comparten ese inventario; no se solicita otro conteo ni recepción.'
      USING ERRCODE='23514';
  END IF;
  IF upper(p_tipo)='FINAL' AND EXISTS (
    SELECT 1 FROM public.turno_sesiones later_session
    WHERE later_session.turno_id=v_s.turno_id AND later_session.bloque='JORNADA'
      AND later_session.numero_dia>v_s.numero_dia AND later_session.estado<>'CANCELADA'
  ) THEN
    RAISE EXCEPTION 'El inventario final se registra una sola vez, al concluir el último día del Turno.'
      USING ERRCODE='23514';
  END IF;
  IF upper(p_tipo)='INICIAL' AND v_s.estado NOT IN ('PENDIENTE','PROGRAMADA') THEN
    RAISE EXCEPTION 'El inventario inicial debe confirmarse antes de abrir la jornada.' USING ERRCODE='23514';
  END IF;
  IF upper(p_tipo)='FINAL' AND v_s.estado<>'EN_CURSO' THEN
    RAISE EXCEPTION 'El inventario final solo puede confirmarse durante la jornada.' USING ERRCODE='23514';
  END IF;
  SELECT EXISTS(SELECT 1 FROM public.almacenes a WHERE a.id=v_s.almacen_id AND a.tipo='minorista') INTO v_grouped;
  IF upper(p_tipo)='FINAL' AND v_grouped THEN
    SELECT
      NOT EXISTS (
        SELECT 1 FROM public.turno_sesiones parent_session
        JOIN public.turno_jornada_programacion parent_program ON parent_program.id=parent_session.jornada_programacion_id
        LEFT JOIN public.turno_jornada_confirmaciones c ON c.turno_sesion_id=parent_session.id
        WHERE parent_session.turno_id=v_s.turno_id AND parent_session.bloque='JORNADA'
          AND parent_session.estado<>'CANCELADA' AND parent_program.trabaja=true
          AND coalesce(c.gastos_completado,false)=false
      ),
      NOT EXISTS (
        SELECT 1 FROM public.turno_sesiones parent_session
        JOIN public.turno_jornada_programacion parent_program ON parent_program.id=parent_session.jornada_programacion_id
        LEFT JOIN public.turno_jornada_confirmaciones c ON c.turno_sesion_id=parent_session.id
        WHERE parent_session.turno_id=v_s.turno_id AND parent_session.bloque='JORNADA'
          AND parent_session.estado<>'CANCELADA' AND parent_program.trabaja=true
          AND coalesce(c.reinversiones_completado,false)=false
      ),
      NOT EXISTS (
        SELECT 1 FROM public.turno_sesiones parent_session
        JOIN public.turno_jornada_programacion parent_program ON parent_program.id=parent_session.jornada_programacion_id
        LEFT JOIN public.turno_jornada_confirmaciones c ON c.turno_sesion_id=parent_session.id
        WHERE parent_session.turno_id=v_s.turno_id AND parent_session.bloque='JORNADA'
          AND parent_session.estado<>'CANCELADA' AND parent_program.trabaja=true
          AND coalesce(c.bajas_completado,false)=false
      )
      INTO v_gastos_done,v_reinvestments_done,v_bajas_done;

    SELECT count(DISTINCT wd.day_value)::integer INTO v_expected_days
    FROM public.turno_jornada_programacion pp
    CROSS JOIN LATERAL generate_series(pp.fecha::timestamp,coalesce(pp.fecha_fin,pp.fecha)::timestamp,interval '1 day') wd(day_value)
    WHERE pp.turno_id=v_s.turno_id AND pp.trabaja=true AND pp.estado<>'CANCELADA';

    SELECT count(DISTINCT e.fecha)::integer INTO v_cash_days
    FROM public.turno_jornada_entregas_diarias e
    JOIN public.turno_sesiones ps ON ps.id=e.turno_sesion_id
    WHERE ps.turno_id=v_s.turno_id AND ps.bloque='JORNADA' AND e.estado<>'RECHAZADA';

    IF v_cash_days<>coalesce(v_expected_days,0)
       OR NOT v_gastos_done OR NOT v_reinvestments_done OR NOT v_bajas_done THEN
      RAISE EXCEPTION 'Antes del inventario final del Turno, completa los pasos 1–4 de todos sus días: una entrega de efectivo por fecha, gastos, reinversiones y bajas.'
        USING ERRCODE='23514';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.reinversiones r
      JOIN public.turno_sesiones ps ON ps.id=r.turno_sesion_id
      WHERE ps.turno_id=v_s.turno_id AND r.estado='PENDIENTE'
    ) THEN
      RAISE EXCEPTION 'Hay reinversiones pendientes en algún día del Turno. Completa o corrige esas reinversiones antes del inventario final.'
        USING ERRCODE='23514';
    END IF;
  END IF;
  IF NULLIF(btrim(coalesce(p_observacion,'')),'') IS NOT NULL AND length(p_observacion)>1000 THEN
    RAISE EXCEPTION 'La observación no puede superar 1000 caracteres.' USING ERRCODE='22023';
  END IF;
  -- Daily sessions within one Turn do not hand inventory to each other.
  v_origen_corte_id:=NULL;
  IF v_grouped THEN
    SELECT count(*) INTO v_expected
    FROM public.bc7_jornada_productos_corte(v_s.id,upper(p_tipo));
  ELSE
    SELECT count(*) INTO v_expected
    FROM public.stock s JOIN public.productos p ON p.id=s.producto_id
    WHERE s.almacen_id=v_s.almacen_id AND p.activo=true;
  END IF;
  SELECT count(*),count(DISTINCT (x.value->>'producto_id')::uuid)
    INTO v_count,v_distinct FROM jsonb_array_elements(p_lineas) x(value);
  IF v_count=0 OR v_count<>v_expected OR v_distinct<>v_count THEN
    RAISE EXCEPTION 'El conteo debe incluir una sola línea por producto/familia activa (% esperadas; % recibidas).',v_expected,v_count
      USING ERRCODE='22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_lineas) x(value)
    LEFT JOIN public.productos p ON p.id=(x.value->>'producto_id')::uuid AND p.activo=true
    WHERE jsonb_typeof(x.value)<>'object' OR p.id IS NULL
      OR coalesce(x.value->>'cantidad','') !~ '^([0-9]+([.][0-9]{1,3})?|[.][0-9]{1,3})$'
      OR (v_grouped AND (
        p.producto_padre_id IS NOT NULL
        OR NOT EXISTS (
          SELECT 1 FROM public.bc7_jornada_productos_corte(v_s.id,upper(p_tipo)) expected
          WHERE expected.producto_id=p.id
        )
      ))
      OR (NOT v_grouped AND NOT EXISTS(SELECT 1 FROM public.stock s WHERE s.almacen_id=v_s.almacen_id AND s.producto_id=p.id))
  ) THEN RAISE EXCEPTION 'Producto/familia o cantidad inválida en el conteo.' USING ERRCODE='22023'; END IF;
  IF v_grouped AND EXISTS (
    SELECT expected.producto_id
    FROM public.bc7_jornada_productos_corte(v_s.id,upper(p_tipo)) expected
    WHERE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_lineas) x(value)
      WHERE (x.value->>'producto_id')::uuid=expected.producto_id
    )
  ) THEN
    RAISE EXCEPTION 'El inventario debe incluir exactamente los productos/familias válidos para este corte.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.turno_jornada_inventario_cortes
    (turno_sesion_id,tipo,estado,creado_por,confirmado_por,observacion,origen_corte_id)
  VALUES(v_s.id,upper(p_tipo),'CONFIRMADO',v_uid,v_uid,NULLIF(btrim(p_observacion),''),v_origen_corte_id)
  RETURNING id INTO v_corte_id;
  INSERT INTO public.turno_jornada_inventario_lineas(corte_id,producto_id,cantidad_contada,stock_sistema)
  SELECT v_corte_id,p.id,(x.value->>'cantidad')::numeric,
    CASE WHEN v_grouped THEN coalesce((
      SELECT sum(s.cantidad) FROM public.stock s JOIN public.productos sp ON sp.id=s.producto_id
      WHERE s.almacen_id=v_s.almacen_id AND (sp.id=p.id OR sp.producto_padre_id=p.id)
    ),0) ELSE s.cantidad END
  FROM jsonb_array_elements(p_lineas) x(value)
  JOIN public.productos p ON p.id=(x.value->>'producto_id')::uuid
  LEFT JOIN public.stock s ON s.almacen_id=v_s.almacen_id AND s.producto_id=p.id;
  INSERT INTO public.turno_jornada_eventos
    (almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues)
  VALUES(v_s.almacen_id,v_s.jornada_programacion_id,v_uid,
    CASE WHEN upper(p_tipo)='INICIAL' THEN 'INVENTARIO_INICIAL_CONFIRMADO' ELSE 'INVENTARIO_FINAL_CONFIRMADO' END,
    NULLIF(btrim(p_observacion),''),jsonb_build_object('sesion_id',v_s.id,'estado',v_s.estado),
    jsonb_build_object('corte_id',v_corte_id,'tipo',upper(p_tipo),'cantidad_lineas',v_count,
      'origen_corte_id',v_origen_corte_id,'inventario_agrupado_por_familia',v_grouped));
  RETURN jsonb_build_object('id',v_corte_id,'tipo',upper(p_tipo),'estado','CONFIRMADO',
    'cantidad_lineas',v_count,'origen_corte_id',v_origen_corte_id,'inventario_agrupado_por_familia',v_grouped);
END;
$function$


CREATE OR REPLACE FUNCTION public.bc7_obtener_inventario_jornada(p_turno_sesion_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_p public.turno_jornada_programacion;
  v_result jsonb;
  v_agrupar boolean:=false;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_s FROM public.turno_sesiones WHERE id=p_turno_sesion_id;
  IF NOT FOUND OR v_s.bloque<>'JORNADA' OR v_s.jornada_programacion_id IS NULL THEN
    RAISE EXCEPTION 'La sesión no corresponde al modelo de jornada única.' USING ERRCODE='23503';
  END IF;
  SELECT * INTO v_p FROM public.turno_jornada_programacion WHERE id=v_s.jornada_programacion_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Programación no encontrada.' USING ERRCODE='23503'; END IF;
  SELECT (a.tipo='minorista') INTO v_agrupar
  FROM public.almacenes a WHERE a.id=v_s.almacen_id;
  IF NOT public.bc_actor_is_admin() AND (
    NOT public.tiene_permiso('turnos','ver')
    OR NOT EXISTS (
      SELECT 1 FROM public.turno_asignaciones a
      WHERE a.turno_sesion_id=v_s.id AND a.usuario_id=auth.uid() AND a.retirado_at IS NULL
    )
  ) THEN
    RAISE EXCEPTION 'Solo el responsable asignado con turnos.ver puede consultar esta jornada.' USING ERRCODE='42501';
  END IF;

  SELECT jsonb_build_object(
    'sesion',jsonb_build_object(
      'id',v_s.id,'turno_id',v_s.turno_id,'almacen_id',v_s.almacen_id,
      'numero_dia',v_s.numero_dia,'fecha',v_s.fecha,'fecha_fin',coalesce(v_p.fecha_fin,v_s.fecha),'bloque',v_s.bloque,
      'estado',v_s.estado,'hora_inicio_prevista',v_p.hora_inicio_prevista,
      'hora_fin_prevista',v_p.hora_fin_prevista,'zona_horaria',v_p.zona_horaria,
      'responsable_id',v_p.responsable_id,'programacion_id',v_p.id,'es_minorista',v_agrupar,
  'sucesora_retroactiva',EXISTS(
   SELECT 1 FROM public.turno_jornada_inventario_entregas e
   JOIN public.turnos ot ON ot.id=e.turno_id
   WHERE e.destino_sesion_id=v_s.id AND ot.estado_maestro='CERRADO'
  )
    ),
    'productos',CASE WHEN v_agrupar THEN coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'producto_id',p.id,'nombre',p.nombre,'unidad',p.unidad,
        'stock_actual',coalesce((
          SELECT sum(s.cantidad) FROM public.stock s JOIN public.productos sp ON sp.id=s.producto_id
          WHERE s.almacen_id=v_s.almacen_id AND (sp.id=p.id OR sp.producto_padre_id=p.id)
        ),0),
        'minimo',coalesce((
          SELECT sum(s.minimo) FROM public.stock s JOIN public.productos sp ON sp.id=s.producto_id
          WHERE s.almacen_id=v_s.almacen_id AND (sp.id=p.id OR sp.producto_padre_id=p.id)
        ),0),
        'es_familia',EXISTS(SELECT 1 FROM public.productos h WHERE h.producto_padre_id=p.id AND h.activo=true)
      ) ORDER BY p.nombre,p.id)
      FROM public.productos p
      WHERE p.producto_padre_id IS NULL
        AND EXISTS (
          SELECT 1
          FROM public.bc7_jornada_productos_corte(
            v_s.id,
            CASE WHEN EXISTS (
              SELECT 1 FROM public.turno_jornada_inventario_cortes initial_cut
              JOIN public.turno_sesiones initial_session ON initial_session.id=initial_cut.turno_sesion_id
              WHERE initial_session.turno_id=v_s.turno_id AND initial_cut.tipo='INICIAL'
            ) THEN 'FINAL' ELSE 'INICIAL' END
          ) expected
          WHERE expected.producto_id=p.id
        )
    ),'[]'::jsonb) ELSE coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'producto_id',p.id,'nombre',p.nombre,'unidad',p.unidad,
        'stock_actual',s.cantidad,'minimo',s.minimo
      ) ORDER BY p.nombre,p.id)
      FROM public.stock s JOIN public.productos p ON p.id=s.producto_id
      WHERE s.almacen_id=v_s.almacen_id AND p.activo=true
    ),'[]'::jsonb) END,
    'cortes',coalesce((
      SELECT jsonb_object_agg(c.tipo,jsonb_build_object(
        'id',c.id,'tipo',c.tipo,'estado',c.estado,'creado_por',c.creado_por,
        'confirmado_por',c.confirmado_por,'creado_en',c.creado_en,
        'confirmado_en',c.confirmado_en,'observacion',c.observacion,
        'origen_corte_id',c.origen_corte_id,
        'lineas',coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'producto_id',l.producto_id,
            'cantidad_contada',coalesce(adj.cantidad_corregida,l.cantidad_contada),
            'cantidad_original',l.cantidad_contada,
            'cantidad_corregida',adj.cantidad_corregida,
            'stock_sistema',l.stock_sistema,
            'diferencia',coalesce(adj.cantidad_corregida,l.cantidad_contada)-l.stock_sistema
          ) ORDER BY p.nombre,p.id)
          FROM public.turno_jornada_inventario_lineas l
          JOIN public.productos p ON p.id=l.producto_id
          LEFT JOIN public.turno_jornada_inventario_correcciones adj
            ON adj.turno_sesion_id=c.turno_sesion_id
           AND adj.tipo=c.tipo
           AND adj.producto_id=l.producto_id
           AND adj.vigente
          WHERE l.corte_id=c.id
        ),'[]'::jsonb)
      ))
      FROM public.turno_jornada_inventario_cortes c
      JOIN public.turno_sesiones cut_session ON cut_session.id=c.turno_sesion_id
      WHERE cut_session.turno_id=v_s.turno_id AND cut_session.bloque='JORNADA'
    ),'{}'::jsonb),
    'apertura_previa',(
      SELECT jsonb_build_object(
        'corte_id',c.id,'sesion_id',ps.id,'numero_dia',ps.numero_dia,'fecha',ps.fecha,
        'lineas',coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'producto_id',l.producto_id,'cantidad_contada',l.cantidad_contada
          ) ORDER BY p.nombre,p.id)
          FROM public.turno_jornada_inventario_lineas l
          JOIN public.productos p ON p.id=l.producto_id
          WHERE l.corte_id=c.id
        ),'[]'::jsonb)
      )
      FROM public.turno_sesiones ps
      JOIN public.turno_jornada_inventario_cortes c ON c.turno_sesion_id=ps.id
      WHERE ps.turno_id<>v_s.turno_id AND ps.numero_dia=v_s.numero_dia-1
        AND ps.fecha<v_s.fecha AND ps.bloque='JORNADA' AND ps.estado='COMPLETADA'
        AND c.tipo='FINAL' AND c.estado='CONFIRMADO'
      LIMIT 1
    ),
    'entrega_compartida',public.bc7_estado_entrega_inventario_jornada(v_s.id),
    'tramo_activo',(
      SELECT jsonb_build_object('id',t.id,'usuario_id',t.usuario_id,'inicio_at',t.inicio_at)
      FROM public.turno_tramos t
      WHERE t.turno_sesion_id=v_s.id AND t.estado='ACTIVO'
      ORDER BY t.inicio_at DESC NULLS LAST,t.created_at DESC NULLS LAST LIMIT 1
    ),
    'tramo_registrable',(
      SELECT jsonb_build_object(
        'id',t.id,'usuario_id',t.usuario_id,'inicio_at',t.inicio_at,
        'fin_at',t.fin_at,'estado',t.estado
      )
      FROM public.turno_tramos t
      WHERE t.turno_sesion_id=v_s.id
        AND t.usuario_id=v_p.responsable_id
        AND (
          (v_s.estado='EN_CURSO' AND t.estado='ACTIVO')
          OR (
            v_s.estado='CERRADA_OPERATIVAMENTE'
            AND t.estado='COMPLETADO'
            AND t.fin_at=v_s.corte_operativo_at
            AND EXISTS (
              SELECT 1 FROM public.turnos tm
              WHERE tm.id=v_s.turno_id AND tm.estado='ABIERTO'
            )
          )
        )
      ORDER BY t.inicio_at DESC NULLS LAST,t.created_at DESC NULLS LAST
      LIMIT 1
    ),
    'declaracion_dinero',(
      SELECT jsonb_build_object(
        'id',d.id,
        'turno_tramo_id',d.turno_tramo_id,
        'monto',d.monto,
        'moneda',d.moneda,
        'estado_aprobacion',d.estado_aprobacion,
        'declarado_at',d.declarado_at,
        'observacion_transcripcion',(
          SELECT e.payload->>'fuente_observacion'
          FROM public.turno_eventos e
          WHERE e.turno_sesion_id=v_s.id
            AND e.turno_tramo_id=d.turno_tramo_id
            AND e.tipo IN ('DINERO_DECLARACION_TRANSCRITA_ADMIN','DINERO_DECLARACION_RETRANSCRITA_ADMIN')
          ORDER BY e.created_at DESC
          LIMIT 1
        ),
        'rectificacion_diaria',(
          SELECT jsonb_build_object(
            'entrega_diaria_id',e.payload->>'entrega_diaria_id',
            'fecha',e.payload->>'fecha',
            'motivo',e.payload->>'motivo'
          )
          FROM public.turno_eventos e
          WHERE e.turno_sesion_id=v_s.id
            AND e.turno_tramo_id=d.turno_tramo_id
            AND e.tipo='DINERO_DECLARACION_RECTIFICADA_A_ENTREGA_DIARIA'
          ORDER BY e.created_at DESC
          LIMIT 1
        ),
        'monto_contado',d.monto_contado,
        'contado_por',d.contado_por,
        'contado_at',d.contado_at,
        'observacion_conteo',d.observacion_conteo,
        'diferencia',d.diferencia,
        'aprobado_por',d.aprobado_por,
        'aprobado_at',d.aprobado_at
      )
      FROM public.turno_declaraciones d
      WHERE d.turno_sesion_id=v_s.id
        AND d.turno_tramo_id=coalesce(
          (SELECT t.id FROM public.turno_tramos t
           WHERE t.turno_sesion_id=v_s.id AND t.estado='ACTIVO'
           ORDER BY t.inicio_at DESC NULLS LAST,t.created_at DESC NULLS LAST LIMIT 1),
          (SELECT t.id FROM public.turno_tramos t
           WHERE t.turno_sesion_id=v_s.id
           ORDER BY t.inicio_at DESC NULLS LAST,t.created_at DESC NULLS LAST LIMIT 1)
        )
      ORDER BY d.declarado_at DESC NULLS LAST,d.created_at DESC NULLS LAST LIMIT 1
    )
  ) INTO v_result;
  v_result:=v_result||jsonb_build_object(
    'alertas_continuidad',coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id',ev.id,
        'creado_en',ev.creado_en,
        'alerta',ev.estado_despues->'alerta'
      ) ORDER BY ev.creado_en DESC)
      FROM public.turno_jornada_eventos ev
      WHERE ev.programacion_id=v_p.id
        AND ev.tipo='JORNADA_INVENTARIO_DISCREPANCIA_CONTINUIDAD'
    ),'[]'::jsonb)
  );
  IF v_agrupar THEN
    v_result:=v_result||jsonb_build_object(
      'checklist',public.bc7_estado_confirmaciones_jornada(v_s.id)
    );
  END IF;
  RETURN v_result;
END;
$function$


CREATE OR REPLACE FUNCTION public.bc7_jornada_productos_corte(p_turno_sesion_id uuid, p_tipo text)
 RETURNS TABLE(producto_id uuid)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_p public.turno_jornada_programacion;
  v_turno public.turnos;
  v_initial public.turno_jornada_inventario_cortes;
  v_final public.turno_jornada_inventario_cortes;
  v_cutoff timestamptz;
  v_timezone text;
  v_start_at timestamptz;
  v_end_at timestamptz;
  v_session_ids uuid[];
  v_initial_session_id uuid;
  v_final_session_id uuid;
  v_period_start date;
  v_period_end date;
  v_retroactive boolean:=false;
  v_is_retail boolean:=false;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión.' USING ERRCODE='42501';
  END IF;
  IF upper(coalesce(p_tipo,'')) NOT IN ('INICIAL','FINAL') THEN
    RAISE EXCEPTION 'Tipo de inventario inválido.' USING ERRCODE='22023';
  END IF;
  SELECT * INTO v_s FROM public.turno_sesiones WHERE id=p_turno_sesion_id;
  IF NOT FOUND OR v_s.bloque<>'JORNADA' OR v_s.jornada_programacion_id IS NULL THEN
    RAISE EXCEPTION 'La sesión no corresponde al modelo de jornada única.' USING ERRCODE='23503';
  END IF;
  SELECT * INTO v_p FROM public.turno_jornada_programacion WHERE id=v_s.jornada_programacion_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Programación no encontrada.' USING ERRCODE='23503';
  END IF;
  v_timezone:=coalesce(nullif(v_p.zona_horaria,''),'America/Havana');
  SELECT min(pp.fecha),max(coalesce(pp.fecha_fin,pp.fecha)) INTO v_period_start,v_period_end
  FROM public.turno_jornada_programacion pp WHERE pp.turno_id=v_s.turno_id AND pp.trabaja=true AND pp.estado<>'CANCELADA';
  SELECT array_agg(ps.id ORDER BY ps.numero_dia),(array_agg(ps.id ORDER BY ps.numero_dia))[1],
         (array_agg(ps.id ORDER BY ps.numero_dia DESC))[1]
    INTO v_session_ids,v_initial_session_id,v_final_session_id
  FROM public.turno_sesiones ps WHERE ps.turno_id=v_s.turno_id AND ps.bloque='JORNADA' AND ps.estado<>'CANCELADA';
  v_cutoff:=((coalesce(v_period_start,v_p.fecha)+1)::timestamp AT TIME ZONE v_timezone);
  IF upper(p_tipo)='INICIAL' THEN
    RETURN QUERY
    SELECT p.id FROM public.productos p
    WHERE p.activo=true AND p.archivado_at IS NULL
      AND p.producto_padre_id IS NULL AND p.created_at<v_cutoff
    ORDER BY p.nombre,p.id;
    RETURN;
  END IF;

  SELECT (a.tipo='minorista') INTO v_is_retail
  FROM public.almacenes a WHERE a.id=v_s.almacen_id;
  SELECT coalesce(bool_or(ps.apertura_retroactiva),false) INTO v_retroactive
  FROM public.turno_sesiones ps WHERE ps.turno_id=v_s.turno_id AND ps.bloque='JORNADA';
  SELECT * INTO v_turno FROM public.turnos WHERE id=v_s.turno_id;
  SELECT c.* INTO v_initial FROM public.turno_jornada_inventario_cortes c
  JOIN public.turno_sesiones cs ON cs.id=c.turno_sesion_id
  WHERE cs.turno_id=v_s.turno_id AND c.tipo='INICIAL' AND c.estado='CONFIRMADO'
  ORDER BY cs.numero_dia ASC LIMIT 1;
  SELECT c.* INTO v_final FROM public.turno_jornada_inventario_cortes c
  JOIN public.turno_sesiones cs ON cs.id=c.turno_sesion_id
  WHERE cs.turno_id=v_s.turno_id AND c.tipo='FINAL' AND c.estado='CONFIRMADO'
  ORDER BY cs.numero_dia DESC LIMIT 1;
  v_initial_session_id:=v_initial.turno_sesion_id;
  v_final_session_id:=v_final.turno_sesion_id;
  v_start_at:=CASE
    WHEN v_retroactive AND v_initial.origen_corte_id IS NOT NULL THEN coalesce(
      (
        SELECT coalesce(
          source_session.corte_operativo_at,
          (
            SELECT max(source_tramo.fin_at)
            FROM public.turno_tramos source_tramo
            WHERE source_tramo.turno_sesion_id=source_session.id
              AND source_tramo.fin_at IS NOT NULL
          ),
          source_cut.confirmado_en
        )
        FROM public.turno_jornada_inventario_cortes source_cut
        JOIN public.turno_sesiones source_session
          ON source_session.id=source_cut.turno_sesion_id
        WHERE source_cut.id=v_initial.origen_corte_id
          AND source_cut.tipo='FINAL'
          AND source_cut.estado='CONFIRMADO'
          AND source_session.turno_id<>v_s.turno_id
      ),
      v_initial.confirmado_en,v_initial.creado_en,v_turno.apertura_real
    )
    ELSE coalesce(v_initial.confirmado_en,v_initial.creado_en,v_turno.apertura_real)
  END;
  v_end_at:=coalesce(v_final.confirmado_en,v_final.creado_en,now());

  RETURN QUERY
  WITH expected AS (
    SELECT period_products.producto_id
    FROM public.bc7_jornada_productos_corte(v_s.id,'INICIAL') period_products
    UNION
    SELECT DISTINCT l.producto_id
    FROM public.turno_jornada_inventario_cortes c
    JOIN public.turno_jornada_inventario_lineas l ON l.corte_id=c.id
    JOIN public.productos root ON root.id=l.producto_id
    WHERE c.turno_sesion_id=v_initial_session_id AND c.tipo='INICIAL'
      AND root.producto_padre_id IS NULL
    UNION
    SELECT DISTINCT coalesce(p.producto_padre_id,p.id)
    FROM public.stock s
    JOIN public.productos p ON p.id=s.producto_id
    JOIN public.productos root ON root.id=coalesce(p.producto_padre_id,p.id)
    WHERE s.almacen_id=v_s.almacen_id AND p.activo=true
      AND root.activo=true AND root.archivado_at IS NULL
      AND root.producto_padre_id IS NULL AND root.created_at<v_cutoff
    UNION
    SELECT DISTINCT coalesce(p.producto_padre_id,p.id)
    FROM public.reinversiones r
    JOIN public.reinversiones_lineas rl ON rl.reinversion_id=r.id
    JOIN public.productos p ON p.id=rl.producto_id
    JOIN public.productos root ON root.id=coalesce(p.producto_padre_id,p.id)
    WHERE r.turno_sesion_id=ANY(v_session_ids) AND r.estado='APROBADA'
      AND root.producto_padre_id IS NULL
    UNION
    SELECT DISTINCT coalesce(p.producto_padre_id,p.id)
    FROM public.transferencias t
    JOIN public.transferencias_lineas tl ON tl.transferencia_id=t.id
    JOIN public.productos p ON p.id=tl.producto_id
    JOIN public.productos root ON root.id=coalesce(p.producto_padre_id,p.id)
    WHERE t.almacen_destino_id=v_s.almacen_id
      AND lower(t.estado)='completada' AND t.fecha>=v_cutoff AND t.fecha<=now()
      AND NOT EXISTS (
        SELECT 1 FROM public.turno_jornada_entradas_vinculadas linked
        WHERE linked.transferencia_id=t.id AND NOT (linked.turno_sesion_id=ANY(v_session_ids))
      )
      AND root.producto_padre_id IS NULL
  ),
  initial_lines AS (
    SELECT l.producto_id AS product_id,
      coalesce(c.cantidad_corregida,l.cantidad_contada)::numeric AS qty
    FROM public.turno_jornada_inventario_lineas l
    LEFT JOIN public.turno_jornada_inventario_correcciones c
      ON c.turno_sesion_id=v_initial_session_id AND c.tipo='INICIAL'
      AND c.producto_id=l.producto_id AND c.vigente
    WHERE l.corte_id=v_initial.id
  ),
  final_lines AS (
    SELECT l.producto_id AS product_id,
      coalesce(c.cantidad_corregida,l.cantidad_contada)::numeric AS qty
    FROM public.turno_jornada_inventario_lineas l
    LEFT JOIN public.turno_jornada_inventario_correcciones c
      ON c.turno_sesion_id=v_final_session_id AND c.tipo='FINAL'
      AND c.producto_id=l.producto_id AND c.vigente
    WHERE l.corte_id=v_final.id
  ),
    movement_events AS (
      SELECT CASE WHEN v_is_retail THEN coalesce(p.producto_padre_id,p.id) ELSE p.id END product_id,
             'TRANSFERENCIA_ENTRADA'::text kind,tl.cantidad::numeric qty
      FROM public.transferencias t
      JOIN public.transferencias_lineas tl ON tl.transferencia_id=t.id
      JOIN public.productos p ON p.id=tl.producto_id
      WHERE t.almacen_destino_id=v_s.almacen_id AND lower(t.estado)='completada'
        AND t.fecha>v_start_at
        AND NOT EXISTS (
          SELECT 1
          FROM public.turno_jornada_entradas_lineas_vinculadas allocated_line
          JOIN public.turno_jornada_entradas_vinculadas allocated_link
            ON allocated_link.id=allocated_line.entrada_vinculada_id
          WHERE allocated_line.transferencia_linea_id=tl.id
            AND NOT (allocated_link.turno_sesion_id=ANY(v_session_ids))
        )
        AND (
          t.fecha<=v_end_at
          OR EXISTS (
            SELECT 1
            FROM public.turno_jornada_entradas_vinculadas linked_override
            JOIN public.turno_jornada_entradas_lineas_vinculadas linked_line
              ON linked_line.entrada_vinculada_id=linked_override.id
            WHERE linked_override.turno_sesion_id=ANY(v_session_ids)
              AND linked_override.transferencia_id=t.id
              AND linked_line.transferencia_linea_id=tl.id
          )
        )
        AND (NOT v_retroactive
          OR (t.fecha AT TIME ZONE coalesce(nullif(v_p.zona_horaria,''),'America/Havana'))::date BETWEEN v_period_start AND v_period_end
          OR EXISTS(
            SELECT 1
            FROM public.turno_jornada_entradas_vinculadas linked
            JOIN public.turno_jornada_entradas_lineas_vinculadas linked_line
              ON linked_line.entrada_vinculada_id=linked.id
            WHERE linked.turno_sesion_id=ANY(v_session_ids)
              AND linked.transferencia_id=t.id
              AND linked_line.transferencia_linea_id=tl.id
          ))
      UNION ALL
      SELECT CASE WHEN v_is_retail THEN coalesce(p.producto_padre_id,p.id) ELSE p.id END,
             'TRANSFERENCIA_SALIDA',tl.cantidad::numeric
      FROM public.transferencias t
      JOIN public.transferencias_lineas tl ON tl.transferencia_id=t.id
      JOIN public.productos p ON p.id=tl.producto_id
      WHERE t.almacen_origen_id=v_s.almacen_id AND lower(t.estado)='completada'
        AND t.fecha>v_start_at AND t.fecha<=v_end_at
      UNION ALL
      SELECT CASE WHEN v_is_retail THEN coalesce(p.producto_padre_id,p.id) ELSE p.id END,
             'COMPRA',lc.cantidad_inicial::numeric
      FROM public.lotes_compra lc
      JOIN public.productos p ON p.id=lc.producto_id
      WHERE lc.almacen_id=v_s.almacen_id AND lower(lc.origen)='compra'
        AND lc.fecha_compra>v_start_at AND lc.fecha_compra<=v_end_at
      UNION ALL
      SELECT CASE WHEN v_is_retail THEN coalesce(p.producto_padre_id,p.id) ELSE p.id END,
             'REINVERSION',rl.cantidad_base::numeric
      FROM public.reinversiones r
      JOIN public.reinversiones_lineas rl ON rl.reinversion_id=r.id
      JOIN public.productos p ON p.id=rl.producto_id
      WHERE r.almacen_id=v_s.almacen_id
        AND r.turno_sesion_id=ANY(v_session_ids)
        AND r.estado='APROBADA' AND r.fecha_revision IS NOT NULL
      UNION ALL
      SELECT CASE WHEN v_is_retail THEN coalesce(p.producto_padre_id,p.id) ELSE p.id END,
             'VALE',vs.cantidad::numeric
      FROM public.vales_salida vs
      JOIN public.productos p ON p.id=vs.producto_id
      WHERE vs.almacen_id=v_s.almacen_id
        AND upper(coalesce(vs.estado,'REGISTRADO')) NOT IN ('PENDIENTE','RECHAZADO','CANCELADO','ANULADO')
        AND vs.fecha>v_start_at AND vs.fecha<=v_end_at
      UNION ALL
      SELECT CASE WHEN v_is_retail THEN coalesce(p.producto_padre_id,p.id) ELSE p.id END,
             'MERMA',m.cantidad::numeric
      FROM public.mermas m
      JOIN public.productos p ON p.id=m.producto_id
      WHERE m.almacen_id=v_s.almacen_id AND m.estado='APROBADA'
        AND (
          m.turno_sesion_id=ANY(v_session_ids)
          OR EXISTS(
            SELECT 1 FROM public.turno_jornada_movimiento_revision mr
            WHERE mr.turno_sesion_id=ANY(v_session_ids)
              AND mr.tipo_movimiento='MERMA'
              AND mr.movimiento_id=m.id
              AND mr.clasificacion='ANTES_CORTE'
          )
        )
        AND (
          (coalesce(m.fecha_revision,m.actualizado_en,m.creado_en)>v_start_at
            AND coalesce(m.fecha_revision,m.actualizado_en,m.creado_en)<=v_end_at
            AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
              WHERE mr.turno_sesion_id=ANY(v_session_ids) AND mr.tipo_movimiento='MERMA'
                AND mr.movimiento_id=m.id AND mr.clasificacion='DESPUES_CORTE'))
          OR (coalesce(m.fecha_revision,m.actualizado_en,m.creado_en)>v_start_at
            AND EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
              WHERE mr.turno_sesion_id=ANY(v_session_ids) AND mr.tipo_movimiento='MERMA'
                AND mr.movimiento_id=m.id AND mr.clasificacion='ANTES_CORTE'))
        )
      UNION ALL
      SELECT CASE WHEN v_is_retail THEN coalesce(p.producto_padre_id,p.id) ELSE p.id END,
             'BAJA',b.cantidad::numeric
      FROM public.bajas b
      JOIN public.productos p ON p.id=b.producto_id
      WHERE b.almacen_id=v_s.almacen_id AND b.estado='APROBADA'
        AND (
          b.turno_sesion_id=ANY(v_session_ids)
          OR EXISTS(
            SELECT 1 FROM public.turno_jornada_movimiento_revision mr
            WHERE mr.turno_sesion_id=ANY(v_session_ids)
              AND mr.tipo_movimiento='BAJA'
              AND mr.movimiento_id=b.id
              AND mr.clasificacion='ANTES_CORTE'
          )
        )
        AND (
          (coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)>v_start_at
            AND coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)<=v_end_at
            AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
              WHERE mr.turno_sesion_id=ANY(v_session_ids) AND mr.tipo_movimiento='BAJA'
                AND mr.movimiento_id=b.id AND mr.clasificacion='DESPUES_CORTE'))
          OR (coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)>v_start_at
            AND EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
              WHERE mr.turno_sesion_id=ANY(v_session_ids) AND mr.tipo_movimiento='BAJA'
                AND mr.movimiento_id=b.id AND mr.clasificacion='ANTES_CORTE'))
        )
    ),
  movement_products AS (
    SELECT DISTINCT product_id FROM movement_events
  ),
  eligible_product_candidates AS (
    SELECT expected.producto_id FROM expected
    UNION SELECT product_id FROM final_lines
    UNION SELECT product_id FROM movement_products
  ),
  eligible AS (
    SELECT e.producto_id
    FROM eligible_product_candidates e
    LEFT JOIN initial_lines i ON i.product_id=e.producto_id
    LEFT JOIN final_lines f ON f.product_id=e.producto_id
    LEFT JOIN movement_products m ON m.product_id=e.producto_id
    WHERE coalesce(i.qty,0)<>0
       OR coalesce(f.qty,0)<>0
       OR m.product_id IS NOT NULL
  )
  SELECT eligible.producto_id
  FROM eligible
  ORDER BY eligible.producto_id;
END;
$function$


CREATE OR REPLACE FUNCTION public.bc7_liquidacion_inventario_jornada(p_turno_sesion_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_p public.turno_jornada_programacion;
  v_turno public.turnos;
  v_initial public.turno_jornada_inventario_cortes;
  v_final public.turno_jornada_inventario_cortes;
  v_is_retail boolean:=false;
  v_retroactive boolean:=false;
  v_start_at timestamptz;
  v_end_at timestamptz;
  v_rate numeric;
  v_lines jsonb:='[]'::jsonb;
  v_total_units numeric:=0;
  v_sales_total numeric;
  v_priced_lines integer:=0;
  v_total_lines integer:=0;
  v_negative_lines integer:=0;
  v_missing_price_sold integer:=0;
  v_expenses numeric:=0;
  v_reinvestments numeric:=0;
  v_daily_cash numeric:=0;
  v_daily_pending integer:=0;
  v_daily_expected integer:=0;
  v_daily_approved integer:=0;
  v_daily_missing integer:=0;
  v_pending_expenses integer:=0;
  v_pending_reinvestments integer:=0;
  v_pending_adjustments integer:=0;
  v_pending_post integer:=0;
  v_final_declared numeric;
  v_final_counted numeric;
  v_final_cash_state text;
  v_salary numeric;
  v_expected_cash numeric;
  v_cash_received numeric;
  v_difference numeric;
  v_complete boolean:=false;
  v_negative_details jsonb:='[]'::jsonb;
  v_session_ids uuid[];
  v_initial_session_id uuid;
  v_final_session_id uuid;
  v_period_start date;
  v_period_end date;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Debes iniciar sesión.' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_s FROM public.turno_sesiones WHERE id=p_turno_sesion_id;
  IF NOT FOUND OR v_s.bloque<>'JORNADA' OR v_s.jornada_programacion_id IS NULL THEN
    RAISE EXCEPTION 'La sesión no corresponde a una jornada registrada.' USING ERRCODE='23503';
  END IF;
  IF NOT public.bc_actor_is_admin() AND (
    NOT public.tiene_permiso('turnos','ver')
    OR NOT EXISTS(SELECT 1 FROM public.turno_asignaciones a
      WHERE a.turno_sesion_id=v_s.id AND a.usuario_id=auth.uid() AND a.retirado_at IS NULL)
  ) THEN RAISE EXCEPTION 'Solo el responsable asignado o ADMIN puede consultar esta liquidación.' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_p FROM public.turno_jornada_programacion WHERE id=v_s.jornada_programacion_id;
  SELECT * INTO v_turno FROM public.turnos WHERE id=v_s.turno_id;
  SELECT coalesce(bool_or(ps.apertura_retroactiva),false) INTO v_retroactive
  FROM public.turno_sesiones ps WHERE ps.turno_id=v_s.turno_id AND ps.bloque='JORNADA';
  SELECT (a.tipo='minorista') INTO v_is_retail FROM public.almacenes a WHERE a.id=v_s.almacen_id;
  IF NOT v_is_retail THEN
    RETURN jsonb_build_object('aplica',false,'motivo','La liquidación por diferencia de inventario está habilitada para almacenes minoristas.');
  END IF;
  SELECT array_agg(ps.id ORDER BY ps.numero_dia),(array_agg(ps.id ORDER BY ps.numero_dia))[1],
         (array_agg(ps.id ORDER BY ps.numero_dia DESC))[1]
    INTO v_session_ids,v_initial_session_id,v_final_session_id
  FROM public.turno_sesiones ps WHERE ps.turno_id=v_s.turno_id AND ps.bloque='JORNADA' AND ps.estado<>'CANCELADA';
  SELECT min(pp.fecha),max(coalesce(pp.fecha_fin,pp.fecha)) INTO v_period_start,v_period_end
  FROM public.turno_jornada_programacion pp WHERE pp.turno_id=v_s.turno_id AND pp.trabaja=true AND pp.estado<>'CANCELADA';
  SELECT c.* INTO v_initial FROM public.turno_jornada_inventario_cortes c
  JOIN public.turno_sesiones cs ON cs.id=c.turno_sesion_id
  WHERE cs.turno_id=v_s.turno_id AND c.tipo='INICIAL' AND c.estado='CONFIRMADO'
  ORDER BY cs.numero_dia ASC LIMIT 1;
  SELECT c.* INTO v_final FROM public.turno_jornada_inventario_cortes c
  JOIN public.turno_sesiones cs ON cs.id=c.turno_sesion_id
  WHERE cs.turno_id=v_s.turno_id AND c.tipo='FINAL' AND c.estado='CONFIRMADO'
  ORDER BY cs.numero_dia DESC LIMIT 1;
  v_initial_session_id:=v_initial.turno_sesion_id;
  v_final_session_id:=v_final.turno_sesion_id;
  v_start_at:=CASE
    WHEN v_retroactive AND v_initial.origen_corte_id IS NOT NULL THEN coalesce(
      (
        SELECT coalesce(
          source_session.corte_operativo_at,
          (
            SELECT max(source_tramo.fin_at)
            FROM public.turno_tramos source_tramo
            WHERE source_tramo.turno_sesion_id=source_session.id
              AND source_tramo.fin_at IS NOT NULL
          ),
          source_cut.confirmado_en
        )
        FROM public.turno_jornada_inventario_cortes source_cut
        JOIN public.turno_sesiones source_session
          ON source_session.id=source_cut.turno_sesion_id
        WHERE source_cut.id=v_initial.origen_corte_id
          AND source_cut.tipo='FINAL'
          AND source_cut.estado='CONFIRMADO'
          AND source_session.turno_id<>v_s.turno_id
      ),
      v_initial.confirmado_en,v_initial.creado_en,v_turno.apertura_real
    )
    ELSE coalesce(v_initial.confirmado_en,v_initial.creado_en,v_turno.apertura_real)
  END;
  v_end_at:=coalesce(v_final.confirmado_en,v_final.creado_en,now());
  v_rate:=v_p.salario_porcentaje;

  -- Approved Bajas/Mermas registered or approved after the immutable final cut
  -- require an explicit Owner decision before sales/salary can be calculated.
  SELECT count(*)::integer INTO v_pending_post
  FROM (
    SELECT b.id FROM public.bajas b
    WHERE b.turno_sesion_id=ANY(v_session_ids) AND b.estado='APROBADA'
      AND coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)>v_end_at
      AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
        WHERE mr.turno_sesion_id=ANY(v_session_ids) AND mr.tipo_movimiento='BAJA' AND mr.movimiento_id=b.id)
    UNION ALL
    SELECT m.id FROM public.mermas m
    WHERE m.turno_sesion_id=ANY(v_session_ids) AND m.estado='APROBADA'
      AND coalesce(m.fecha_revision,m.actualizado_en,m.creado_en)>v_end_at
      AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
        WHERE mr.turno_sesion_id=ANY(v_session_ids) AND mr.tipo_movimiento='MERMA' AND mr.movimiento_id=m.id)
  ) unresolved;

  WITH initial_lines AS (
    SELECT l.producto_id AS product_id,
      coalesce(c.cantidad_corregida,l.cantidad_contada)::numeric AS qty
    FROM public.turno_jornada_inventario_lineas l
    LEFT JOIN public.turno_jornada_inventario_correcciones c
      ON c.turno_sesion_id=v_initial_session_id AND c.tipo='INICIAL'
      AND c.producto_id=l.producto_id AND c.vigente
    WHERE l.corte_id=v_initial.id
  ),
  final_lines AS (
    SELECT l.producto_id AS product_id,
      coalesce(c.cantidad_corregida,l.cantidad_contada)::numeric AS qty,
      l.cantidad_contada::numeric AS original_qty,
      c.cantidad_corregida AS corrected_qty
    FROM public.turno_jornada_inventario_lineas l
    LEFT JOIN public.turno_jornada_inventario_correcciones c
      ON c.turno_sesion_id=v_final_session_id AND c.tipo='FINAL'
      AND c.producto_id=l.producto_id AND c.vigente
    WHERE l.corte_id=v_final.id
  ),
  movement_events AS (
    SELECT CASE WHEN v_is_retail THEN coalesce(p.producto_padre_id,p.id) ELSE p.id END product_id,
           'TRANSFERENCIA_ENTRADA'::text kind,tl.cantidad::numeric qty
    FROM public.transferencias t
    JOIN public.transferencias_lineas tl ON tl.transferencia_id=t.id
    JOIN public.productos p ON p.id=tl.producto_id
    WHERE t.almacen_destino_id=v_s.almacen_id AND lower(t.estado)='completada'
      AND t.fecha>v_start_at
      AND NOT EXISTS (
        SELECT 1
        FROM public.turno_jornada_entradas_lineas_vinculadas allocated_line
        JOIN public.turno_jornada_entradas_vinculadas allocated_link
          ON allocated_link.id=allocated_line.entrada_vinculada_id
        WHERE allocated_line.transferencia_linea_id=tl.id
          AND NOT (allocated_link.turno_sesion_id=ANY(v_session_ids))
      )
      AND (
        t.fecha<=v_end_at
        OR EXISTS (
          SELECT 1
          FROM public.turno_jornada_entradas_vinculadas linked_override
          JOIN public.turno_jornada_entradas_lineas_vinculadas linked_line
            ON linked_line.entrada_vinculada_id=linked_override.id
          WHERE linked_override.turno_sesion_id=ANY(v_session_ids)
            AND linked_override.transferencia_id=t.id
            AND linked_line.transferencia_linea_id=tl.id
        )
      )
      AND (NOT v_retroactive
        OR (t.fecha AT TIME ZONE coalesce(nullif(v_p.zona_horaria,''),'America/Havana'))::date BETWEEN v_period_start AND v_period_end
        OR EXISTS(
          SELECT 1
          FROM public.turno_jornada_entradas_vinculadas linked
          JOIN public.turno_jornada_entradas_lineas_vinculadas linked_line
            ON linked_line.entrada_vinculada_id=linked.id
          WHERE linked.turno_sesion_id=ANY(v_session_ids)
            AND linked.transferencia_id=t.id
            AND linked_line.transferencia_linea_id=tl.id
        ))
    UNION ALL
    SELECT CASE WHEN v_is_retail THEN coalesce(p.producto_padre_id,p.id) ELSE p.id END,
           'TRANSFERENCIA_SALIDA',tl.cantidad::numeric
    FROM public.transferencias t
    JOIN public.transferencias_lineas tl ON tl.transferencia_id=t.id
    JOIN public.productos p ON p.id=tl.producto_id
    WHERE t.almacen_origen_id=v_s.almacen_id AND lower(t.estado)='completada'
      AND t.fecha>v_start_at AND t.fecha<=v_end_at
    UNION ALL
    SELECT CASE WHEN v_is_retail THEN coalesce(p.producto_padre_id,p.id) ELSE p.id END,
           'COMPRA',lc.cantidad_inicial::numeric
    FROM public.lotes_compra lc
    JOIN public.productos p ON p.id=lc.producto_id
    WHERE lc.almacen_id=v_s.almacen_id AND lower(lc.origen)='compra'
      AND lc.fecha_compra>v_start_at AND lc.fecha_compra<=v_end_at
    UNION ALL
    SELECT CASE WHEN v_is_retail THEN coalesce(p.producto_padre_id,p.id) ELSE p.id END,
           'REINVERSION',rl.cantidad_base::numeric
    FROM public.reinversiones r
    JOIN public.reinversiones_lineas rl ON rl.reinversion_id=r.id
    JOIN public.productos p ON p.id=rl.producto_id
    WHERE r.almacen_id=v_s.almacen_id
      AND r.turno_sesion_id=ANY(v_session_ids)
      AND r.estado='APROBADA' AND r.fecha_revision IS NOT NULL
    UNION ALL
    SELECT CASE WHEN v_is_retail THEN coalesce(p.producto_padre_id,p.id) ELSE p.id END,
           'VALE',vs.cantidad::numeric
    FROM public.vales_salida vs
    JOIN public.productos p ON p.id=vs.producto_id
    WHERE vs.almacen_id=v_s.almacen_id
      AND upper(coalesce(vs.estado,'REGISTRADO')) NOT IN ('PENDIENTE','RECHAZADO','CANCELADO','ANULADO')
      AND vs.fecha>v_start_at AND vs.fecha<=v_end_at
    UNION ALL
    SELECT CASE WHEN v_is_retail THEN coalesce(p.producto_padre_id,p.id) ELSE p.id END,
           'MERMA',m.cantidad::numeric
    FROM public.mermas m
    JOIN public.productos p ON p.id=m.producto_id
    WHERE m.almacen_id=v_s.almacen_id AND m.estado='APROBADA'
      AND (
        m.turno_sesion_id=ANY(v_session_ids)
        OR EXISTS(
          SELECT 1 FROM public.turno_jornada_movimiento_revision mr
          WHERE mr.turno_sesion_id=ANY(v_session_ids)
            AND mr.tipo_movimiento='MERMA'
            AND mr.movimiento_id=m.id
            AND mr.clasificacion='ANTES_CORTE'
        )
      )
      AND (
        (coalesce(m.fecha_revision,m.actualizado_en,m.creado_en)>v_start_at
          AND coalesce(m.fecha_revision,m.actualizado_en,m.creado_en)<=v_end_at
          AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
            WHERE mr.turno_sesion_id=ANY(v_session_ids) AND mr.tipo_movimiento='MERMA'
              AND mr.movimiento_id=m.id AND mr.clasificacion='DESPUES_CORTE'))
        OR (coalesce(m.fecha_revision,m.actualizado_en,m.creado_en)>v_start_at
          AND EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
            WHERE mr.turno_sesion_id=ANY(v_session_ids) AND mr.tipo_movimiento='MERMA'
              AND mr.movimiento_id=m.id AND mr.clasificacion='ANTES_CORTE'))
      )
    UNION ALL
    SELECT CASE WHEN v_is_retail THEN coalesce(p.producto_padre_id,p.id) ELSE p.id END,
           'BAJA',b.cantidad::numeric
    FROM public.bajas b
    JOIN public.productos p ON p.id=b.producto_id
    WHERE b.almacen_id=v_s.almacen_id AND b.estado='APROBADA'
      AND (
        b.turno_sesion_id=ANY(v_session_ids)
        OR EXISTS(
          SELECT 1 FROM public.turno_jornada_movimiento_revision mr
          WHERE mr.turno_sesion_id=ANY(v_session_ids)
            AND mr.tipo_movimiento='BAJA'
            AND mr.movimiento_id=b.id
            AND mr.clasificacion='ANTES_CORTE'
        )
      )
      AND (
        (coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)>v_start_at
          AND coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)<=v_end_at
          AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
            WHERE mr.turno_sesion_id=ANY(v_session_ids) AND mr.tipo_movimiento='BAJA'
              AND mr.movimiento_id=b.id AND mr.clasificacion='DESPUES_CORTE'))
        OR (coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)>v_start_at
          AND EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
            WHERE mr.turno_sesion_id=ANY(v_session_ids) AND mr.tipo_movimiento='BAJA'
              AND mr.movimiento_id=b.id AND mr.clasificacion='ANTES_CORTE'))
      )
  ),
  movement_totals AS (
    SELECT product_id,
      coalesce(sum(qty) FILTER(WHERE kind='TRANSFERENCIA_ENTRADA'),0) transfer_in,
      coalesce(sum(qty) FILTER(WHERE kind='COMPRA'),0) purchases_in,
      coalesce(sum(qty) FILTER(WHERE kind='REINVERSION'),0) reinvestment_in,
      coalesce(sum(qty) FILTER(WHERE kind='TRANSFERENCIA_SALIDA'),0) transfer_out,
      coalesce(sum(qty) FILTER(WHERE kind='VALE'),0) vales_out,
      coalesce(sum(qty) FILTER(WHERE kind='MERMA'),0) merma_out,
      coalesce(sum(qty) FILTER(WHERE kind='BAJA'),0) bajas_out
    FROM movement_events GROUP BY product_id
  ),
  price_info AS (
    SELECT p.id product_id,p.nombre,p.unidad,
      CASE
        WHEN coalesce(historical_price.precio_venta_unitario,0)>0
          THEN historical_price.precio_venta_unitario
        WHEN coalesce(persistent_values.precio_venta_unitario,0)>0 THEN persistent_values.precio_venta_unitario
        WHEN coalesce(p.precio_normal,0)>0 THEN p.precio_normal
        WHEN count(ch.id)>0
          AND count(coalesce(child_persistent_values.precio_venta_unitario,ch.precio_normal))=count(ch.id)
          AND min(coalesce(child_persistent_values.precio_venta_unitario,ch.precio_normal))=max(coalesce(child_persistent_values.precio_venta_unitario,ch.precio_normal))
          AND min(coalesce(child_persistent_values.precio_venta_unitario,ch.precio_normal))>0 THEN min(coalesce(child_persistent_values.precio_venta_unitario,ch.precio_normal))
        ELSE NULL
      END precio_unitario,
      CASE
        WHEN coalesce(historical_price.precio_venta_unitario,0)>0 THEN 'PRECIO_HISTORICO_JORNADA'
        WHEN coalesce(persistent_values.precio_venta_unitario,0)>0 THEN 'PRECIO_PRODUCTO_VIGENTE'
        WHEN coalesce(p.precio_normal,0)>0 THEN 'PRECIO_FAMILIA'
        WHEN count(ch.id)>0
          AND count(coalesce(child_persistent_values.precio_venta_unitario,ch.precio_normal))=count(ch.id)
          AND min(coalesce(child_persistent_values.precio_venta_unitario,ch.precio_normal))=max(coalesce(child_persistent_values.precio_venta_unitario,ch.precio_normal))
          AND min(coalesce(child_persistent_values.precio_venta_unitario,ch.precio_normal))>0 THEN 'PRECIO_VARIANTES_UNIFORME'
        WHEN count(ch.id)>0 THEN 'PRECIO_VARIANTES_DIFERENTE_O_INCOMPLETO'
        ELSE 'SIN_PRECIO'
      END estado_precio
    FROM public.productos p
    LEFT JOIN LATERAL (
      SELECT correction.precio_venta_unitario
      FROM public.turno_jornada_valores_correcciones correction
      WHERE correction.turno_sesion_id=ANY(v_session_ids)
        AND correction.producto_id=p.id
        AND correction.vigente
      ORDER BY correction.creado_en DESC,correction.id DESC
      LIMIT 1
    ) historical_price ON true
    LEFT JOIN LATERAL (
      SELECT h.precio_venta_unitario
      FROM public.productos_valores_historial h
      WHERE h.producto_id=p.id
        AND h.effective_at <= coalesce(v_initial.confirmado_en,v_start_at,now())
      ORDER BY h.effective_at DESC,h.creado_en DESC,h.id DESC
      LIMIT 1
    ) persistent_values ON true
    LEFT JOIN public.productos ch ON ch.producto_padre_id=p.id AND ch.activo=true
    LEFT JOIN LATERAL (
      SELECT h.precio_venta_unitario
      FROM public.productos_valores_historial h
      WHERE h.producto_id=ch.id
        AND h.effective_at <= coalesce(v_initial.confirmado_en,v_start_at,now())
      ORDER BY h.effective_at DESC,h.creado_en DESC,h.id DESC
      LIMIT 1
    ) child_persistent_values ON true
    WHERE p.activo=true AND p.producto_padre_id IS NULL
    GROUP BY p.id,p.nombre,p.unidad,p.precio_normal,
      historical_price.precio_venta_unitario,persistent_values.precio_venta_unitario
  ),
  all_product_ids AS (
    SELECT product_id FROM initial_lines
    UNION SELECT product_id FROM final_lines
    UNION SELECT product_id FROM movement_totals
  ),
  eligible_product_ids AS (
    SELECT ids.product_id
    FROM all_product_ids ids
    LEFT JOIN initial_lines i ON i.product_id=ids.product_id
    LEFT JOIN final_lines f ON f.product_id=ids.product_id
    LEFT JOIN movement_totals mt ON mt.product_id=ids.product_id
    WHERE coalesce(i.qty,0)<>0
       OR coalesce(f.qty,0)<>0
       OR mt.product_id IS NOT NULL
  ),
  calculated AS (
    SELECT ids.product_id,coalesce(pi.nombre,p.nombre) nombre,coalesce(pi.unidad,p.unidad) unidad,
      coalesce(i.qty,0) initial_qty,coalesce(f.qty,0) final_qty,
      f.original_qty final_qty_original,f.corrected_qty final_qty_corrected,
      coalesce(mt.transfer_in,0) transfer_in,coalesce(mt.purchases_in,0) purchases_in,
      coalesce(mt.reinvestment_in,0) reinvestment_in,coalesce(mt.transfer_out,0) transfer_out,
      coalesce(mt.vales_out,0) vales_out,coalesce(mt.merma_out,0) merma_out,coalesce(mt.bajas_out,0) bajas_out,
      (coalesce(i.qty,0)+coalesce(mt.transfer_in,0)+coalesce(mt.purchases_in,0)+coalesce(mt.reinvestment_in,0)
        -coalesce(mt.transfer_out,0)-coalesce(mt.vales_out,0)-coalesce(mt.merma_out,0)-coalesce(mt.bajas_out,0)-coalesce(f.qty,0)) sold_qty,
      pi.precio_unitario,pi.estado_precio
    FROM eligible_product_ids ids
    JOIN public.productos p ON p.id=ids.product_id
    LEFT JOIN price_info pi ON pi.product_id=ids.product_id
    LEFT JOIN initial_lines i ON i.product_id=ids.product_id
    LEFT JOIN final_lines f ON f.product_id=ids.product_id
    LEFT JOIN movement_totals mt ON mt.product_id=ids.product_id
  )
  SELECT count(*),
         count(*) FILTER(WHERE (precio_unitario IS NOT NULL AND sold_qty>=0) OR sold_qty=0),
         count(*) FILTER(WHERE sold_qty<0),
         count(*) FILTER(WHERE precio_unitario IS NULL AND sold_qty>0),
         coalesce(sum(sold_qty),0),
         CASE WHEN count(*) FILTER(WHERE (precio_unitario IS NULL AND sold_qty>0) OR sold_qty<0)>0 THEN NULL
              ELSE round(coalesce(sum(sold_qty*precio_unitario),0),2) END,
         coalesce(jsonb_agg(jsonb_build_object(
           'producto_id',product_id,'nombre',nombre,'unidad',unidad,
           'inventario_inicial',initial_qty,'transferencias_entrada',transfer_in,
           'compras',purchases_in,'reinversiones_entrada',reinvestment_in,
           'transferencias_salida',transfer_out,'vales_salida',vales_out,
           'mermas_aprobadas',merma_out,'bajas_aprobadas',bajas_out,
           'inventario_final',final_qty,'inventario_final_original',final_qty_original,
           'inventario_final_corregido',final_qty_corrected,'unidades_vendidas',sold_qty,
           'precio_unitario',precio_unitario,'estado_precio',estado_precio,
           'importe_estimado',CASE WHEN precio_unitario IS NOT NULL AND sold_qty>=0 THEN round(sold_qty*precio_unitario,2) ELSE NULL END
         ) ORDER BY nombre,product_id),'[]'::jsonb)
    INTO v_total_lines,v_priced_lines,v_negative_lines,v_missing_price_sold,v_total_units,v_sales_total,v_lines
  FROM calculated;

  -- Each change is a physical stock checkpoint. The units no longer present at that checkpoint
  -- are valued at the price that was active immediately before it. The remaining units sold
  -- during the Jornada use the latest applied price.
  IF EXISTS(
    SELECT 1 FROM public.turno_jornada_cambios_precio c
    WHERE c.turno_sesion_id=ANY(v_session_ids) AND c.estado='APLICADO'
  ) THEN
    WITH price_totals AS (
      SELECT c.producto_id,
        sum(c.unidades_vendidas_precio_anterior)::numeric AS old_price_units,
        round(sum(c.unidades_vendidas_precio_anterior*c.precio_anterior),2) AS old_price_amount,
        (array_agg(c.precio_nuevo ORDER BY c.confirmado_en DESC,c.id DESC))[1] AS latest_price,
        jsonb_agg(jsonb_build_object(
          'precio_anterior',c.precio_anterior,
          'precio_nuevo',c.precio_nuevo,
          'stock_sistema',c.stock_sistema,
          'stock_contado',c.stock_contado,
          'unidades_vendidas_precio_anterior',c.unidades_vendidas_precio_anterior,
          'confirmado_en',c.confirmado_en
        ) ORDER BY c.confirmado_en,c.id) AS price_changes
      FROM public.turno_jornada_cambios_precio c
      WHERE c.turno_sesion_id=ANY(v_session_ids) AND c.estado='APLICADO'
      GROUP BY c.producto_id
    ),
    repriced AS (
      SELECT x.value AS line,pt.producto_id,
        coalesce((x.value->>'unidades_vendidas')::numeric,0) AS sold_qty,
        pt.old_price_units,pt.old_price_amount,pt.latest_price,pt.price_changes,
        CASE
          WHEN pt.producto_id IS NULL THEN nullif(x.value->>'importe_estimado','')::numeric
          WHEN coalesce((x.value->>'unidades_vendidas')::numeric,0)<pt.old_price_units-0.0001 THEN NULL
          WHEN coalesce((x.value->>'unidades_vendidas')::numeric,0)<0 THEN NULL
          ELSE round(pt.old_price_amount
            + greatest(0,(x.value->>'unidades_vendidas')::numeric-pt.old_price_units)*pt.latest_price,2)
        END AS repriced_amount,
        pt.producto_id IS NOT NULL
          AND coalesce((x.value->>'unidades_vendidas')::numeric,0)<pt.old_price_units-0.0001 AS inconsistent
      FROM jsonb_array_elements(coalesce(v_lines,'[]'::jsonb)) x(value)
      LEFT JOIN price_totals pt ON pt.producto_id=(x.value->>'producto_id')::uuid
    )
    SELECT
      coalesce(jsonb_agg(
        line || CASE WHEN producto_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
          'precio_unitario',latest_price,
          'estado_precio','PRECIO_CAMBIADO_CON_CONTEO',
          'precio_cambios_aplicado',true,
          'precio_cambios',price_changes,
          'precio_tramos_inconsistentes',inconsistent,
          'importe_estimado',repriced_amount
        ) END ORDER BY line->>'nombre'
      ),'[]'::jsonb),
      count(*),
      count(*) FILTER(WHERE (repriced_amount IS NOT NULL AND sold_qty>=0) OR sold_qty=0),
      count(*) FILTER(WHERE sold_qty<0),
      count(*) FILTER(WHERE sold_qty>0 AND repriced_amount IS NULL),
      coalesce(sum(sold_qty),0),
      CASE WHEN count(*) FILTER(WHERE (repriced_amount IS NULL AND sold_qty>0) OR sold_qty<0)>0
        THEN NULL ELSE round(coalesce(sum(repriced_amount),0),2) END
    INTO v_lines,v_total_lines,v_priced_lines,v_negative_lines,
         v_missing_price_sold,v_total_units,v_sales_total
    FROM repriced;
  END IF;

  -- Do not present provisional sales or salary as if the missing final stock were zero.
  IF v_initial.id IS NULL OR v_final.id IS NULL THEN
    v_total_lines:=0;
    v_priced_lines:=0;
    v_negative_lines:=0;
    v_missing_price_sold:=0;
    v_total_units:=NULL;
    v_sales_total:=NULL;
    v_lines:='[]'::jsonb;
  END IF;

  SELECT coalesce(sum(g.monto) FILTER(WHERE g.estado='APROBADO'),0),
         count(*) FILTER(WHERE g.estado='PENDIENTE')
    INTO v_expenses,v_pending_expenses
  FROM public.gastos g WHERE g.turno_sesion_id=ANY(v_session_ids) AND g.estado IN ('APROBADO','PENDIENTE');
  SELECT coalesce(sum(r.total) FILTER(WHERE r.estado='APROBADA'),0),
         count(*) FILTER(WHERE r.estado='PENDIENTE')
    INTO v_reinvestments,v_pending_reinvestments
  FROM public.reinversiones r
  WHERE r.almacen_id=v_s.almacen_id
    AND r.turno_sesion_id=ANY(v_session_ids)
    AND r.estado IN ('APROBADA','PENDIENTE');
  SELECT count(*) INTO v_pending_adjustments
  FROM (
    SELECT 1 FROM public.mermas m WHERE m.turno_sesion_id=ANY(v_session_ids) AND m.estado='PENDIENTE'
    UNION ALL
    SELECT 1 FROM public.bajas b WHERE b.turno_sesion_id=ANY(v_session_ids) AND b.estado='PENDIENTE'
  ) pending;
  SELECT count(DISTINCT wd.day_value)::integer INTO v_daily_expected
  FROM public.turno_jornada_programacion pp
  CROSS JOIN LATERAL generate_series(pp.fecha::timestamp,coalesce(pp.fecha_fin,pp.fecha)::timestamp,interval '1 day') wd(day_value)
  WHERE pp.turno_id=v_s.turno_id AND pp.trabaja=true AND pp.estado<>'CANCELADA';
  SELECT coalesce(sum(e.monto_aprobado) FILTER(WHERE e.estado='APROBADA'),0),
         count(*) FILTER(WHERE e.estado='PENDIENTE'),
         count(DISTINCT e.fecha) FILTER(WHERE e.estado='APROBADA')
    INTO v_daily_cash,v_daily_pending,v_daily_approved
  FROM public.turno_jornada_entregas_diarias e JOIN public.turno_sesiones ps ON ps.id=e.turno_sesion_id
  WHERE ps.turno_id=v_s.turno_id AND ps.bloque='JORNADA'
    AND e.fecha BETWEEN v_period_start AND v_period_end;
  v_daily_missing:=greatest(0,v_daily_expected-v_daily_approved);
  -- Every daily cash amount approved by the Owner is the verified cash received.
  -- A second aggregate physical count is not part of the retail Jornada workflow.
  v_final_declared:=coalesce(v_daily_cash,0);
  v_final_counted:=NULL;
  v_final_cash_state:=CASE
    WHEN v_daily_expected>0
      AND v_daily_approved=v_daily_expected
      AND v_daily_pending=0
      AND v_daily_missing=0
    THEN 'APROBADA'
    ELSE 'PENDIENTE'
  END;

  v_salary:=CASE WHEN v_rate IS NOT NULL AND v_sales_total IS NOT NULL
    THEN round(v_sales_total*v_rate/100,2) ELSE NULL END;
  v_cash_received:=CASE
    WHEN v_daily_expected>0
      AND v_daily_approved=v_daily_expected
      AND v_daily_pending=0
      AND v_daily_missing=0
    THEN coalesce(v_daily_cash,0)
    ELSE NULL
  END;
  v_expected_cash:=CASE WHEN v_sales_total IS NOT NULL
    THEN round(v_sales_total-v_expenses-v_reinvestments,2) ELSE NULL END;
  v_difference:=CASE WHEN v_cash_received IS NOT NULL AND v_expected_cash IS NOT NULL
    THEN round(v_expected_cash-v_cash_received,2) ELSE NULL END;
  -- Keep the physical inventory rows visible even while post-cutoff
  -- movements await Owner classification. Preserve a separate diagnostic
  -- for negative calculated sales, but never expose provisional sales/cash.
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'producto_id',x.value->'producto_id',
    'nombre',x.value->'nombre',
    'unidades_vendidas',x.value->'unidades_vendidas',
    'inventario_inicial',x.value->'inventario_inicial',
    'transferencias_entrada',x.value->'transferencias_entrada',
    'compras',x.value->'compras',
    'reinversiones_entrada',x.value->'reinversiones_entrada',
    'transferencias_salida',x.value->'transferencias_salida',
    'vales_salida',x.value->'vales_salida',
    'mermas_aprobadas',x.value->'mermas_aprobadas',
    'bajas_aprobadas',x.value->'bajas_aprobadas',
    'inventario_final',x.value->'inventario_final',
    'inventario_final_original',x.value->'inventario_final_original',
    'inventario_final_corregido',x.value->'inventario_final_corregido'
  ) ORDER BY x.value->>'nombre'),'[]'::jsonb)
  INTO v_negative_details
  FROM jsonb_array_elements(coalesce(v_lines,'[]'::jsonb)) x(value)
  WHERE coalesce((x.value->>'unidades_vendidas')::numeric,0)<0;

  IF v_pending_post>0 THEN
    v_total_units:=NULL;
    v_sales_total:=NULL;
    v_salary:=NULL;
    v_expected_cash:=NULL;
    v_difference:=NULL;
    SELECT coalesce(jsonb_agg(
      x.value - ARRAY['unidades_vendidas','importe_estimado']
      ORDER BY x.value->>'nombre'
    ),'[]'::jsonb)
    INTO v_lines
    FROM jsonb_array_elements(coalesce(v_lines,'[]'::jsonb)) x(value);
  END IF;
  v_complete:=v_initial.id IS NOT NULL AND v_final.id IS NOT NULL
    AND v_total_lines>0 AND v_priced_lines=v_total_lines AND v_missing_price_sold=0 AND v_negative_lines=0
    AND v_rate IS NOT NULL AND v_daily_pending=0 AND v_daily_missing=0
    AND v_pending_expenses=0 AND v_pending_reinvestments=0 AND v_pending_adjustments=0
    AND v_pending_post=0
    AND v_cash_received IS NOT NULL;

  RETURN jsonb_build_object(
    'aplica',true,'calculable',v_complete,
    'formula','Inicial + entradas (transferencias/compras/reinversiones) - salidas aprobadas (transferencias/vales/mermas/bajas) - final = unidades vendidas; valoradas al precio histórico de la jornada cuando esté registrado y, en su defecto, al precio normal del catálogo.',
    'lineas',v_lines,'unidades_vendidas',v_total_units,
    'ventas_estimadas',v_sales_total,'salario_porcentaje',v_rate,'salario_calculado',v_salary,
    'gastos_aprobados',v_expenses,'reinversiones_aprobadas',v_reinvestments,
    'entregas_diarias_aprobadas',v_daily_cash,'entregas_diarias_pendientes',v_daily_pending,'entregas_diarias_faltantes',v_daily_missing,
    'dinero_final_declarado',v_final_declared,'dinero_final_contado',v_final_counted,
    'estado_dinero_final',v_final_cash_state,'dinero_recogido_total',v_cash_received,
    'efectivo_esperado_despues_de_gastos_reinversiones',v_expected_cash,
    'efectivo_esperado_despues_de_gastos_reinversiones_salario',v_expected_cash,
    'formula_efectivo','Ventas - gastos aprobados - reinversiones aprobadas. El salario se acumula y paga por separado; no se descuenta de esta caja.',
    'diferencia',v_difference,
    'faltan_cortes',NOT(v_initial.id IS NOT NULL AND v_final.id IS NOT NULL),
    'familias_sin_precio',v_missing_price_sold,
    'familias_con_vendidas_negativas',v_negative_lines,
    'familias_vendidas_negativas_detalle',v_negative_details,
    'movimientos_posteriores_pendientes',v_pending_post,
    'pendientes',jsonb_build_object(
      'gastos',v_pending_expenses,'reinversiones',v_pending_reinvestments,
      'ajustes',v_pending_adjustments,'movimientos_posteriores_corte',v_pending_post,
      'entregas_diarias',v_daily_pending,'entregas_diarias_faltantes',v_daily_missing
    )
  );
END;
$function$


CREATE OR REPLACE FUNCTION public.bc7_estado_confirmaciones_jornada(p_turno_sesion_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_p public.turno_jornada_programacion;
  v_gastos boolean:=false;
  v_reinversiones boolean:=false;
  v_bajas boolean:=false;
  v_final boolean:=false;
  v_lista_conteo boolean:=false;
  v_lista_calculo boolean:=false;
  v_cash_state text;
  v_cash_declared boolean:=false;
  v_cash_registered boolean:=false;
  v_cash_tranche_id uuid;
  v_cash_actor_id uuid;
  v_daily_expected integer:=0;
  v_daily_registered integer:=0;
  v_daily_approved integer:=0;
  v_daily_pending integer:=0;
  v_liquidacion jsonb;
  v_phase text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión.' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_s FROM public.turno_sesiones WHERE id=p_turno_sesion_id;
  IF NOT FOUND OR v_s.bloque<>'JORNADA' THEN
    RAISE EXCEPTION 'La sesión no corresponde a una Jornada.' USING ERRCODE='23503';
  END IF;
  IF NOT public.bc_actor_is_admin() AND (
    NOT public.tiene_permiso('turnos','ver')
    OR NOT EXISTS(
      SELECT 1 FROM public.turno_asignaciones a
      WHERE a.turno_sesion_id=v_s.id AND a.usuario_id=auth.uid() AND a.retirado_at IS NULL
    )
  ) THEN
    RAISE EXCEPTION 'Solo la responsable asignada o ADMIN puede consultar el checklist.' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_p
  FROM public.turno_jornada_programacion
  WHERE id=v_s.jornada_programacion_id;

  SELECT
    NOT EXISTS (SELECT 1 FROM public.turno_sesiones ps
      JOIN public.turno_jornada_programacion pp ON pp.id=ps.jornada_programacion_id
      LEFT JOIN public.turno_jornada_confirmaciones cf ON cf.turno_sesion_id=ps.id
      WHERE ps.turno_id=v_s.turno_id AND ps.bloque='JORNADA' AND ps.estado<>'CANCELADA'
        AND pp.trabaja=true AND coalesce(cf.gastos_completado,false)=false),
    NOT EXISTS (SELECT 1 FROM public.turno_sesiones ps
      JOIN public.turno_jornada_programacion pp ON pp.id=ps.jornada_programacion_id
      LEFT JOIN public.turno_jornada_confirmaciones cf ON cf.turno_sesion_id=ps.id
      WHERE ps.turno_id=v_s.turno_id AND ps.bloque='JORNADA' AND ps.estado<>'CANCELADA'
        AND pp.trabaja=true AND coalesce(cf.reinversiones_completado,false)=false),
    NOT EXISTS (SELECT 1 FROM public.turno_sesiones ps
      JOIN public.turno_jornada_programacion pp ON pp.id=ps.jornada_programacion_id
      LEFT JOIN public.turno_jornada_confirmaciones cf ON cf.turno_sesion_id=ps.id
      WHERE ps.turno_id=v_s.turno_id AND ps.bloque='JORNADA' AND ps.estado<>'CANCELADA'
        AND pp.trabaja=true AND coalesce(cf.bajas_completado,false)=false)
    INTO v_gastos,v_reinversiones,v_bajas;

  SELECT EXISTS(SELECT 1 FROM public.turno_jornada_inventario_cortes c
    JOIN public.turno_sesiones ps ON ps.id=c.turno_sesion_id
    WHERE ps.turno_id=v_s.turno_id AND c.tipo='FINAL' AND c.estado='CONFIRMADO') INTO v_final;

  SELECT count(DISTINCT wd.day_value)::integer INTO v_daily_expected
  FROM public.turno_jornada_programacion pp
  CROSS JOIN LATERAL generate_series(pp.fecha::timestamp,coalesce(pp.fecha_fin,pp.fecha)::timestamp,interval '1 day') wd(day_value)
  WHERE pp.turno_id=v_s.turno_id AND pp.trabaja=true AND pp.estado<>'CANCELADA';

  SELECT count(DISTINCT e.fecha) FILTER(WHERE e.estado<>'RECHAZADA')::integer,
         count(DISTINCT e.fecha) FILTER(WHERE e.estado='APROBADA')::integer,
         count(*) FILTER(WHERE e.estado<>'APROBADA')::integer
    INTO v_daily_registered,v_daily_approved,v_daily_pending
  FROM public.turno_jornada_entregas_diarias e JOIN public.turno_sesiones ps ON ps.id=e.turno_sesion_id
  WHERE ps.turno_id=v_s.turno_id AND ps.bloque='JORNADA'
    AND e.fecha BETWEEN (
      SELECT min(p.fecha) FROM public.turno_jornada_programacion p WHERE p.turno_id=v_s.turno_id AND p.trabaja=true
    ) AND (
      SELECT max(coalesce(p.fecha_fin,p.fecha)) FROM public.turno_jornada_programacion p WHERE p.turno_id=v_s.turno_id AND p.trabaja=true
    );

  v_cash_registered:=v_daily_expected>0 AND v_daily_registered=v_daily_expected;
  v_cash_declared:=v_cash_registered;
  v_cash_state:=CASE WHEN v_daily_expected>0 AND v_daily_approved=v_daily_expected AND v_daily_pending=0
    THEN 'APROBADA' ELSE 'PENDIENTE' END;

  v_lista_conteo:=v_gastos AND v_reinversiones AND v_bajas AND v_cash_declared;
  v_liquidacion:=public.bc7_liquidacion_inventario_jornada(p_turno_sesion_id);
  v_lista_calculo:=v_lista_conteo AND v_final AND v_cash_state='APROBADA'
    AND coalesce((v_liquidacion->>'calculable')::boolean,false);

  v_phase:=CASE
    WHEN NOT v_lista_conteo THEN 'OPERACION'
    WHEN v_s.estado NOT IN ('COMPLETADA','CERRADA_OPERATIVAMENTE') THEN 'LISTA_PARA_ENTREGA'
    WHEN v_cash_state IS DISTINCT FROM 'APROBADA' THEN 'PENDIENTE_APROBACION_DIARIA'
    WHEN v_lista_calculo THEN 'CALCULAR'
    ELSE 'REVISION_APROBACIONES'
  END;

  RETURN jsonb_build_object(
    'gastos',jsonb_build_object('completado',v_gastos),
    'reinversiones',jsonb_build_object('completado',v_reinversiones),
    'bajas',jsonb_build_object('completado',v_bajas),
    'inventario_final',jsonb_build_object('completado',v_final),
    'declaracion_dinero',jsonb_build_object(
      'completado',v_cash_declared,
      'declaracion_registrada',v_cash_registered,
      'entregas_diarias_registradas',v_daily_registered,
      'entregas_diarias_esperadas',v_daily_expected,
      'entregas_diarias_aprobadas',v_daily_approved,
      'entregas_diarias_pendientes_aprobacion',v_daily_pending,
      'estado',v_cash_state
    ),
    'lista_para_conteo',v_lista_conteo,
    'lista_para_calcular',v_lista_calculo,
    'estado_efectivo_final',v_cash_state,
    'fase',v_phase
  );
END;
$function$


CREATE OR REPLACE FUNCTION public.bc5_cerrar_jornada(p_turno_sesion_id uuid, p_motivo_excepcion text DEFAULT NULL::text)
 RETURNS turno_sesiones
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sesion public.turno_sesiones;
  v_programacion public.turno_jornada_programacion;
  v_local timestamp without time zone;
  v_ahora_minuto time;
  v_fecha_fin date;
  v_fecha_entrega date;
  v_entrega public.turno_jornada_inventario_entregas;
  v_result public.turno_sesiones;
  v_tramo public.turno_tramos;
  v_liquidacion jsonb;
  v_fin_programado timestamp without time zone;
  v_fin_operativo timestamptz;
  v_tardia boolean := false;
  v_temprana boolean := false;
  v_tipo_evento text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Usuario no autenticado.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_sesion FROM public.turno_sesiones WHERE id=p_turno_sesion_id FOR UPDATE;
  IF NOT FOUND OR v_sesion.bloque<>'JORNADA' OR v_sesion.jornada_programacion_id IS NULL THEN
    RAISE EXCEPTION 'No es una sesión de jornada única válida.' USING ERRCODE='23503';
  END IF;
  SELECT * INTO v_programacion FROM public.turno_jornada_programacion WHERE id=v_sesion.jornada_programacion_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Programación de jornada no encontrada.' USING ERRCODE='23503';
  END IF;
  IF NOT EXISTS(
    SELECT 1 FROM public.turno_asignaciones a
    WHERE a.turno_sesion_id=v_sesion.id AND a.usuario_id=auth.uid() AND a.retirado_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Solo el responsable asignado puede cerrar esta jornada.' USING ERRCODE='42501';
  END IF;
  IF v_sesion.estado<>'EN_CURSO' THEN
    RAISE EXCEPTION 'La jornada no está en curso.' USING ERRCODE='23514';
  END IF;

  IF EXISTS(SELECT 1 FROM public.almacenes a WHERE a.id=v_sesion.almacen_id AND a.tipo='minorista') THEN
    v_liquidacion:=public.bc7_liquidacion_inventario_jornada(v_sesion.id);
    IF coalesce((v_liquidacion->>'faltan_cortes')::boolean,true) THEN
      RAISE EXCEPTION 'No se puede entregar: falta confirmar el inventario inicial o final.' USING ERRCODE='23514';
    END IF;
    IF coalesce((public.bc7_estado_confirmaciones_jornada(v_sesion.id)->>'lista_para_conteo')::boolean,false) IS NOT TRUE THEN
      RAISE EXCEPTION 'No se puede entregar la jornada: Sheila debe completar gastos, reinversiones, bajas e inventario final.' USING ERRCODE='23514';
    END IF;
    -- Cash count, outstanding approvals and settlement calculation belong to the Owner phase,
    -- after this session handover. The master Turn remains open for final review.
  END IF;

  v_fecha_fin:=coalesce(v_programacion.fecha_fin,v_programacion.fecha);
  v_local:=now() AT TIME ZONE coalesce(nullif(v_programacion.zona_horaria,''),'America/Havana');
  v_ahora_minuto:=date_trunc('minute',v_local)::time;
  v_fin_programado:=v_fecha_fin+v_programacion.hora_fin_prevista;
  v_temprana:=v_local<v_fin_programado;
  v_tardia:=v_local>v_fin_programado;
  IF v_temprana AND trim(coalesce(p_motivo_excepcion,''))='' THEN
    RAISE EXCEPTION 'Cierre anticipado: registra el motivo antes de entregar la jornada.' USING ERRCODE='23514';
  END IF;
  -- A late data-entry/handover after the planned operational end is normal.
  -- Unless an overtime reason is explicitly supplied, the operational tranche ends
  -- at the programmed schedule; the administrative handover remains timestamped now().
  IF v_tardia AND trim(coalesce(p_motivo_excepcion,''))='' THEN
    v_fin_operativo:=v_fin_programado AT TIME ZONE coalesce(nullif(v_programacion.zona_horaria,''),'America/Havana');
    v_tipo_evento:='JORNADA_ENTREGADA_TARDE';
  ELSE
    v_fin_operativo:=now();
    IF v_temprana OR v_tardia THEN
      v_tipo_evento:='JORNADA_CERRADA_CON_EXCEPCION';
    ELSE
      v_tipo_evento:='JORNADA_CERRADA';
    END IF;
  END IF;

  -- Complete the Jornada transition here; the public legacy helper now rejects
  -- direct calls for block=JORNADA and remains available only to legacy blocks.
  SELECT * INTO v_tramo FROM public.turno_tramos
  WHERE turno_sesion_id=v_sesion.id AND estado='ACTIVO'
  ORDER BY inicio_at DESC NULLS LAST,created_at DESC NULLS LAST
  LIMIT 1 FOR UPDATE;
  IF v_tramo.id IS NULL THEN
    RAISE EXCEPTION 'La jornada EN_CURSO no tiene un tramo activo.' USING ERRCODE='23514';
  END IF;
  IF EXISTS(
    SELECT 1 FROM public.almacenes a
    WHERE a.id=v_sesion.almacen_id AND a.tipo='minorista'
  ) THEN
    IF (
      SELECT count(DISTINCT e.fecha)
      FROM public.turno_jornada_entregas_diarias e JOIN public.turno_sesiones ps ON ps.id=e.turno_sesion_id
      WHERE ps.turno_id=v_sesion.turno_id AND ps.bloque='JORNADA' AND e.estado<>'RECHAZADA'
    ) <> greatest(1,(
      SELECT count(DISTINCT wd.day_value)
      FROM public.turno_jornada_programacion pp
      CROSS JOIN LATERAL generate_series(pp.fecha::timestamp,coalesce(pp.fecha_fin,pp.fecha)::timestamp,interval '1 day') wd(day_value)
      WHERE pp.turno_id=v_sesion.turno_id AND pp.trabaja=true AND pp.estado<>'CANCELADA'
    )) THEN
      RAISE EXCEPTION 'Antes de entregar la Jornada debes registrar una entrega de dinero por cada fecha del período (incluye 0 CUP cuando no hubo entrega).' USING ERRCODE='23514';
    END IF;
  ELSIF NOT EXISTS(
    SELECT 1 FROM public.turno_declaraciones d
    WHERE d.turno_tramo_id=v_tramo.id AND d.usuario_id=auth.uid()
  ) THEN
    RAISE EXCEPTION 'Antes de cerrar la jornada debes declarar el dinero entregado.' USING ERRCODE='23514';
  END IF;
  UPDATE public.turno_tramos SET estado='COMPLETADO',fin_at=v_fin_operativo WHERE id=v_tramo.id;
  UPDATE public.turno_sesiones SET estado='COMPLETADA',updated_at=now()
  WHERE id=v_sesion.id RETURNING * INTO v_result;
  UPDATE public.turnos SET estado='ABIERTO',estado_maestro='EN_CURSO',cierre_real=NULL,actualizado_en=now()
  WHERE id=v_sesion.turno_id;

  -- Keep the programmed next day only when the shift ended on schedule and
  -- the owner received the handover later as an administrative action.
  -- An explicit overtime/early-close exception uses the real local close date.
  v_fecha_entrega := CASE
    WHEN v_tipo_evento='JORNADA_ENTREGADA_TARDE' THEN v_fecha_fin + 1
    ELSE v_local::date + 1
  END;

  SELECT * INTO v_entrega
  FROM public.turno_jornada_inventario_entregas
  WHERE origen_sesion_id=v_sesion.id
    AND destino_sesion_id IS NULL
    AND estado='PENDIENTE_PROGRAMACION'
  FOR UPDATE;

  IF FOUND AND v_entrega.fecha_destino IS DISTINCT FROM v_fecha_entrega THEN
    UPDATE public.turno_jornada_inventario_entregas
    SET fecha_destino=v_fecha_entrega,actualizado_en=now()
    WHERE id=v_entrega.id;

    INSERT INTO public.turno_jornada_eventos
      (almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues)
    VALUES
      (v_programacion.almacen_id,v_programacion.id,auth.uid(),
       'INVENTARIO_ENTREGA_DESTINO_RECALCULADO',
       'La sucesora se programa para el día posterior al cierre operativo real.',
       jsonb_build_object('entrega_id',v_entrega.id,'fecha_destino_anterior',v_entrega.fecha_destino),
       jsonb_build_object('entrega_id',v_entrega.id,'fecha_destino',v_fecha_entrega,
         'fecha_cierre_real',v_local::date,'tipo_cierre',v_tipo_evento));
  END IF;

  INSERT INTO public.turno_eventos(turno_id,turno_sesion_id,turno_tramo_id,actor_user_id,tipo)
  VALUES(v_sesion.turno_id,v_sesion.id,v_tramo.id,auth.uid(),'SESION_CERRADA');

  INSERT INTO public.turno_eventos(turno_id,turno_sesion_id,actor_user_id,tipo,payload)
  VALUES(v_sesion.turno_id,v_sesion.id,auth.uid(),
    v_tipo_evento,
    jsonb_build_object('fecha_fin_programada',v_fecha_fin,'hora_programada',v_programacion.hora_fin_prevista,
      'fin_operativo_at',v_fin_operativo,'entregado_admin_at',now(),
      'registro_administrativo_tardio',v_tardia AND trim(coalesce(p_motivo_excepcion,''))='',
      'hora_real',v_ahora_minuto,'fecha_real',v_local::date,'zona_horaria',v_programacion.zona_horaria,
      'motivo',nullif(trim(p_motivo_excepcion),'')));
  INSERT INTO public.turno_jornada_eventos(almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues)
  VALUES(v_programacion.almacen_id,v_programacion.id,auth.uid(),
    v_tipo_evento,
    nullif(trim(p_motivo_excepcion),''),jsonb_build_object('estado_sesion',v_sesion.estado),
    jsonb_build_object('estado_sesion',v_result.estado,'fecha_real',v_local::date,'fecha_fin_programada',v_fecha_fin,'hora_real',v_ahora_minuto,
      'fin_operativo_at',v_fin_operativo,'entregado_admin_at',now(),'registro_administrativo_tardio',v_tardia AND trim(coalesce(p_motivo_excepcion,''))=''));
  RETURN v_result;
END;
$function$


COMMENT ON FUNCTION public.bc7_liquidacion_inventario_jornada(uuid) IS
'Parent-Turn settlement: one INITIAL at the start, one FINAL at the end, with daily cash and operations aggregated across all sessions in the parent Turn.';
COMMENT ON FUNCTION public.bc7_jornada_productos_corte(uuid,text) IS
'Parent-Turn inventory product set; daily sessions share the same initial and final physical inventory.';
