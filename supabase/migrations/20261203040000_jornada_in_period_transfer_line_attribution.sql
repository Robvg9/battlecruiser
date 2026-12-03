BEGIN;

-- Extend the existing audited line-level attribution RPC with one narrow case:
-- a completed transfer received by the assigned responsible during the exact
-- period of a Jornada that was sealed operationally but whose master Turn remains open.
-- Attribution records provenance only; stock was already applied by the transfer workflow.

CREATE OR REPLACE FUNCTION public.bc7_vincular_lineas_transferencia_jornada(
  p_turno_sesion_id uuid,
  p_transferencia_id uuid,
  p_transferencia_linea_ids uuid[],
  p_motivo text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_p public.turno_jornada_programacion;
  v_t public.transferencias;
  v_link_id uuid;
  v_period_start timestamptz;
  v_period_end timestamptz;
  v_mode text;
  v_reason text := nullif(left(btrim(coalesce(p_motivo,'')),1000),'');
  v_valid_count integer;
  v_existing_count integer;
  v_same_session_count integer;
  v_distinct_chars integer;
  v_lines jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión.' USING ERRCODE='42501';
  END IF;
  IF NOT public.bc_actor_is_admin() THEN
    RAISE EXCEPTION 'Solo ADMIN puede atribuir líneas históricas a una Jornada.' USING ERRCODE='42501';
  END IF;

  SELECT count(DISTINCT ch) INTO v_distinct_chars
  FROM pg_catalog.regexp_split_to_table(coalesce(v_reason,''),'') AS chars(ch)
  WHERE ch ~ '[[:alnum:]]';
  IF v_reason IS NULL OR length(v_reason)<15 OR coalesce(v_distinct_chars,0)<6 THEN
    RAISE EXCEPTION 'Explica la atribución con un motivo real de al menos 15 caracteres.' USING ERRCODE='23514';
  END IF;

  IF coalesce(cardinality(p_transferencia_linea_ids),0)<1
     OR cardinality(p_transferencia_linea_ids)>100
     OR cardinality(p_transferencia_linea_ids)<>(
       SELECT count(DISTINCT id) FROM unnest(p_transferencia_linea_ids) AS id
     ) THEN
    RAISE EXCEPTION 'Selecciona entre 1 y 100 líneas distintas.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_s
  FROM public.turno_sesiones
  WHERE id=p_turno_sesion_id
  FOR UPDATE;
  IF NOT FOUND OR v_s.bloque<>'JORNADA' OR v_s.jornada_programacion_id IS NULL THEN
    RAISE EXCEPTION 'La sesión destino no corresponde a una Jornada.' USING ERRCODE='23503';
  END IF;
  IF v_s.estado NOT IN ('PROGRAMADA','EN_CURSO','COMPLETADA','CERRADA_OPERATIVAMENTE') THEN
    RAISE EXCEPTION 'La sesión no admite atribuciones históricas en su estado actual.' USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.turnos t
    WHERE t.id=v_s.turno_id AND t.estado='ABIERTO'
  ) THEN
    RAISE EXCEPTION 'El Turno maestro debe seguir ABIERTO; no se altera un cierre ya aprobado.' USING ERRCODE='23514';
  END IF;

  SELECT * INTO v_p
  FROM public.turno_jornada_programacion
  WHERE id=v_s.jornada_programacion_id
  FOR SHARE;
  IF NOT FOUND OR v_p.almacen_id<>v_s.almacen_id OR NOT v_p.trabaja
     OR v_p.estado<>'PROGRAMADA' OR v_p.responsable_id IS NULL THEN
    RAISE EXCEPTION 'La programación de la Jornada no tiene responsable y almacén válidos.' USING ERRCODE='23514';
  END IF;

  v_period_start := (
    (v_p.fecha::timestamp + v_p.hora_inicio_prevista)
    AT TIME ZONE coalesce(nullif(v_p.zona_horaria,''),'America/Havana')
  );
  v_period_end := (
    (coalesce(v_p.fecha_fin,v_p.fecha)::timestamp + v_p.hora_fin_prevista)
    AT TIME ZONE coalesce(nullif(v_p.zona_horaria,''),'America/Havana')
  );

  IF coalesce(v_p.fecha_fin,v_p.fecha) >=
     (now() AT TIME ZONE coalesce(nullif(v_p.zona_horaria,''),'America/Havana'))::date THEN
    RAISE EXCEPTION 'La atribución retroactiva solo aplica a períodos ya finalizados.' USING ERRCODE='23514';
  END IF;

  SELECT * INTO v_t
  FROM public.transferencias
  WHERE id=p_transferencia_id
  FOR UPDATE;
  IF NOT FOUND OR lower(v_t.estado)<>'completada'
     OR v_t.almacen_destino_id<>v_s.almacen_id THEN
    RAISE EXCEPTION 'La transferencia debe estar completada y su destino debe ser el almacén de esta Jornada.' USING ERRCODE='23514';
  END IF;

  IF v_t.fecha<=v_period_end THEN
    -- In-period exception: only the assigned responsible may receive it, and
    -- the session must be operationally sealed (not merely completed/active).
    IF v_t.fecha<v_period_start THEN
      RAISE EXCEPTION 'La transferencia es anterior al inicio programado de la Jornada.' USING ERRCODE='23514';
    END IF;
    IF v_s.estado<>'CERRADA_OPERATIVAMENTE' THEN
      RAISE EXCEPTION 'Una transferencia dentro del período solo puede atribuirse después del sello operativo de la Jornada.' USING ERRCODE='23514';
    END IF;
    IF v_t.recibido_por IS DISTINCT FROM v_p.responsable_id
       OR NOT EXISTS (
         SELECT 1 FROM public.turno_asignaciones a
         WHERE a.turno_sesion_id=v_s.id
           AND a.usuario_id=v_p.responsable_id
           AND a.retirado_at IS NULL
       ) THEN
      RAISE EXCEPTION 'La transferencia dentro del período debe constar como recibida por la responsable asignada de esta Jornada.' USING ERRCODE='23514';
    END IF;
    v_mode := 'DURANTE_PERIODO_RESPONSABLE_SELLADA';
  ELSE
    -- Preserve the pre-existing Owner/Admin route for transfers received after
    -- the scheduled period. It remains exact-session and exact-line scoped.
    v_mode := 'POST_PERIODO_ADMIN';
  END IF;

  SELECT count(*)::integer INTO v_valid_count
  FROM public.transferencias_lineas tl
  WHERE tl.transferencia_id=v_t.id
    AND tl.id=ANY(p_transferencia_linea_ids);
  IF v_valid_count<>cardinality(p_transferencia_linea_ids) THEN
    RAISE EXCEPTION 'Una o más líneas seleccionadas no pertenecen a esta transferencia.' USING ERRCODE='23514';
  END IF;

  SELECT id INTO v_link_id
  FROM public.turno_jornada_entradas_vinculadas
  WHERE turno_sesion_id=v_s.id AND transferencia_id=v_t.id
  FOR UPDATE;

  SELECT count(*)::integer,
         count(*) FILTER(WHERE linked.entrada_vinculada_id=v_link_id)::integer
    INTO v_existing_count,v_same_session_count
  FROM public.turno_jornada_entradas_lineas_vinculadas linked
  WHERE linked.transferencia_linea_id=ANY(p_transferencia_linea_ids);

  IF v_existing_count>0 THEN
    IF v_link_id IS NOT NULL AND v_same_session_count=cardinality(p_transferencia_linea_ids) THEN
      RETURN jsonb_build_object(
        'ok',true,'idempotente',true,'vinculo_id',v_link_id,
        'transferencia_id',v_t.id,'lineas',v_same_session_count,
        'modo_atribucion',v_mode,'stock_global_modificado',false
      );
    END IF;
    RAISE EXCEPTION 'Al menos una línea ya fue atribuida a otra Jornada o la selección mezcla líneas nuevas y existentes. Actualiza la lista antes de continuar.' USING ERRCODE='23505';
  END IF;

  IF v_link_id IS NULL THEN
    INSERT INTO public.turno_jornada_entradas_vinculadas
      (turno_sesion_id,transferencia_id,vinculado_por)
    VALUES(v_s.id,v_t.id,auth.uid())
    RETURNING id INTO v_link_id;
  END IF;

  INSERT INTO public.turno_jornada_entradas_lineas_vinculadas
    (entrada_vinculada_id,transferencia_linea_id,vinculado_por,motivo)
  SELECT v_link_id,tl.id,auth.uid(),v_reason
  FROM public.transferencias_lineas tl
  WHERE tl.transferencia_id=v_t.id
    AND tl.id=ANY(p_transferencia_linea_ids);

  SELECT jsonb_agg(jsonb_build_object(
    'linea_id',tl.id,'producto',p.nombre,'cantidad',tl.cantidad
  ) ORDER BY p.nombre,tl.id)
  INTO v_lines
  FROM public.transferencias_lineas tl
  JOIN public.productos p ON p.id=tl.producto_id
  WHERE tl.id=ANY(p_transferencia_linea_ids);

  INSERT INTO public.turno_eventos
    (turno_id,turno_sesion_id,turno_tramo_id,actor_user_id,tipo,payload)
  VALUES
    (v_s.turno_id,v_s.id,NULL,auth.uid(),'TRANSFERENCIA_LINEAS_RETROACTIVAS_VINCULADAS',
     jsonb_build_object(
       'vinculo_id',v_link_id,
       'transferencia_id',v_t.id,
       'fecha_registro_real',v_t.fecha,
       'periodo_operativo_inicio',v_p.fecha,
       'periodo_operativo_fin',coalesce(v_p.fecha_fin,v_p.fecha),
       'responsable_id',v_p.responsable_id,
       'receptor_id',v_t.recibido_por,
       'lineas',v_lines,
       'motivo',v_reason,
       'modo_atribucion',v_mode,
       'aplicacion_unica',true,
       'atribucion_por_linea',true,
       'stock_global_modificado',false
     ));

  RETURN jsonb_build_object(
    'ok',true,'idempotente',false,'vinculo_id',v_link_id,
    'transferencia_id',v_t.id,'fecha_registro_real',v_t.fecha,
    'periodo_operativo_inicio',v_p.fecha,'periodo_operativo_fin',coalesce(v_p.fecha_fin,v_p.fecha),
    'modo_atribucion',v_mode,'stock_global_modificado',false,'lineas',v_lines
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.bc7_vincular_lineas_transferencia_jornada(uuid,uuid,uuid[],text)
  FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_vincular_lineas_transferencia_jornada(uuid,uuid,uuid[],text)
  TO authenticated,service_role;

COMMIT;
