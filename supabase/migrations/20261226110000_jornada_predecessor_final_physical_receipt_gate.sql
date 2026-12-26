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
     AND coalesce(v_s.inicial_diferido_de,public.bc7_predecesora_jornada(v_s.id)) IS NOT NULL
     AND (
       NOT EXISTS (
         SELECT 1
         FROM public.turno_jornada_inventario_cortes predecessor_final
         WHERE predecessor_final.turno_sesion_id =
           coalesce(v_s.inicial_diferido_de,public.bc7_predecesora_jornada(v_s.id))
           AND predecessor_final.tipo = 'FINAL'
           AND predecessor_final.estado = 'CONFIRMADO'
       )
       OR NOT EXISTS (
         SELECT 1
         FROM public.turno_jornada_inventario_cortes initial_cut
         WHERE initial_cut.turno_sesion_id = v_s.id
           AND initial_cut.tipo = 'INICIAL'
           AND initial_cut.estado = 'CONFIRMADO'
       )
       OR NOT EXISTS (
         SELECT 1
         FROM public.turno_jornada_inventario_entregas delivery
         JOIN public.turno_jornada_inventario_recepciones receipt
           ON receipt.entrega_id = delivery.id
          AND receipt.estado = 'ACEPTADA'
         WHERE delivery.origen_sesion_id =
           coalesce(v_s.inicial_diferido_de,public.bc7_predecesora_jornada(v_s.id))
           AND delivery.destino_sesion_id = v_s.id
           AND delivery.almacen_id = v_s.almacen_id
           AND delivery.estado = 'ACEPTADA'
       )
     ) THEN
    RAISE EXCEPTION 'Inventario final bloqueado: falta el FINAL confirmado de la jornada anterior o la recepción física aceptada de esta jornada.'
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
  v_old text := $old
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
inicial_diferido',v_s.inicial_diferido_de is not null,'puede_diferir',public.bc7_origen_diferido(v_s.id) is not null,'responsable_id',v_p.responsable_id,$old$;
  v_new text := $new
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
inicial_diferido',v_s.inicial_diferido_de is not null,'puede_diferir',public.bc7_origen_diferido(v_s.id) is not null,
      'predecesora_sesion_id',coalesce(v_s.inicial_diferido_de,public.bc7_predecesora_jornada(v_s.id)),
      'espera_final_predecesora',(
        coalesce(v_s.inicial_diferido_de,public.bc7_predecesora_jornada(v_s.id)) IS NOT NULL
        AND NOT EXISTS (
          SELECT 1
          FROM public.turno_jornada_inventario_cortes c
          WHERE c.turno_sesion_id = coalesce(v_s.inicial_diferido_de,public.bc7_predecesora_jornada(v_s.id))
            AND c.tipo = 'FINAL'
            AND c.estado = 'CONFIRMADO'
        )
      ),
      'recepcion_fisica_pendiente',(
        coalesce(v_s.inicial_diferido_de,public.bc7_predecesora_jornada(v_s.id)) IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM public.turno_jornada_inventario_cortes c
          WHERE c.turno_sesion_id = coalesce(v_s.inicial_diferido_de,public.bc7_predecesora_jornada(v_s.id))
            AND c.tipo = 'FINAL'
            AND c.estado = 'CONFIRMADO'
        )
        AND v_s.estado IN ('PENDIENTE','PROGRAMADA','EN_CURSO')
        AND NOT EXISTS (
          SELECT 1
          FROM public.turno_jornada_inventario_entregas delivery
          JOIN public.turno_jornada_inventario_recepciones receipt
            ON receipt.entrega_id = delivery.id
           AND receipt.estado = 'ACEPTADA'
          WHERE delivery.origen_sesion_id = coalesce(v_s.inicial_diferido_de,public.bc7_predecesora_jornada(v_s.id))
            AND delivery.destino_sesion_id = v_s.id
            AND delivery.almacen_id = v_s.almacen_id
            AND delivery.estado = 'ACEPTADA'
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


-- Remove the historical trigger that copied a predecessor FINAL correction
-- into a successor INITIAL solely because the cut had inicio_heredado_at.
-- That copy was unsafe: it did not prove that a person physically received
-- the stock. Keep the legacy function private for historical references.
DROP TRIGGER IF EXISTS bc7_heredar_ajuste
  ON public.turno_jornada_inventario_correcciones;

-- A previously generated INITIAL may already exist from the old automatic
-- inheritance path. When its linked delivery is marked ACEPTADA but has no
-- receipt row, re-open only that delivery as PENDIENTE_RECEPCION. Preserve
-- both immutable cuts and all existing correction overlays for audit.
DO $repair$
DECLARE
  v_delivery record;
  v_lines integer;
BEGIN
  FOR v_delivery IN
    SELECT
      e.id AS entrega_id,
      e.origen_sesion_id,
      e.destino_sesion_id,
      e.origen_corte_id,
      e.creado_por,
      destination.almacen_id,
      destination.jornada_programacion_id
    FROM public.turno_jornada_inventario_entregas e
    JOIN public.turno_sesiones destination
      ON destination.id = e.destino_sesion_id
     AND destination.bloque = 'JORNADA'
    JOIN public.turno_jornada_inventario_cortes initial_cut
      ON initial_cut.turno_sesion_id = destination.id
     AND initial_cut.tipo = 'INICIAL'
     AND initial_cut.estado = 'CONFIRMADO'
     AND initial_cut.inicio_heredado_at IS NOT NULL
    JOIN public.turno_jornada_inventario_cortes source_final
      ON source_final.id = e.origen_corte_id
     AND source_final.turno_sesion_id = e.origen_sesion_id
     AND source_final.tipo = 'FINAL'
     AND source_final.estado = 'CONFIRMADO'
    WHERE e.estado = 'ACEPTADA'
      AND e.destino_sesion_id IS NOT NULL
      AND destination.fecha >= (now() AT TIME ZONE 'America/Havana')::date
      AND destination.estado IN ('PENDIENTE','PROGRAMADA','EN_CURSO')
      AND NOT EXISTS (
        SELECT 1 FROM public.turno_jornada_inventario_recepciones receipt
        WHERE receipt.entrega_id = e.id
      )
    FOR UPDATE OF e
  LOOP
    SELECT count(*)::integer
    INTO v_lines
    FROM public.turno_jornada_inventario_entrega_lineas delivery_line
    JOIN public.turno_jornada_inventario_lineas initial_line
      ON initial_line.producto_id = delivery_line.producto_id
     AND initial_line.corte_id = (
       SELECT initial_cut.id
       FROM public.turno_jornada_inventario_cortes initial_cut
       WHERE initial_cut.turno_sesion_id = v_delivery.destino_sesion_id
         AND initial_cut.tipo = 'INICIAL'
       LIMIT 1
     )
    WHERE delivery_line.entrega_id = v_delivery.entrega_id;

    IF v_lines <> (
      SELECT count(*)
      FROM public.turno_jornada_inventario_entrega_lineas
      WHERE entrega_id = v_delivery.entrega_id
    ) OR v_lines <> (
      SELECT count(*)
      FROM public.turno_jornada_inventario_lineas initial_line
      JOIN public.turno_jornada_inventario_cortes initial_cut ON initial_cut.id = initial_line.corte_id
      WHERE initial_cut.turno_sesion_id = v_delivery.destino_sesion_id AND initial_cut.tipo = 'INICIAL'
    ) THEN
      RAISE EXCEPTION 'Legacy auto-inherited INITIAL % cannot be reopened safely: delivery and cut product sets differ.',
        v_delivery.destino_sesion_id
        USING ERRCODE = '23514';
    END IF;

    UPDATE public.turno_jornada_inventario_entregas
    SET estado = 'PENDIENTE_RECEPCION',
        actualizado_en = now()
    WHERE id = v_delivery.entrega_id;

    UPDATE public.turno_jornada_inventario_entrega_lineas delivery_line
    SET cantidad_declarada = coalesce(correction.cantidad_corregida, source_line.cantidad_contada),
        cantidad_efectiva = NULL
    FROM public.turno_jornada_inventario_lineas source_line
    LEFT JOIN public.turno_jornada_inventario_correcciones correction
      ON correction.turno_sesion_id = v_delivery.origen_sesion_id
     AND correction.tipo = 'FINAL'
     AND correction.producto_id = source_line.producto_id
     AND correction.vigente
    WHERE delivery_line.entrega_id = v_delivery.entrega_id
      AND source_line.corte_id = v_delivery.origen_corte_id
      AND source_line.producto_id = delivery_line.producto_id;

    IF NOT EXISTS (
      SELECT 1
      FROM public.turno_jornada_eventos event
      WHERE event.tipo = 'INVENTARIO_ENTREGA_REABIERTA_SIN_RECEPCION_FISICA'
        AND event.estado_despues->>'entrega_id' = v_delivery.entrega_id::text
    ) THEN
      INSERT INTO public.turno_jornada_eventos(
        almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues
      )
      VALUES(
        v_delivery.almacen_id,
        v_delivery.jornada_programacion_id,
        v_delivery.creado_por,
        'INVENTARIO_ENTREGA_REABIERTA_SIN_RECEPCION_FISICA',
        'La entrega figuraba como aceptada por el mecanismo de herencia automática, pero no existía ninguna recepción física. Se reabrió conservando los cortes históricos.',
        jsonb_build_object('entrega_id',v_delivery.entrega_id,'estado','ACEPTADA'),
        jsonb_build_object(
          'entrega_id',v_delivery.entrega_id,
          'estado','PENDIENTE_RECEPCION',
          'destino_sesion_id',v_delivery.destino_sesion_id,
          'recepcion_fisica_requerida',true,
          'inventario_inicial_historico_conservado',true
        )
      );
    END IF;
  END LOOP;
END
$repair$;

-- When a legacy auto-generated INITIAL already exists, preserve the sealed
-- base cut and add receipt-backed correction overlays instead of creating or
-- mutating a second INITIAL.
CREATE OR REPLACE FUNCTION public._bc7_crear_inicial_desde_entrega(
  p_entrega_id uuid,
  p_recepcion_id uuid,
  p_confirmado_por uuid,
  p_nota text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_e public.turno_jornada_inventario_entregas;
  v_r public.turno_jornada_inventario_recepciones;
  v_source_cut uuid;
  v_cut uuid;
  v_base_qty numeric;
  v_received_qty numeric;
  v_product_id uuid;
  v_manual_correction boolean;
  v_changed integer := 0;
  v_grouped boolean := false;
  v_receipt_lines integer;
  v_initial_lines integer;
BEGIN
  SELECT * INTO v_e
  FROM public.turno_jornada_inventario_entregas
  WHERE id=p_entrega_id
  FOR UPDATE;

  SELECT * INTO v_r
  FROM public.turno_jornada_inventario_recepciones
  WHERE id=p_recepcion_id AND entrega_id=p_entrega_id
  FOR UPDATE;

  IF v_e.id IS NULL OR v_r.id IS NULL
     OR v_e.estado<>'ACEPTADA'
     OR v_r.estado<>'ACEPTADA'
     OR v_e.destino_sesion_id IS NULL THEN
    RAISE EXCEPTION 'La entrega no está aprobada para generar el inventario inicial.'
      USING ERRCODE='23514';
  END IF;

  v_source_cut:=v_e.origen_corte_id;
  SELECT id INTO v_cut
  FROM public.turno_jornada_inventario_cortes
  WHERE turno_sesion_id=v_e.destino_sesion_id AND tipo='INICIAL'
  FOR UPDATE;

  IF v_cut IS NOT NULL THEN
    SELECT count(*)::integer INTO v_receipt_lines
    FROM public.turno_jornada_inventario_recepcion_lineas
    WHERE recepcion_id=v_r.id;

    SELECT count(*)::integer INTO v_initial_lines
    FROM public.turno_jornada_inventario_lineas
    WHERE corte_id=v_cut;

    IF v_receipt_lines=0 OR v_receipt_lines<>v_initial_lines
       OR v_receipt_lines<>(SELECT count(*) FROM public.turno_jornada_inventario_entrega_lineas
                           WHERE entrega_id=v_e.id) THEN
      RAISE EXCEPTION 'La recepción física y el inventario inicial histórico no tienen el mismo conjunto completo de productos.'
        USING ERRCODE='23514';
    END IF;

    FOR v_product_id,v_received_qty,v_base_qty IN
      SELECT receipt_line.producto_id,
             receipt_line.cantidad_recibida,
             initial_line.cantidad_contada
      FROM public.turno_jornada_inventario_recepcion_lineas receipt_line
      JOIN public.turno_jornada_inventario_lineas initial_line
        ON initial_line.corte_id=v_cut
       AND initial_line.producto_id=receipt_line.producto_id
      WHERE receipt_line.recepcion_id=v_r.id
      ORDER BY receipt_line.producto_id
    LOOP
      SELECT EXISTS(
        SELECT 1
        FROM public.turno_jornada_inventario_correcciones correction
        WHERE correction.turno_sesion_id=v_e.destino_sesion_id
          AND correction.tipo='INICIAL'
          AND correction.producto_id=v_product_id
          AND correction.vigente
          AND correction.comentario NOT LIKE 'Herencia automática del ajuste final %'
          AND correction.comentario NOT LIKE 'Recepción física conciliada desde la entrega %'
      ) INTO v_manual_correction;

      IF v_manual_correction THEN
        RAISE EXCEPTION 'El producto % ya tiene una rectificación administrativa del inventario inicial. Debe revisarse antes de aplicar la recepción física.',
          v_product_id USING ERRCODE='23514';
      END IF;

      UPDATE public.turno_jornada_inventario_correcciones
      SET vigente=false
      WHERE turno_sesion_id=v_e.destino_sesion_id
        AND tipo='INICIAL'
        AND producto_id=v_product_id
        AND vigente
        AND (
          comentario LIKE 'Herencia automática del ajuste final %'
          OR comentario LIKE 'Recepción física conciliada desde la entrega %'
        );

      IF v_received_qty IS DISTINCT FROM v_base_qty THEN
        INSERT INTO public.turno_jornada_inventario_correcciones(
          turno_sesion_id,tipo,producto_id,cantidad_original,cantidad_corregida,
          comentario,creado_por,vigente
        ) VALUES(
          v_e.destino_sesion_id,'INICIAL',v_product_id,v_base_qty,v_received_qty,
          'Recepción física conciliada desde la entrega '||v_e.id||' · recepción '||v_r.id,
          p_confirmado_por,true
        );
        v_changed:=v_changed+1;
      END IF;
    END LOOP;

    IF NOT EXISTS(
      SELECT 1 FROM public.turno_jornada_eventos event
      WHERE event.tipo='INVENTARIO_INICIAL_RECTIFICADO_RECEPCION_FISICA'
        AND event.estado_despues->>'recepcion_id'=v_r.id::text
    ) THEN
      SELECT (a.tipo='minorista') INTO v_grouped
      FROM public.almacenes a WHERE a.id=v_e.almacen_id;

      INSERT INTO public.turno_jornada_eventos(
        almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues
      )
      SELECT ds.almacen_id,ds.jornada_programacion_id,p_confirmado_por,
        'INVENTARIO_INICIAL_RECTIFICADO_RECEPCION_FISICA',
        left(coalesce(p_nota,v_r.observacion,'Recepción física aplicada sobre un INICIAL histórico previamente heredado automáticamente.'),1000),
        jsonb_build_object(
          'entrega_id',v_e.id,'recepcion_id',v_r.id,
          'corte_inicial_id',v_cut,'corte_final_origen_id',v_source_cut
        ),
        jsonb_build_object(
          'corte_inicial_id',v_cut,'recepcion_id',v_r.id,
          'rectificaciones_aplicadas',v_changed,
          'corte_inicial_base_inmutable',true,
          'inventario_agrupado_por_familia',coalesce(v_grouped,false)
        )
      FROM public.turno_sesiones ds
      WHERE ds.id=v_e.destino_sesion_id;
    END IF;

    RETURN v_cut;
  END IF;

  SELECT EXISTS(
    SELECT 1
    FROM public.almacenes a
    JOIN public.turno_sesiones ds ON ds.almacen_id=a.id
    WHERE ds.id=v_e.destino_sesion_id AND a.tipo='minorista'
  ) INTO v_grouped;

  INSERT INTO public.turno_jornada_inventario_cortes(
    turno_sesion_id,tipo,estado,creado_por,confirmado_por,observacion,origen_corte_id
  )
  VALUES(
    v_e.destino_sesion_id,'INICIAL','CONFIRMADO',
    v_r.recibido_por,p_confirmado_por,
    left(coalesce(p_nota,v_r.observacion,'Recepción de inventario compartido aprobada.'),1000),
    v_source_cut
  )
  RETURNING id INTO v_cut;

  INSERT INTO public.turno_jornada_inventario_lineas(
    corte_id,producto_id,cantidad_contada,stock_sistema
  )
  SELECT v_cut,receipt_line.producto_id,delivery_line.cantidad_efectiva,
    CASE WHEN v_grouped THEN coalesce((
      SELECT sum(stock_row.cantidad)
      FROM public.stock stock_row
      JOIN public.productos stock_product ON stock_product.id=stock_row.producto_id
      WHERE stock_row.almacen_id=destination.almacen_id
        AND (stock_product.id=receipt_line.producto_id
          OR stock_product.producto_padre_id=receipt_line.producto_id)
    ),0) ELSE coalesce((
      SELECT stock_row.cantidad
      FROM public.stock stock_row
      WHERE stock_row.almacen_id=destination.almacen_id
        AND stock_row.producto_id=receipt_line.producto_id
      LIMIT 1
    ),0) END
  FROM public.turno_jornada_inventario_recepcion_lineas receipt_line
  JOIN public.turno_jornada_inventario_entrega_lineas delivery_line
    ON delivery_line.entrega_id=v_e.id
   AND delivery_line.producto_id=receipt_line.producto_id
  JOIN public.turno_sesiones destination
    ON destination.id=v_e.destino_sesion_id
  WHERE receipt_line.recepcion_id=v_r.id;

  IF NOT EXISTS(
    SELECT 1 FROM public.turno_jornada_inventario_cortes initial_cut
    WHERE initial_cut.id=v_cut
      AND (SELECT count(*) FROM public.turno_jornada_inventario_lineas l
           WHERE l.corte_id=initial_cut.id)
        =(SELECT count(*) FROM public.turno_jornada_inventario_entrega_lineas l
           WHERE l.entrega_id=v_e.id)
  ) THEN
    RAISE EXCEPTION 'No se pudo materializar el inventario inicial completo.'
      USING ERRCODE='23514';
  END IF;

  INSERT INTO public.turno_jornada_eventos(
    almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues
  )
  SELECT destination.almacen_id,destination.jornada_programacion_id,p_confirmado_por,
    'INVENTARIO_INICIAL_RECIBIDO',
    left(coalesce(p_nota,v_r.observacion,'Recepción de inventario compartido confirmada.'),1000),
    jsonb_build_object('entrega_id',v_e.id,'recepcion_id',v_r.id,'corte_final_origen_id',v_source_cut),
    jsonb_build_object(
      'corte_inicial_id',v_cut,'recibido_por',v_r.recibido_por,
      'confirmado_por',p_confirmado_por,'inventario_agrupado_por_familia',v_grouped
    )
  FROM public.turno_sesiones destination
  WHERE destination.id=v_e.destino_sesion_id;

  RETURN v_cut;
END
$function$;

REVOKE ALL ON FUNCTION public._bc7_crear_inicial_desde_entrega(uuid,uuid,uuid,text)
  FROM PUBLIC,anon,authenticated;

