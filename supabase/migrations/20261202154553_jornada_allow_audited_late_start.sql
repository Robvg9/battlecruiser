-- Preserve scheduled Jornada dates and audit the real late-opening timestamp.
DO $migration$
DECLARE
  v_definition text;
  v_old_date text := $old$
  IF v_local::date <> v_programacion.fecha THEN
    RAISE EXCEPTION 'Esta jornada solo puede abrirse en la fecha local programada (%).',v_programacion.fecha
      USING ERRCODE = '23514';
  END IF;
$old$;
  v_new_date text := $new$
  IF v_programacion.fecha > v_local::date THEN
    RAISE EXCEPTION 'Esta jornada todavía no puede abrirse. Su fecha programada es %.',v_programacion.fecha
      USING ERRCODE = '23514';
  END IF;
$new$;
  v_old_time text := $old$
  IF v_ahora_minuto <> v_programacion.hora_inicio_prevista
     AND trim(coalesce(p_motivo_excepcion,'')) = '' THEN
    RAISE EXCEPTION 'Apertura anticipada o tardía: debe registrar un motivo antes de iniciar.'
      USING ERRCODE = '23514';
  END IF;
$old$;
  v_new_time text := $new$
  IF (v_local::date <> v_programacion.fecha OR v_ahora_minuto <> v_programacion.hora_inicio_prevista)
     AND trim(coalesce(p_motivo_excepcion,'')) = '' THEN
    RAISE EXCEPTION 'Apertura fuera de fecha u horario: debe registrar el motivo antes de iniciar.'
      USING ERRCODE = '23514';
  END IF;
$new$;
  v_old_payload text := $old$
    jsonb_build_object('hora_programada',v_programacion.hora_inicio_prevista,
      'hora_real',v_ahora_minuto,'zona_horaria',v_programacion.zona_horaria,
      'motivo',nullif(trim(p_motivo_excepcion),'')));
$old$;
  v_new_payload text := $new$
    jsonb_build_object('fecha_programada',v_programacion.fecha,
      'fecha_real',v_local::date,'apertura_retroactiva',v_local::date>v_programacion.fecha,
      'hora_programada',v_programacion.hora_inicio_prevista,
      'hora_real',v_ahora_minuto,'zona_horaria',v_programacion.zona_horaria,
      'motivo',nullif(trim(p_motivo_excepcion),'')));
$new$;
  v_anchor text := $anchor$
  IF EXISTS (SELECT 1 FROM public.turno_tramos t
      WHERE t.turno_sesion_id=v_sesion.id AND t.estado='ACTIVO') THEN
$anchor$;
  v_guard text := $guard$
  IF EXISTS (
    SELECT 1 FROM public.almacenes a
    WHERE a.id=v_sesion.almacen_id AND a.tipo='minorista'
  ) AND NOT EXISTS (
    SELECT 1 FROM public.turno_jornada_inventario_cortes c
    WHERE c.turno_sesion_id=v_sesion.id
      AND c.tipo='INICIAL'
      AND c.estado='CONFIRMADO'
  ) THEN
    RAISE EXCEPTION 'Antes de iniciar, completa y confirma el inventario inicial o la recepción física de la entrega.'
      USING ERRCODE = '23514';
  END IF;
$guard$ || v_anchor;
BEGIN
  SELECT pg_get_functiondef('public.bc5_iniciar_jornada(uuid,text)'::regprocedure)
  INTO v_definition;
  IF position(v_old_date in v_definition)=0
    OR position(v_old_time in v_definition)=0
    OR position(v_old_payload in v_definition)=0
    OR position(v_anchor in v_definition)=0 THEN
    RAISE EXCEPTION 'La definición desplegada de bc5_iniciar_jornada no coincide con la base esperada; no se modificó.';
  END IF;
  v_definition := replace(v_definition, v_old_date, v_new_date);
  v_definition := replace(v_definition, v_old_time, v_new_time);
  v_definition := replace(v_definition, v_old_payload, v_new_payload);
  v_definition := replace(v_definition, v_anchor, v_guard);
  IF position(v_old_date in v_definition)>0
    OR position(v_old_time in v_definition)>0
    OR position(v_old_payload in v_definition)>0
    OR position('Antes de iniciar, completa y confirma el inventario inicial' in v_definition)=0 THEN
    RAISE EXCEPTION 'La sustitución de bc5_iniciar_jornada quedó incompleta; no se modificó.';
  END IF;
  EXECUTE v_definition;
END
$migration$;