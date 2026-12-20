CREATE OR REPLACE FUNCTION public.bc7_admin_ampliar_jornada(
  p_sesion_id uuid, p_fin_anterior date, p_fin_nuevo date, p_motivo text, p_idempotency_key uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_s public.turno_sesiones;
  v_p public.turno_jornada_programacion;
  v_t public.turnos;
  v_tr public.turno_tramos;
  v_request jsonb;
  v_existing jsonb;
  v_result jsonb;
  v_retroactiva boolean := false;
  v_reopen boolean := false;
  v_cierre_programado_at timestamptz;
  v_tramos_antes jsonb := '[]'::jsonb;
  v_motivo text := nullif(btrim(coalesce(p_motivo, '')), '');
BEGIN
  IF v_actor IS NULL OR NOT public.bc_actor_is_admin() THEN
    RAISE EXCEPTION 'Solo Administración puede ampliar o corregir la fecha de una jornada'
      USING ERRCODE = '42501';
  END IF;
  IF p_sesion_id IS NULL OR p_fin_anterior IS NULL OR p_fin_nuevo IS NULL
     OR p_idempotency_key IS NULL OR v_motivo IS NULL
     OR length(v_motivo) NOT BETWEEN 5 AND 1000 THEN
    RAISE EXCEPTION 'Fecha, motivo e identificador de solicitud son obligatorios';
  END IF;

  v_request := jsonb_build_object(
    'accion', 'AMPLIAR_FIN', 'sesion', p_sesion_id,
    'fin_anterior', p_fin_anterior, 'fin_nuevo', p_fin_nuevo, 'motivo', v_motivo
  );
  PERFORM pg_advisory_xact_lock(
    hashtextextended('jornada-ampliacion:' || v_actor::text || ':' || p_idempotency_key::text, 0)
  );
  SELECT payload, resultado INTO v_existing, v_result
  FROM public.turno_jornada_reprogramacion_idempotencia
  WHERE actor_user_id = v_actor AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF v_existing IS DISTINCT FROM v_request THEN
      RAISE EXCEPTION 'El identificador de solicitud ya se utilizó con otros datos';
    END IF;
    RETURN v_result;
  END IF;

  SELECT * INTO v_s FROM public.turno_sesiones WHERE id = p_sesion_id FOR UPDATE NOWAIT;
  IF NOT FOUND OR v_s.bloque <> 'JORNADA' OR v_s.jornada_programacion_id IS NULL THEN
    RAISE EXCEPTION 'La sesión no corresponde a una jornada programada';
  END IF;
  SELECT * INTO v_p FROM public.turno_jornada_programacion
    WHERE id = v_s.jornada_programacion_id FOR UPDATE NOWAIT;
  IF NOT FOUND THEN RAISE EXCEPTION 'No se encontró la programación de esta jornada'; END IF;

  -- Only one non-idempotent extension/correction is allowed per session.
  IF EXISTS (
    SELECT 1 FROM public.turno_jornada_eventos e
    WHERE e.programacion_id = v_p.id AND e.tipo = 'JORNADA_FIN_AMPLIADO'
  ) THEN
    RAISE EXCEPTION 'Esta jornada ya utilizó su única ampliación o corrección de fecha';
  END IF;

  SELECT * INTO v_t FROM public.turnos WHERE id = v_s.turno_id FOR UPDATE NOWAIT;
  IF NOT FOUND OR v_t.estado <> 'ABIERTO'
     OR v_t.estado_maestro IS DISTINCT FROM 'EN_CURSO' OR v_t.cierre_real IS NOT NULL
     OR v_p.estado <> 'PROGRAMADA' OR NOT v_p.trabaja OR v_p.turno_id <> v_s.turno_id
     OR v_p.fecha <> v_t.fecha OR v_s.fecha <> v_p.fecha
     OR (SELECT count(*) FROM public.turno_jornada_programacion WHERE turno_id = v_t.id) <> 1
     OR (SELECT count(*) FROM public.turno_sesiones WHERE turno_id = v_t.id) <> 1
     OR v_t.dias_turno IS DISTINCT FROM (coalesce(v_p.fecha_fin, v_p.fecha) - v_p.fecha + 1) THEN
    RAISE EXCEPTION 'Solo se pueden corregir jornadas continuas, abiertas y todavía no liquidadas';
  END IF;
  IF coalesce(v_p.fecha_fin, v_p.fecha) <> p_fin_anterior THEN
    RAISE EXCEPTION 'El período cambió. Actualiza la jornada y vuelve a intentarlo';
  END IF;
  IF p_fin_nuevo <= p_fin_anterior OR p_fin_nuevo - v_p.fecha + 1 > 31 THEN
    RAISE EXCEPTION 'La nueva fecha debe ampliar el período sin superar 31 días en total';
  END IF;

  v_cierre_programado_at := (p_fin_nuevo + v_p.hora_fin_prevista) AT TIME ZONE v_p.zona_horaria;
  v_retroactiva := v_cierre_programado_at <= clock_timestamp();

  IF v_s.estado NOT IN ('EN_CURSO', 'CERRADA_OPERATIVAMENTE') OR v_s.cierre_forzado THEN
    RAISE EXCEPTION 'La sesión ya no admite cambios de período';
  END IF;
  IF v_s.estado = 'CERRADA_OPERATIVAMENTE'
     AND v_s.cierre_operativo_origen IS DISTINCT FROM 'AUTO_HORA_FIN' THEN
    RAISE EXCEPTION 'No se pueden modificar jornadas cerradas manualmente mediante esta acción';
  END IF;
  IF EXISTS (SELECT 1 FROM public.turno_jornada_inventario_cortes
             WHERE turno_sesion_id = v_s.id AND tipo = 'FINAL')
     OR EXISTS (SELECT 1 FROM public.turno_declaraciones WHERE turno_sesion_id = v_s.id)
     OR EXISTS (SELECT 1 FROM public.turno_jornada_conteos_caja WHERE turno_sesion_id = v_s.id)
     OR EXISTS (SELECT 1 FROM public.bc_nomina_salarios WHERE turno_id = v_t.id)
     OR EXISTS (SELECT 1 FROM public.turno_jornada_inventario_entregas WHERE origen_sesion_id = v_s.id)
     OR EXISTS (SELECT 1 FROM public.turno_jornada_confirmaciones
                WHERE turno_sesion_id = v_s.id
                  AND (gastos_completado OR reinversiones_completado OR bajas_completado)) THEN
    RAISE EXCEPTION 'La jornada ya tiene evidencias de cierre. Requiere una revisión administrativa específica';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.turno_jornada_inventario_cortes
                 WHERE turno_sesion_id = v_s.id AND tipo = 'INICIAL' AND estado = 'CONFIRMADO') THEN
    RAISE EXCEPTION 'El inventario inicial no está confirmado';
  END IF;

  -- A future extension can reopen an automatic close. A backdated correction
  -- preserves the historic close timestamp, completed tranche and operations.
  v_reopen := v_s.estado = 'CERRADA_OPERATIVAMENTE' AND NOT v_retroactiva;
  IF v_s.estado = 'CERRADA_OPERATIVAMENTE' THEN
    SELECT * INTO v_tr FROM public.turno_tramos
    WHERE turno_sesion_id = v_s.id AND estado = 'COMPLETADO'
      AND fin_at = v_s.corte_operativo_at FOR UPDATE NOWAIT;
    IF NOT FOUND OR v_tr.usuario_id IS DISTINCT FROM v_p.responsable_id
       OR (SELECT count(*) FROM public.turno_tramos WHERE turno_sesion_id = v_s.id) <> 1
       OR NOT EXISTS (SELECT 1 FROM public.turno_asignaciones
                      WHERE turno_sesion_id = v_s.id AND usuario_id = v_tr.usuario_id
                        AND retirado_at IS NULL)
       OR EXISTS (SELECT 1 FROM public.turno_tramos
                  WHERE usuario_id = v_tr.usuario_id AND estado = 'ACTIVO') THEN
      RAISE EXCEPTION 'No es seguro corregir o reabrir el tramo operativo de esta jornada';
    END IF;
  END IF;

  SELECT coalesce(jsonb_agg(to_jsonb(tr) ORDER BY tr.inicio_at), '[]'::jsonb)
    INTO v_tramos_antes
  FROM public.turno_tramos tr WHERE tr.turno_sesion_id = v_s.id;

  -- Calendar collision constraints are enforced by the existing schedule trigger.
  UPDATE public.turno_jornada_programacion
  SET fecha_fin = p_fin_nuevo, actualizado_en = clock_timestamp(), actualizado_por = v_actor
  WHERE id = v_p.id;
  UPDATE public.turnos
  SET dias_turno = p_fin_nuevo - v_p.fecha + 1, actualizado_en = clock_timestamp()
  WHERE id = v_t.id;

  IF v_reopen THEN
    UPDATE public.turno_tramos SET estado = 'ACTIVO', fin_at = NULL WHERE id = v_tr.id;
    UPDATE public.turno_sesiones
    SET estado = 'EN_CURSO', cierre_operativo_at = NULL, corte_operativo_at = NULL,
        cierre_operativo_origen = NULL, cierre_operativo_por = NULL,
        cierre_operativo_motivo = NULL, updated_at = clock_timestamp()
    WHERE id = v_s.id;
  END IF;

  v_result := jsonb_build_object(
    'sesion_id', v_s.id, 'fecha_inicio', v_p.fecha, 'fecha_fin', p_fin_nuevo,
    'retroactiva', v_retroactiva, 'reabierta', v_reopen,
    'cierre_operativo_conservado',
      (v_s.estado = 'CERRADA_OPERATIVAMENTE' AND v_retroactiva),
    'dias_turno', p_fin_nuevo - v_p.fecha + 1
  );
  INSERT INTO public.turno_jornada_eventos(
    almacen_id, programacion_id, actor_user_id, tipo, motivo, estado_antes, estado_despues
  ) VALUES (
    v_p.almacen_id, v_p.id, v_actor, 'JORNADA_FIN_AMPLIADO', v_motivo,
    jsonb_build_object(
      'programacion', to_jsonb(v_p), 'sesion', to_jsonb(v_s),
      'turno', to_jsonb(v_t), 'tramos', v_tramos_antes
    ),
    v_result
  );
  INSERT INTO public.turno_jornada_reprogramacion_idempotencia(
    actor_user_id, idempotency_key, turno_id, payload, resultado
  ) VALUES (v_actor, p_idempotency_key, v_t.id, v_request, v_result);
  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.bc7_admin_ampliar_jornada(uuid, date, date, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bc7_admin_ampliar_jornada(uuid, date, date, text, uuid) TO authenticated;
