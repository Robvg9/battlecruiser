BEGIN;

CREATE OR REPLACE FUNCTION public.bc5_cerrar_jornadas_operativas_vencidas()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public','pg_temp'
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_p public.turno_jornada_programacion;
  v_t public.turno_tramos;
  v_cutoff timestamptz;
  v_sealed_at timestamptz;
  v_count integer := 0;
  v_actor_id uuid;
BEGIN
  v_sealed_at := clock_timestamp();

  FOR v_s IN
    SELECT s.*
    FROM public.turno_sesiones s
    JOIN public.turno_jornada_programacion p ON p.id=s.jornada_programacion_id
    JOIN public.almacenes a ON a.id=s.almacen_id
    WHERE s.bloque='JORNADA'
      AND s.estado='EN_CURSO'
      AND a.tipo='minorista'
      AND ((coalesce(p.fecha_fin,p.fecha)::timestamp + p.hora_fin_prevista)
          AT TIME ZONE coalesce(nullif(p.zona_horaria,''),'America/Havana')) <= v_sealed_at
      AND EXISTS (
        SELECT 1 FROM public.turno_tramos t
        WHERE t.turno_sesion_id=s.id AND t.estado='ACTIVO'
      )
    ORDER BY
      ((coalesce(p.fecha_fin,p.fecha)::timestamp + p.hora_fin_prevista)
        AT TIME ZONE coalesce(nullif(p.zona_horaria,''),'America/Havana')),
      s.id
    FOR UPDATE OF s SKIP LOCKED
  LOOP
    SELECT * INTO v_p
    FROM public.turno_jornada_programacion
    WHERE id=v_s.jornada_programacion_id;

    v_cutoff := (coalesce(v_p.fecha_fin,v_p.fecha)::timestamp + v_p.hora_fin_prevista)
      AT TIME ZONE coalesce(nullif(v_p.zona_horaria,''),'America/Havana');

    SELECT * INTO v_t
    FROM public.turno_tramos
    WHERE turno_sesion_id=v_s.id AND estado='ACTIVO'
    ORDER BY inicio_at DESC NULLS LAST,created_at DESC NULLS LAST
    LIMIT 1
    FOR UPDATE;

    IF v_t.id IS NULL THEN
      CONTINUE;
    END IF;

    -- Record the authenticated initiator, or the active tranche owner for service-role execution.
    v_actor_id := coalesce(auth.uid(),v_t.usuario_id);
    IF v_actor_id IS NULL THEN
      RAISE EXCEPTION 'No se puede auditar el autocierre: falta usuario autenticado y responsable del tramo activo.'
        USING ERRCODE='23502';
    END IF;

    UPDATE public.turno_tramos
    SET estado='COMPLETADO',fin_at=v_cutoff
    WHERE id=v_t.id AND estado='ACTIVO';

    UPDATE public.turno_sesiones
    SET estado='CERRADA_OPERATIVAMENTE',
        cierre_operativo_at=v_sealed_at,
        corte_operativo_at=v_cutoff,
        cierre_operativo_origen='AUTO_HORA_FIN',
        cierre_operativo_por=NULL,
        cierre_operativo_motivo=NULL,
        updated_at=v_sealed_at
    WHERE id=v_s.id AND estado='EN_CURSO';

    IF FOUND THEN
      INSERT INTO public.turno_eventos
        (turno_id,turno_sesion_id,turno_tramo_id,actor_user_id,tipo,payload)
      VALUES
        (v_s.turno_id,v_s.id,v_t.id,v_actor_id,'JORNADA_CERRADA_OPERATIVAMENTE',
         jsonb_build_object(
           'actor','SYSTEM',
           'origen','AUTO_HORA_FIN',
           'corte_operativo_at',v_cutoff,
           'cierre_operativo_at',v_sealed_at,
           'zona_horaria',v_p.zona_horaria,
           'hora_fin_prevista',v_p.hora_fin_prevista,
           'inventario_final_confirmado',false,
           'declaracion_efectivo_creada',false,
           'conciliacion_completada',false
         ));
      v_count := v_count + 1;
    END IF;
  END LOOP;

  RETURN v_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.bc5_cerrar_jornadas_operativas_vencidas() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bc5_cerrar_jornadas_operativas_vencidas() TO service_role;

COMMIT;
