BEGIN;

-- Personal Jornada history, independent from the calendar's 31-day month window.
-- This RPC returns only periods linked to the authenticated user and performs no writes.
CREATE OR REPLACE FUNCTION public.bc7_mis_jornadas_personal()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_result jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Usuario no autenticado.' USING ERRCODE = '42501';
  END IF;

  IF NOT public.tiene_permiso('turnos', 'ver') THEN
    RAISE EXCEPTION 'No tienes permiso para consultar tus jornadas.' USING ERRCODE = '42501';
  END IF;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', p.id,
        'turno_id', p.turno_id,
        'almacen_id', p.almacen_id,
        'numero_dia', p.numero_dia,
        'fecha', p.fecha,
        'fecha_fin', coalesce(p.fecha_fin, p.fecha),
        'trabaja', p.trabaja,
        'responsable_id', v_uid,
        'hora_inicio_prevista', p.hora_inicio_prevista,
        'hora_fin_prevista', p.hora_fin_prevista,
        'zona_horaria', p.zona_horaria,
        'patron_id', p.patron_id,
        'estado', p.estado,
        'motivo_ajuste', p.motivo_ajuste,
        'sesion_id', s.id,
        'sesion_estado', s.estado,
        'turno_estado', t.estado,
        'turno_estado_maestro', t.estado_maestro,
        'dias_turno', t.dias_turno,
        'turno_fecha_inicio', t.fecha,
        'pago_estado', payroll.estado,
        'pago_pagado_en', payroll.pagado_en,
        'estado_visual', CASE
          WHEN s.estado = 'EN_CURSO' THEN 'LIVE'
          WHEN t.estado_maestro = 'CERRADO' AND payroll.pagado_en IS NOT NULL THEN 'PAGADO'
          WHEN t.estado_maestro = 'CERRADO' THEN 'PENDIENTE_PAGO'
          WHEN s.estado IN ('CERRADA_OPERATIVAMENTE', 'COMPLETADA', 'CERRADA', 'CERRADO') THEN 'PENDIENTE_CUADRE'
          ELSE 'PROGRAMADA'
        END,
        'es_responsable', true
      ) ORDER BY p.fecha, p.numero_dia
    ),
    '[]'::jsonb
  )
  INTO v_result
  FROM public.turno_jornada_programacion p
  LEFT JOIN public.turnos t ON t.id = p.turno_id
  LEFT JOIN LATERAL (
    SELECT session_row.id, session_row.estado
    FROM public.turno_sesiones session_row
    WHERE session_row.jornada_programacion_id = p.id
      AND session_row.turno_id = p.turno_id
    ORDER BY session_row.numero_dia, session_row.fecha, session_row.id
    LIMIT 1
  ) s ON true
  LEFT JOIN LATERAL (
    SELECT ns.estado, ns.pagado_en
    FROM public.bc_nomina_salarios ns
    WHERE ns.turno_id = p.turno_id
      AND ns.usuario_id = v_uid
    ORDER BY ns.creado_en DESC
    LIMIT 1
  ) payroll ON true
  WHERE p.trabaja IS TRUE
    AND (
      p.responsable_id = v_uid
      OR EXISTS (
        SELECT 1
        FROM public.turno_asignaciones assignment_row
        JOIN public.turno_sesiones assigned_session
          ON assigned_session.id = assignment_row.turno_sesion_id
        WHERE assigned_session.jornada_programacion_id = p.id
          AND assigned_session.turno_id = p.turno_id
          AND assignment_row.usuario_id = v_uid
          AND assignment_row.retirado_at IS NULL
      )
      OR (
        p.patron_id IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM public.turno_jornada_patron_dias pattern_day
          WHERE pattern_day.patron_id = p.patron_id
            AND pattern_day.responsable_id = v_uid
        )
      )
    );

  RETURN coalesce(v_result, '[]'::jsonb);
END;
$function$;

REVOKE ALL ON FUNCTION public.bc7_mis_jornadas_personal() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bc7_mis_jornadas_personal() TO authenticated, service_role;

COMMIT;
