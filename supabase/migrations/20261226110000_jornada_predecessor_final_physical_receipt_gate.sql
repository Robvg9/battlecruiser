-- Require a real predecessor FINAL and a physical receipt before a successor
-- Jornada may confirm its INITIAL inventory. A FINAL creates a pending delivery,
-- never an accepted receipt or an INITIAL cut by itself.

CREATE OR REPLACE FUNCTION public.bc7_predecesora_jornada(p_destino uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  SELECT previous.id
  FROM public.turno_sesiones destination
  JOIN public.turno_jornada_programacion destination_program
    ON destination_program.id = destination.jornada_programacion_id
  JOIN public.turno_sesiones previous
    ON previous.almacen_id = destination.almacen_id
   AND previous.bloque = 'JORNADA'
   AND previous.id IS DISTINCT FROM destination.id
  JOIN public.turno_jornada_programacion previous_program
    ON previous_program.id = previous.jornada_programacion_id
  WHERE destination.id = p_destino
    AND destination.bloque = 'JORNADA'
    AND destination.jornada_programacion_id IS NOT NULL
    AND coalesce(previous_program.fecha_fin, previous_program.fecha) + 1 = destination.fecha
    AND previous.estado NOT IN ('CANCELADA', 'CANCELADO', 'ANULADA', 'ANULADO')
  ORDER BY
    coalesce(previous_program.fecha_fin, previous_program.fecha) DESC,
    previous.corte_operativo_at DESC NULLS LAST,
    previous.numero_dia DESC,
    previous.id DESC
  LIMIT 1
$function$;

REVOKE ALL ON FUNCTION public.bc7_predecesora_jornada(uuid) FROM PUBLIC, anon, authenticated;

-- Replaces the old automatic inheritance. It only links the predecessor FINAL
-- to the successor as PENDIENTE_RECEPCION and snapshots its effective counts.
-- It does not set ACEPTADA, does not write cantidad_efectiva and does not
-- create an INITIAL cut. The receipt RPC is the sole creator of a physical INITIAL.
CREATE OR REPLACE FUNCTION public._bc7_heredar_final(dest uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  d public.turno_sesiones;
  e public.turno_jornada_inventario_entregas;
  v_predecessor_id uuid;
BEGIN
  SELECT *
  INTO d
  FROM public.turno_sesiones
  WHERE id = dest
    AND bloque = 'JORNADA'
    AND estado IN ('PENDIENTE', 'PROGRAMADA', 'EN_CURSO', 'CERRADA_OPERATIVAMENTE')
    AND jornada_programacion_id IS NOT NULL
  FOR UPDATE;

  IF NOT FOUND
     OR NOT EXISTS (
       SELECT 1 FROM public.almacenes a
       WHERE a.id = d.almacen_id AND a.tipo = 'minorista'
     )
     OR EXISTS (
       SELECT 1 FROM public.turno_jornada_inventario_cortes c
       WHERE c.turno_sesion_id = dest AND c.tipo = 'INICIAL'
     ) THEN
    RETURN NULL;
  END IF;

  v_predecessor_id := coalesce(d.inicial_diferido_de, public.bc7_predecesora_jornada(dest));
  IF v_predecessor_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT h.*
  INTO e
  FROM public.turno_jornada_inventario_entregas h
  JOIN public.turno_sesiones previous ON previous.id = h.origen_sesion_id
  JOIN public.turno_jornada_programacion previous_program
    ON previous_program.id = previous.jornada_programacion_id
  JOIN public.turno_jornada_inventario_cortes final_cut
    ON final_cut.id = h.origen_corte_id
   AND final_cut.turno_sesion_id = previous.id
   AND final_cut.tipo = 'FINAL'
   AND final_cut.estado = 'CONFIRMADO'
  WHERE h.origen_sesion_id = v_predecessor_id
    AND h.almacen_id = d.almacen_id
    AND previous.almacen_id = d.almacen_id
    AND h.fecha_destino = d.fecha
    AND coalesce(previous_program.fecha_fin, previous_program.fecha) + 1 = d.fecha
    AND previous.estado IN ('CERRADA_OPERATIVAMENTE', 'COMPLETADA')
    AND (h.destino_sesion_id = dest OR h.destino_sesion_id IS NULL)
    AND h.estado IN ('PENDIENTE_PROGRAMACION', 'PENDIENTE_RECEPCION', 'REQUIERE_RECUENTO')
  ORDER BY h.destino_sesion_id NULLS LAST, h.creado_en DESC
  LIMIT 1
  FOR UPDATE OF h;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- A recorded physical attempt belongs to the receipt workflow. Do not
  -- rewrite it or silently reset a rejection/recount decision.
  IF EXISTS (
    SELECT 1
    FROM public.turno_jornada_inventario_recepciones r
    WHERE r.entrega_id = e.id
  ) THEN
    RETURN e.id;
  END IF;

  UPDATE public.turno_jornada_inventario_entregas
  SET destino_sesion_id = dest,
      estado = CASE
        WHEN estado = 'PENDIENTE_PROGRAMACION' THEN 'PENDIENTE_RECEPCION'
        ELSE estado
      END,
      actualizado_en = now()
  WHERE id = e.id;

  -- Keep the handover declaration aligned with the latest approved FINAL
  -- overlay, but leave the effective physical quantity blank until receipt.
  UPDATE public.turno_jornada_inventario_entrega_lineas delivery_line
  SET cantidad_declarada = coalesce(
        correction.cantidad_corregida,
        source_line.cantidad_contada
      ),
      cantidad_efectiva = NULL
  FROM public.turno_jornada_inventario_lineas source_line
  LEFT JOIN public.turno_jornada_inventario_correcciones correction
    ON correction.turno_sesion_id = v_predecessor_id
   AND correction.tipo = 'FINAL'
   AND correction.producto_id = source_line.producto_id
   AND correction.vigente
  WHERE delivery_line.entrega_id = e.id
    AND source_line.corte_id = e.origen_corte_id
    AND source_line.producto_id = delivery_line.producto_id;

  IF NOT EXISTS (
    SELECT 1
    FROM public.turno_jornada_eventos event
    WHERE event.tipo = 'INVENTARIO_ENTREGA_LISTA_RECEPCION'
      AND event.estado_despues->>'entrega_id' = e.id::text
  ) THEN
    INSERT INTO public.turno_jornada_eventos(
      almacen_id, programacion_id, actor_user_id, tipo, motivo,
      estado_antes, estado_despues
    )
    VALUES(
      d.almacen_id, d.jornada_programacion_id, e.creado_por,
      'INVENTARIO_ENTREGA_LISTA_RECEPCION',
      'El FINAL anterior ya está confirmado. La sucesora debe registrar su recepción física antes de crear el inventario inicial.',
      jsonb_build_object(
        'entrega_id', e.id,
        'estado_anterior', e.estado,
        'corte_final_origen_id', e.origen_corte_id
      ),
      jsonb_build_object(
        'entrega_id', e.id,
        'estado', 'PENDIENTE_RECEPCION',
        'destino_sesion_id', dest,
        'recepcion_fisica_requerida', true,
        'inventario_inicial_creado', false
      )
    );
  END IF;

  RETURN e.id;
END
$function$;

REVOKE ALL ON FUNCTION public._bc7_heredar_final(uuid) FROM PUBLIC, anon, authenticated;

-- Pending price changes captured during a deferred opening are finalized only
-- after the physical INITIAL exists. Keep the former balance-at-count logic.
CREATE OR REPLACE FUNCTION public._bc7_resolver_cambios_precio_inicio(p_destino uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_change public.turno_jornada_cambios_precio;
  v_quantity numeric;
  v_sold numeric;
  v_resolved integer := 0;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.turno_jornada_inventario_cortes c
    WHERE c.turno_sesion_id = p_destino
      AND c.tipo = 'INICIAL'
      AND c.estado = 'CONFIRMADO'
  ) THEN
    RAISE EXCEPTION 'Primero debe existir la recepción física y el inventario inicial confirmado.'
      USING ERRCODE = '23514';
  END IF;

  FOR v_change IN
    SELECT *
    FROM public.turno_jornada_cambios_precio
    WHERE turno_sesion_id = p_destino
      AND pendiente_inicio
    ORDER BY confirmado_en, creado_en, id
    FOR UPDATE
  LOOP
    SELECT cantidad_actual
    INTO v_quantity
    FROM public._bc7_saldo_al_conteo(p_destino, v_change.confirmado_en)
    WHERE producto_id = v_change.producto_id;

    SELECT coalesce(sum(unidades_vendidas_precio_anterior), 0)
    INTO v_sold
    FROM public.turno_jornada_cambios_precio
    WHERE turno_sesion_id = p_destino
      AND producto_id = v_change.producto_id
      AND estado = 'APLICADO'
      AND NOT pendiente_inicio;

    UPDATE public.turno_jornada_cambios_precio
    SET stock_sistema = coalesce(v_quantity, 0),
        unidades_vendidas_precio_anterior =
          greatest(0, coalesce(v_quantity, 0) - v_change.stock_contado - v_sold),
        pendiente_inicio = false
    WHERE id = v_change.id;

    v_resolved := v_resolved + 1;
  END LOOP;

  RETURN v_resolved;
END
$function$;

REVOKE ALL ON FUNCTION public._bc7_resolver_cambios_precio_inicio(uuid) FROM PUBLIC, anon, authenticated;

-- Every route that inserts an INITIAL is guarded, including the legacy
-- administrative form. A predecessor must have a confirmed FINAL and an
-- accepted physical receipt linked to this exact successor.
CREATE OR REPLACE FUNCTION public.bc7_guard_shared_initial_cut()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_session public.turno_sesiones;
  v_predecessor_id uuid;
  v_state text;
BEGIN
  IF NEW.tipo = 'INICIAL' THEN
    SELECT *
    INTO v_session
    FROM public.turno_sesiones
    WHERE id = NEW.turno_sesion_id
      AND bloque = 'JORNADA';

    IF FOUND THEN
      v_predecessor_id := coalesce(
        v_session.inicial_diferido_de,
        public.bc7_predecesora_jornada(v_session.id)
      );

      IF v_predecessor_id IS NOT NULL THEN
        IF NOT EXISTS (
          SELECT 1
          FROM public.turno_jornada_inventario_entregas e
          JOIN public.turno_jornada_inventario_cortes final_cut
            ON final_cut.id = e.origen_corte_id
           AND final_cut.turno_sesion_id = e.origen_sesion_id
           AND final_cut.tipo = 'FINAL'
           AND final_cut.estado = 'CONFIRMADO'
          JOIN public.turno_jornada_inventario_recepciones r
            ON r.entrega_id = e.id
           AND r.estado = 'ACEPTADA'
          WHERE e.origen_sesion_id = v_predecessor_id
            AND e.destino_sesion_id = v_session.id
            AND e.almacen_id = v_session.almacen_id
            AND e.estado = 'ACEPTADA'
        ) THEN
          RAISE EXCEPTION 'Inventario inicial bloqueado: primero debe existir el FINAL confirmado de la jornada anterior y la recepción física aceptada de esta jornada.'
            USING ERRCODE = '23514';
        END IF;
      ELSE
        SELECT e.estado
        INTO v_state
        FROM public.turno_jornada_inventario_entregas e
        WHERE e.destino_sesion_id = v_session.id
           OR (
             e.destino_sesion_id IS NULL
             AND e.almacen_id = v_session.almacen_id
             AND e.fecha_destino = v_session.fecha
             AND e.estado = 'PENDIENTE_PROGRAMACION'
           )
        ORDER BY e.creado_en DESC
        LIMIT 1
        FOR UPDATE;

        IF FOUND AND v_state <> 'ACEPTADA' THEN
          RAISE EXCEPTION 'La jornada debe recibir y resolver la entrega compartida antes de guardar el inventario inicial.'
            USING ERRCODE = '23514';
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END
$function$;

-- Prevent a deferred successor from sealing its FINAL while the predecessor's
-- physical opening has not yet been received.
DO $patch$
DECLARE
  v_definition text;
  v_old text := $old$
  IF upper(p_tipo)='FINAL' AND v_s.estado<>'EN_CURSO' THEN
    RAISE EXCEPTION 'El inventario final solo puede confirmarse durante la jornada.' USING ERRCODE='23514';
  END IF;
$old$;
  v_new text := $new$
  IF upper(p_tipo)='FINAL' AND v_s.estado<>'EN_CURSO' THEN
    RAISE EXCEPTION 'El inventario final solo puede confirmarse durante la jornada.' USING ERRCODE='23514';
  END IF;
  IF upper(p_tipo)='FINAL'
     AND public.bc7_predecesora_jornada(v_s.id) IS NOT NULL
     AND NOT EXISTS (
       SELECT 1
       FROM public.turno_jornada_inventario_cortes initial_cut
       WHERE initial_cut.turno_sesion_id = v_s.id
         AND initial_cut.tipo = 'INICIAL'
         AND initial_cut.estado = 'CONFIRMADO'
     ) THEN
    RAISE EXCEPTION 'Inventario final bloqueado: registra primero la recepción física y confirma el inventario inicial.'
      USING ERRCODE = '23514';
  END IF;
$new$;
BEGIN
  SELECT pg_get_functiondef(
    'public.bc7_guardar_inventario_jornada(uuid,text,jsonb,text)'::regprocedure
  ) INTO v_definition;

  IF position(v_old IN v_definition) = 0
     OR length(v_definition) - length(replace(v_definition, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'Unexpected Jornada inventory save boundary; migration stopped safely.';
  END IF;

  EXECUTE replace(v_definition, v_old, v_new);
END
$patch$;

-- Expose a clear server-derived waiting state to the PWA without guessing from
-- dates or cached delivery state on the client.
DO $patch$
DECLARE
  v_definition text;
  v_old text := $old$'inicial_diferido',v_s.inicial_diferido_de is not null,'puede_diferir',public.bc7_origen_diferido(v_s.id) is not null,'responsable_id',v_p.responsable_id,$old$;
  v_new text := $new$'inicial_diferido',v_s.inicial_diferido_de is not null,'puede_diferir',public.bc7_origen_diferido(v_s.id) is not null,
      'predecesora_sesion_id',public.bc7_predecesora_jornada(v_s.id),
      'espera_final_predecesora',(
        public.bc7_predecesora_jornada(v_s.id) IS NOT NULL
        AND NOT EXISTS (
          SELECT 1
          FROM public.turno_jornada_inventario_cortes c
          WHERE c.turno_sesion_id = public.bc7_predecesora_jornada(v_s.id)
            AND c.tipo = 'FINAL'
            AND c.estado = 'CONFIRMADO'
        )
      ),
      'responsable_id',v_p.responsable_id,$new$;
BEGIN
  SELECT pg_get_functiondef(
    'public.bc7_obtener_inventario_jornada(uuid)'::regprocedure
  ) INTO v_definition;

  IF position(v_old IN v_definition) = 0
     OR length(v_definition) - length(replace(v_definition, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'Unexpected Jornada inventory detail boundary; migration stopped safely.';
  END IF;

  EXECUTE replace(v_definition, v_old, v_new);
END
$patch$;

-- The receipt path is the only place that materializes the INITIAL and now
-- also resolves the deferred price counts immediately after physical receipt.
DO $patch$
DECLARE
  v_definition text;
  v_old text := $old$v_initial:=public._bc7_crear_inicial_desde_entrega(
   v_e.id,v_r.id,v_uid,
   CASE WHEN v_has_diff
     THEN 'Recepción física aceptada automáticamente. Diferencias preservadas como evidencia; no bloquean la Jornada.'
     ELSE 'Recepción física igual al inventario declarado; cantidad compartida aceptada automáticamente.'
   END
 );$old$;
  v_new text := $new$v_initial:=public._bc7_crear_inicial_desde_entrega(
   v_e.id,v_r.id,v_uid,
   CASE WHEN v_has_diff
     THEN 'Recepción física aceptada automáticamente. Diferencias preservadas como evidencia; no bloquean la Jornada.'
     ELSE 'Recepción física igual al inventario declarado; cantidad compartida aceptada automáticamente.'
   END
 );
 PERFORM public._bc7_resolver_cambios_precio_inicio(v_s.id);$new$;
BEGIN
  SELECT pg_get_functiondef(
    'public.bc7_recibir_entrega_jornada(uuid,jsonb,text,uuid)'::regprocedure
  ) INTO v_definition;

  IF position(v_old IN v_definition) = 0
     OR length(v_definition) - length(replace(v_definition, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'Unexpected physical-receipt INITIAL boundary; migration stopped safely.';
  END IF;

  EXECUTE replace(v_definition, v_old, v_new);
END
$patch$;

COMMENT ON FUNCTION public._bc7_heredar_final(uuid) IS
  'Links a confirmed predecessor FINAL to a pending physical receipt. Never accepts a handover or creates an INITIAL.';
COMMENT ON FUNCTION public.bc7_guard_shared_initial_cut() IS
  'Requires a confirmed predecessor FINAL and an accepted physical receipt before any successor INITIAL insert.';
