-- Paired, audited correction for an inherited opening count.
-- It updates the successor INITIAL overlay, the exact predecessor FINAL overlay,
-- and the accepted automatic handover line in one transaction. Original cut rows,
-- manual receipts and global stock remain untouched.
CREATE OR REPLACE FUNCTION public.bc7_obtener_contexto_inicio_heredado_jornada(
  p_turno_sesion_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_successor public.turno_sesiones%ROWTYPE;
  v_initial public.turno_jornada_inventario_cortes%ROWTYPE;
  v_source_cut public.turno_jornada_inventario_cortes%ROWTYPE;
  v_source public.turno_sesiones%ROWTYPE;
  v_delivery public.turno_jornada_inventario_entregas%ROWTYPE;
  v_target_turn public.turnos%ROWTYPE;
  v_receipt_count integer := 0;
  v_turn_state text;
  v_reason text;
  v_can_correct boolean := false;
  v_products jsonb := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() THEN
    RAISE EXCEPTION 'Solo Dueño/Admin puede consultar una rectificación de inventario heredado.'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_successor
  FROM public.turno_sesiones
  WHERE id = p_turno_sesion_id
  FOR SHARE;

  IF NOT FOUND OR v_successor.bloque <> 'JORNADA' THEN
    RAISE EXCEPTION 'La jornada seleccionada no existe o no es válida.'
      USING ERRCODE = '23503';
  END IF;

  SELECT * INTO v_initial
  FROM public.turno_jornada_inventario_cortes
  WHERE turno_sesion_id = v_successor.id
    AND tipo = 'INICIAL'
    AND estado = 'CONFIRMADO'
  ORDER BY confirmado_en DESC, creado_en DESC
  LIMIT 1;

  IF NOT FOUND OR v_initial.origen_corte_id IS NULL THEN
    RETURN jsonb_build_object(
      'heredado', false,
      'corregible', false,
      'motivo', 'Esta jornada no tiene un inventario inicial heredado de otro cierre.'
    );
  END IF;

  SELECT * INTO v_source_cut
  FROM public.turno_jornada_inventario_cortes
  WHERE id = v_initial.origen_corte_id
    AND tipo = 'FINAL'
    AND estado = 'CONFIRMADO';

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'heredado', true,
      'corregible', false,
      'motivo', 'No se encontró el corte final original del que procede este inicio.',
      'corte_inicial_id', v_initial.id
    );
  END IF;

  SELECT * INTO v_source
  FROM public.turno_sesiones
  WHERE id = v_source_cut.turno_sesion_id
    AND bloque = 'JORNADA'
    AND almacen_id = v_successor.almacen_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'heredado', true,
      'corregible', false,
      'motivo', 'La jornada de origen no pertenece al mismo almacén.',
      'corte_inicial_id', v_initial.id,
      'corte_final_origen_id', v_source_cut.id
    );
  END IF;

  SELECT * INTO v_delivery
  FROM public.turno_jornada_inventario_entregas
  WHERE origen_sesion_id = v_source.id
    AND origen_corte_id = v_source_cut.id
    AND destino_sesion_id = v_successor.id
    AND estado = 'ACEPTADA'
  ORDER BY actualizado_en DESC NULLS LAST, creado_en DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'heredado', true,
      'corregible', false,
      'motivo', 'No existe una entrega automática aceptada que vincule ambos cierres.',
      'corte_inicial_id', v_initial.id,
      'corte_final_origen_id', v_source_cut.id,
      'sesion_origen_id', v_source.id
    );
  END IF;

  SELECT count(*) INTO v_receipt_count
  FROM public.turno_jornada_inventario_recepciones
  WHERE entrega_id = v_delivery.id;

  SELECT * INTO v_target_turn
  FROM public.turnos
  WHERE id = v_successor.turno_id;

  v_turn_state := upper(coalesce(v_target_turn.estado_maestro, v_target_turn.estado, ''));

  IF v_receipt_count > 0 THEN
    v_reason := 'Existe una recepción física registrada. Debe conciliarse esa recepción sin reescribir su evidencia.';
  ELSIF v_source.estado NOT IN ('COMPLETADA', 'CERRADA_OPERATIVAMENTE') THEN
    v_reason := 'La jornada anterior todavía no está cerrada operativamente.';
  ELSIF v_successor.estado NOT IN ('EN_CURSO', 'CERRADA_OPERATIVAMENTE', 'COMPLETADA') THEN
    v_reason := 'La jornada sucesora no admite rectificaciones en su estado actual.';
  ELSIF v_target_turn.id IS NULL OR v_turn_state IN ('CERRADO', 'CANCELADO', 'ANULADO', 'COMPLETADO') THEN
    v_reason := 'El turno sucesor está cerrado. Se necesita una reapertura administrativa antes de corregirlo.';
  ELSIF v_source.almacen_id IS DISTINCT FROM v_successor.almacen_id THEN
    v_reason := 'La jornada anterior y la sucesora pertenecen a almacenes distintos.';
  ELSE
    v_can_correct := true;
    v_reason := 'El inicio está vinculado a un cierre anterior y puede corregirse en pareja. El servidor bloqueará el guardado si detecta movimientos intermedios.';
  END IF;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'producto_id', p.id,
        'nombre', p.nombre,
        'unidad', p.unidad,
        'cantidad_inicial', coalesce(initial_correction.cantidad_corregida, initial_line.cantidad_contada),
        'cantidad_final_origen', coalesce(source_correction.cantidad_corregida, source_line.cantidad_contada),
        'cantidad_entregada', delivery_line.cantidad_declarada,
        'cantidad_efectiva', delivery_line.cantidad_efectiva
      )
      ORDER BY p.nombre
    ),
    '[]'::jsonb
  )
  INTO v_products
  FROM public.turno_jornada_inventario_lineas initial_line
  JOIN public.productos p ON p.id = initial_line.producto_id
  JOIN public.turno_jornada_inventario_lineas source_line
    ON source_line.corte_id = v_source_cut.id
   AND source_line.producto_id = initial_line.producto_id
  LEFT JOIN LATERAL (
    SELECT c.cantidad_corregida
    FROM public.turno_jornada_inventario_correcciones c
    WHERE c.turno_sesion_id = v_successor.id
      AND c.tipo = 'INICIAL'
      AND c.producto_id = initial_line.producto_id
      AND c.vigente
    ORDER BY c.creado_en DESC, c.id DESC
    LIMIT 1
  ) initial_correction ON true
  LEFT JOIN LATERAL (
    SELECT c.cantidad_corregida
    FROM public.turno_jornada_inventario_correcciones c
    WHERE c.turno_sesion_id = v_source.id
      AND c.tipo = 'FINAL'
      AND c.producto_id = initial_line.producto_id
      AND c.vigente
    ORDER BY c.creado_en DESC, c.id DESC
    LIMIT 1
  ) source_correction ON true
  LEFT JOIN public.turno_jornada_inventario_entrega_lineas delivery_line
    ON delivery_line.entrega_id = v_delivery.id
   AND delivery_line.producto_id = initial_line.producto_id
  WHERE initial_line.corte_id = v_initial.id;

  RETURN jsonb_build_object(
    'heredado', true,
    'corregible', v_can_correct,
    'motivo', v_reason,
    'sesion_sucesora_id', v_successor.id,
    'fecha_sucesora', v_successor.fecha,
    'corte_inicial_id', v_initial.id,
    'sesion_origen_id', v_source.id,
    'fecha_origen', v_source.fecha,
    'corte_final_origen_id', v_source_cut.id,
    'entrega_id', v_delivery.id,
    'productos', v_products,
    'recepcion_fisica_registrada', v_receipt_count > 0
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.bc7_corregir_inventario_inicial_heredado_jornada(
  p_turno_sesion_id uuid,
  p_correcciones jsonb,
  p_comentario text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_successor public.turno_sesiones%ROWTYPE;
  v_initial public.turno_jornada_inventario_cortes%ROWTYPE;
  v_source_cut public.turno_jornada_inventario_cortes%ROWTYPE;
  v_source public.turno_sesiones%ROWTYPE;
  v_delivery public.turno_jornada_inventario_entregas%ROWTYPE;
  v_target_turn public.turnos%ROWTYPE;
  v_item jsonb;
  v_product public.productos%ROWTYPE;
  v_delivery_line public.turno_jornada_inventario_entrega_lineas%ROWTYPE;
  v_product_id uuid;
  v_family_id uuid;
  v_new_qty numeric;
  v_old_initial numeric;
  v_old_source numeric;
  v_start timestamptz;
  v_end timestamptz;
  v_comment text;
  v_items jsonb := '[]'::jsonb;
  v_results jsonb := '[]'::jsonb;
  v_event_payload jsonb;
  v_source_changed boolean;
  v_initial_changed boolean;
  v_delivery_changed boolean;
  v_source_count integer := 0;
  v_initial_count integer := 0;
  v_delivery_count integer := 0;
  v_count integer := 0;
  v_turn_state text;
BEGIN
  IF v_actor IS NULL OR NOT public.bc_actor_is_admin() THEN
    RAISE EXCEPTION 'Solo Dueño/Admin puede rectificar un inicio heredado.'
      USING ERRCODE = '42501';
  END IF;

  IF p_turno_sesion_id IS NULL
     OR p_correcciones IS NULL
     OR jsonb_typeof(p_correcciones) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_correcciones) < 1
     OR jsonb_array_length(p_correcciones) > 200
     OR length(btrim(coalesce(p_comentario, ''))) < 5
     OR length(btrim(coalesce(p_comentario, ''))) > 500 THEN
    RAISE EXCEPTION 'Indica entre 1 y 200 productos y un motivo de entre 5 y 500 caracteres.'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_correcciones) item(value)
    GROUP BY item.value->>'producto_id'
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'No repitas productos en la misma rectificación.'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_successor
  FROM public.turno_sesiones
  WHERE id = p_turno_sesion_id
    AND bloque = 'JORNADA'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'La jornada sucesora no existe.'
      USING ERRCODE = '23503';
  END IF;

  IF v_successor.estado NOT IN ('EN_CURSO', 'CERRADA_OPERATIVAMENTE', 'COMPLETADA') THEN
    RAISE EXCEPTION 'La jornada sucesora no admite rectificaciones en su estado actual.'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_initial
  FROM public.turno_jornada_inventario_cortes
  WHERE turno_sesion_id = v_successor.id
    AND tipo = 'INICIAL'
    AND estado = 'CONFIRMADO'
  ORDER BY confirmado_en DESC, creado_en DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND OR v_initial.origen_corte_id IS NULL THEN
    RAISE EXCEPTION 'El inventario inicial de esta jornada no procede de un cierre anterior.'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_source_cut
  FROM public.turno_jornada_inventario_cortes
  WHERE id = v_initial.origen_corte_id
    AND tipo = 'FINAL'
    AND estado = 'CONFIRMADO'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No se encontró el corte final original del inicio heredado.'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_source
  FROM public.turno_sesiones
  WHERE id = v_source_cut.turno_sesion_id
    AND bloque = 'JORNADA'
    AND almacen_id = v_successor.almacen_id
  FOR UPDATE;

  IF NOT FOUND OR v_source.estado NOT IN ('COMPLETADA', 'CERRADA_OPERATIVAMENTE') THEN
    RAISE EXCEPTION 'La jornada anterior debe estar cerrada operativamente y pertenecer al mismo almacén.'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_delivery
  FROM public.turno_jornada_inventario_entregas
  WHERE origen_sesion_id = v_source.id
    AND origen_corte_id = v_source_cut.id
    AND destino_sesion_id = v_successor.id
    AND estado = 'ACEPTADA'
  ORDER BY actualizado_en DESC NULLS LAST, creado_en DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No existe una entrega automática aceptada que vincule ambos cierres.'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.turno_jornada_inventario_recepciones
    WHERE entrega_id = v_delivery.id
  ) THEN
    RAISE EXCEPTION 'Esta entrega tiene una recepción física registrada. Usa la conciliación de recepción para preservar el conteo recibido.'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_target_turn
  FROM public.turnos
  WHERE id = v_successor.turno_id
  FOR UPDATE;

  v_turn_state := upper(coalesce(v_target_turn.estado_maestro, v_target_turn.estado, ''));
  IF v_target_turn.id IS NULL OR v_turn_state IN ('CERRADO', 'CANCELADO', 'ANULADO', 'COMPLETADO') THEN
    RAISE EXCEPTION 'El turno sucesor está cerrado. Reábrelo administrativamente antes de rectificar el inicio.'
      USING ERRCODE = '23514';
  END IF;

  v_start := coalesce(v_source.corte_operativo_at, v_source_cut.confirmado_en);
  v_end := v_initial.confirmado_en;
  IF v_start IS NULL OR v_end IS NULL OR v_end <= v_start THEN
    RAISE EXCEPTION 'No se puede verificar el intervalo entre el cierre anterior y el inicio heredado.'
      USING ERRCODE = '23514';
  END IF;

  v_comment := left(
    'Rectificación pareada del inicio heredado y del cierre anterior. ' ||
    'Jornada sucesora ' || v_successor.fecha::text || '. ' || btrim(p_comentario),
    500
  );

  -- Validate the complete batch before writing anything. If even one product
  -- had a movement between the predecessor cut and the inherited opening,
  -- the entire operation is rejected atomically.
  FOR v_item IN
    SELECT value FROM jsonb_array_elements(p_correcciones) AS item(value)
  LOOP
    IF jsonb_typeof(v_item) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Cada corrección debe identificar un producto y una cantidad.'
        USING ERRCODE = '22023';
    END IF;

    v_product_id := nullif(btrim(v_item->>'producto_id'), '')::uuid;
    v_new_qty := nullif(v_item->>'cantidad', '')::numeric;

    IF v_product_id IS NULL OR v_new_qty IS NULL OR v_new_qty < 0 OR v_new_qty > 9999999999.999 THEN
      RAISE EXCEPTION 'La cantidad corregida debe ser un número no negativo válido.'
        USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_product
    FROM public.productos
    WHERE id = v_product_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Producto no encontrado: %', v_product_id
        USING ERRCODE = '23503';
    END IF;

    v_family_id := coalesce(v_product.producto_padre_id, v_product.id);

    SELECT coalesce(
      (
        SELECT c.cantidad_corregida
        FROM public.turno_jornada_inventario_correcciones c
        WHERE c.turno_sesion_id = v_successor.id
          AND c.tipo = 'INICIAL'
          AND c.producto_id = v_product_id
          AND c.vigente
        ORDER BY c.creado_en DESC, c.id DESC
        LIMIT 1
      ),
      (
        SELECT l.cantidad_contada
        FROM public.turno_jornada_inventario_lineas l
        WHERE l.corte_id = v_initial.id
          AND l.producto_id = v_product_id
        LIMIT 1
      )
    ) INTO v_old_initial;

    SELECT coalesce(
      (
        SELECT c.cantidad_corregida
        FROM public.turno_jornada_inventario_correcciones c
        WHERE c.turno_sesion_id = v_source.id
          AND c.tipo = 'FINAL'
          AND c.producto_id = v_product_id
          AND c.vigente
        ORDER BY c.creado_en DESC, c.id DESC
        LIMIT 1
      ),
      (
        SELECT l.cantidad_contada
        FROM public.turno_jornada_inventario_lineas l
        WHERE l.corte_id = v_source_cut.id
          AND l.producto_id = v_product_id
        LIMIT 1
      )
    ) INTO v_old_source;

    IF v_old_initial IS NULL OR v_old_source IS NULL THEN
      RAISE EXCEPTION 'El producto % no aparece tanto en el inicio heredado como en el cierre anterior.', v_product.nombre
        USING ERRCODE = '23514';
    END IF;

    SELECT * INTO v_delivery_line
    FROM public.turno_jornada_inventario_entrega_lineas
    WHERE entrega_id = v_delivery.id
      AND producto_id = v_product_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'La entrega aceptada no contiene el producto %.', v_product.nombre
        USING ERRCODE = '23514';
    END IF;

    IF coalesce(v_delivery_line.cantidad_efectiva, v_delivery_line.cantidad_declarada)
       IS DISTINCT FROM v_old_source THEN
      RAISE EXCEPTION 'La línea de entrega de % no coincide con el cierre efectivo anterior. Se requiere revisar la continuidad antes de corregir.', v_product.nombre
        USING ERRCODE = '23514';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.transferencias t
      JOIN public.transferencias_lineas tl ON tl.transferencia_id = t.id
      JOIN public.productos mp ON mp.id = tl.producto_id
      WHERE (t.almacen_origen_id = v_source.almacen_id OR t.almacen_destino_id = v_source.almacen_id)
        AND lower(t.estado) = 'completada'
        AND t.fecha > v_start AND t.fecha <= v_end
        AND coalesce(mp.producto_padre_id, mp.id) = v_family_id
      UNION ALL
      SELECT 1
      FROM public.ventas v
      JOIN public.ventas_lineas vl ON vl.venta_id = v.id
      JOIN public.productos mp ON mp.id = vl.producto_id
      WHERE v.almacen_id = v_source.almacen_id
        AND v.fecha > v_start AND v.fecha <= v_end
        AND coalesce(mp.producto_padre_id, mp.id) = v_family_id
      UNION ALL
      SELECT 1
      FROM public.vales_salida vs
      JOIN public.productos mp ON mp.id = vs.producto_id
      WHERE vs.almacen_id = v_source.almacen_id
        AND upper(coalesce(vs.estado, 'REGISTRADO')) NOT IN ('PENDIENTE', 'RECHAZADO', 'CANCELADO', 'ANULADO')
        AND vs.fecha > v_start AND vs.fecha <= v_end
        AND coalesce(mp.producto_padre_id, mp.id) = v_family_id
      UNION ALL
      SELECT 1
      FROM public.lotes_compra lc
      JOIN public.productos mp ON mp.id = lc.producto_id
      WHERE lc.almacen_id = v_source.almacen_id
        AND lower(coalesce(lc.origen, '')) = 'compra'
        AND lc.fecha_compra > v_start AND lc.fecha_compra <= v_end
        AND coalesce(mp.producto_padre_id, mp.id) = v_family_id
      UNION ALL
      SELECT 1
      FROM public.reinversiones ri
      JOIN public.reinversiones_lineas ril ON ril.reinversion_id = ri.id
      JOIN public.productos mp ON mp.id = ril.producto_id
      WHERE ri.almacen_id = v_source.almacen_id
        AND ri.fecha > v_start AND ri.fecha <= v_end
        AND coalesce(mp.producto_padre_id, mp.id) = v_family_id
      UNION ALL
      SELECT 1
      FROM public.bajas b
      JOIN public.productos mp ON mp.id = b.producto_id
      WHERE b.almacen_id = v_source.almacen_id
        AND upper(coalesce(b.estado, '')) NOT IN ('RECHAZADA', 'CANCELADA', 'ANULADA')
        AND coalesce(b.fecha_revision, b.actualizado_en, b.creado_en) > v_start
        AND coalesce(b.fecha_revision, b.actualizado_en, b.creado_en) <= v_end
        AND coalesce(mp.producto_padre_id, mp.id) = v_family_id
      UNION ALL
      SELECT 1
      FROM public.mermas m
      JOIN public.productos mp ON mp.id = m.producto_id
      WHERE m.almacen_id = v_source.almacen_id
        AND upper(coalesce(m.estado, '')) NOT IN ('RECHAZADA', 'CANCELADA', 'ANULADA')
        AND coalesce(m.fecha_revision, m.actualizado_en, m.creado_en) > v_start
        AND coalesce(m.fecha_revision, m.actualizado_en, m.creado_en) <= v_end
        AND coalesce(mp.producto_padre_id, mp.id) = v_family_id
      UNION ALL
      SELECT 1
      FROM public.stock st
      JOIN public.productos mp ON mp.id = st.producto_id
      WHERE st.almacen_id = v_source.almacen_id
        AND st.updated_at > v_start AND st.updated_at <= v_end
        AND coalesce(mp.producto_padre_id, mp.id) = v_family_id
      UNION ALL
      SELECT 1
      FROM public.turno_jornada_inventario_correcciones ic
      JOIN public.productos mp ON mp.id = ic.producto_id
      WHERE ic.turno_sesion_id NOT IN (v_source.id, v_successor.id)
        AND ic.creado_en > v_start AND ic.creado_en <= v_end
        AND coalesce(mp.producto_padre_id, mp.id) = v_family_id
      UNION ALL
      SELECT 1
      FROM public.turno_jornada_rectificaciones_inventario_post_cierre rc
      JOIN public.productos mp ON mp.id = rc.producto_id
      WHERE rc.turno_sesion_id NOT IN (v_source.id, v_successor.id)
        AND rc.creado_en > v_start AND rc.creado_en <= v_end
        AND coalesce(mp.producto_padre_id, mp.id) = v_family_id
      UNION ALL
      SELECT 1
      FROM public.turno_jornada_inventario_entregas other_delivery
      JOIN public.turno_jornada_inventario_entrega_lineas other_line
        ON other_line.entrega_id = other_delivery.id
      JOIN public.productos mp ON mp.id = other_line.producto_id
      WHERE other_delivery.almacen_id = v_source.almacen_id
        AND other_delivery.id <> v_delivery.id
        AND other_delivery.creado_en > v_start AND other_delivery.creado_en <= v_end
        AND coalesce(mp.producto_padre_id, mp.id) = v_family_id
      UNION ALL
      SELECT 1
      FROM public.turno_jornada_inventario_recepciones other_receipt
      JOIN public.turno_jornada_inventario_entregas other_delivery
        ON other_delivery.id = other_receipt.entrega_id
      JOIN public.turno_jornada_inventario_recepcion_lineas other_line
        ON other_line.recepcion_id = other_receipt.id
      JOIN public.productos mp ON mp.id = other_line.producto_id
      WHERE other_delivery.almacen_id = v_source.almacen_id
        AND other_delivery.id <> v_delivery.id
        AND other_receipt.estado = 'ACEPTADA'
        AND other_receipt.recibido_en > v_start AND other_receipt.recibido_en <= v_end
        AND coalesce(mp.producto_padre_id, mp.id) = v_family_id
    ) THEN
      RAISE EXCEPTION 'No se puede corregir % en pareja: hay movimientos de esta familia entre el cierre anterior y el inicio heredado. No se modificó ningún dato.', v_product.nombre
        USING ERRCODE = '23514';
    END IF;

    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'producto_id', v_product_id,
      'nombre', v_product.nombre,
      'cantidad_inicial_anterior', v_old_initial,
      'cantidad_final_anterior', v_old_source,
      'cantidad_nueva', v_new_qty,
      'entrega_linea_id', v_delivery_line.id,
      'cantidad_entregada_anterior', v_delivery_line.cantidad_declarada,
      'cantidad_efectiva_anterior', v_delivery_line.cantidad_efectiva
    ));
  END LOOP;

  -- Apply the complete validated batch. Corrections are append-only overlays;
  -- the original physical cuts are never rewritten.
  FOR v_item IN
    SELECT value FROM jsonb_array_elements(v_items) AS item(value)
  LOOP
    v_product_id := (v_item->>'producto_id')::uuid;
    v_old_initial := (v_item->>'cantidad_inicial_anterior')::numeric;
    v_old_source := (v_item->>'cantidad_final_anterior')::numeric;
    v_new_qty := (v_item->>'cantidad_nueva')::numeric;
    v_source_changed := v_old_source IS DISTINCT FROM v_new_qty;
    v_initial_changed := v_old_initial IS DISTINCT FROM v_new_qty;
    v_delivery_changed :=
      (v_item->>'cantidad_entregada_anterior')::numeric IS DISTINCT FROM v_new_qty
      OR (
        v_item->>'cantidad_efectiva_anterior' IS NOT NULL
        AND (v_item->>'cantidad_efectiva_anterior')::numeric IS DISTINCT FROM v_new_qty
      );

    IF v_source_changed THEN
      UPDATE public.turno_jornada_inventario_correcciones
      SET vigente = false
      WHERE turno_sesion_id = v_source.id
        AND tipo = 'FINAL'
        AND producto_id = v_product_id
        AND vigente;

      INSERT INTO public.turno_jornada_inventario_correcciones(
        turno_sesion_id, tipo, producto_id, cantidad_original,
        cantidad_corregida, comentario, creado_por, vigente
      ) VALUES (
        v_source.id, 'FINAL', v_product_id, v_old_source,
        v_new_qty, v_comment, v_actor, true
      );
      v_source_count := v_source_count + 1;
    END IF;

    IF v_initial_changed THEN
      UPDATE public.turno_jornada_inventario_correcciones
      SET vigente = false
      WHERE turno_sesion_id = v_successor.id
        AND tipo = 'INICIAL'
        AND producto_id = v_product_id
        AND vigente;

      INSERT INTO public.turno_jornada_inventario_correcciones(
        turno_sesion_id, tipo, producto_id, cantidad_original,
        cantidad_corregida, comentario, creado_por, vigente
      ) VALUES (
        v_successor.id, 'INICIAL', v_product_id, v_old_initial,
        v_new_qty, v_comment, v_actor, true
      );
      v_initial_count := v_initial_count + 1;
    END IF;

    IF v_delivery_changed THEN
      UPDATE public.turno_jornada_inventario_entrega_lineas
      SET cantidad_declarada = v_new_qty,
          cantidad_efectiva = CASE
            WHEN cantidad_efectiva IS NULL THEN NULL
            ELSE v_new_qty
          END
      WHERE id = (v_item->>'entrega_linea_id')::uuid;

      UPDATE public.turno_jornada_inventario_entregas
      SET actualizado_en = now()
      WHERE id = v_delivery.id;

      v_delivery_count := v_delivery_count + 1;
    END IF;

    v_event_payload := jsonb_build_object(
      'producto_id', v_product_id,
      'producto', v_item->>'nombre',
      'cantidad_inicial_anterior', v_old_initial,
      'cantidad_final_anterior', v_old_source,
      'cantidad_nueva_pareada', v_new_qty,
      'sesion_origen_id', v_source.id,
      'sesion_sucesora_id', v_successor.id,
      'corte_final_origen_id', v_source_cut.id,
      'corte_inicial_sucesor_id', v_initial.id,
      'entrega_id', v_delivery.id,
      'cierre_anterior_actualizado', v_source_changed,
      'inicio_heredado_actualizado', v_initial_changed,
      'linea_entrega_automatica_actualizada', v_delivery_changed,
      'recepcion_fisica_modificada', false,
      'cortes_originales_modificados', false,
      'stock_global_modificado', false,
      'motivo', v_comment
    );

    INSERT INTO public.turno_jornada_eventos(
      almacen_id, programacion_id, actor_user_id, tipo, motivo,
      estado_antes, estado_despues
    ) VALUES
    (
      v_source.almacen_id, v_source.jornada_programacion_id, v_actor,
      'JORNADA_FINAL_RECTIFICADO_DESDE_INICIAL_SUCESOR',
      v_comment,
      jsonb_build_object('producto_id', v_product_id, 'cantidad_final', v_old_source),
      v_event_payload
    ),
    (
      v_successor.almacen_id, v_successor.jornada_programacion_id, v_actor,
      'JORNADA_INICIAL_HEREDADO_RECTIFICADO',
      v_comment,
      jsonb_build_object('producto_id', v_product_id, 'cantidad_inicial', v_old_initial),
      v_event_payload
    );

    INSERT INTO public.turno_eventos(
      turno_id, turno_sesion_id, actor_user_id, tipo, payload
    ) VALUES
    (
      v_source.turno_id, v_source.id, v_actor,
      'JORNADA_FINAL_RECTIFICADO_DESDE_INICIAL_SUCESOR',
      v_event_payload
    ),
    (
      v_successor.turno_id, v_successor.id, v_actor,
      'JORNADA_INICIAL_HEREDADO_RECTIFICADO',
      v_event_payload
    );

    v_results := v_results || jsonb_build_array(v_event_payload);
    v_count := v_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'paired', true,
    'productos_corregidos', v_count,
    'cierres_anteriores_actualizados', v_source_count,
    'inicios_heredados_actualizados', v_initial_count,
    'lineas_entrega_automatica_actualizadas', v_delivery_count,
    'sesion_origen_id', v_source.id,
    'fecha_origen', v_source.fecha,
    'sesion_sucesora_id', v_successor.id,
    'fecha_sucesora', v_successor.fecha,
    'stock_global_modificado', false,
    'cortes_originales_modificados', false,
    'recepciones_fisicas_modificadas', false,
    'resultados', v_results
  );
END;
$$;

REVOKE ALL ON FUNCTION public.bc7_obtener_contexto_inicio_heredado_jornada(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bc7_obtener_contexto_inicio_heredado_jornada(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.bc7_corregir_inventario_inicial_heredado_jornada(uuid, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bc7_corregir_inventario_inicial_heredado_jornada(uuid, jsonb, text) TO authenticated;

COMMENT ON FUNCTION public.bc7_obtener_contexto_inicio_heredado_jornada(uuid)
IS 'Contexto de un inventario inicial heredado para mostrar al Dueño/Admin si existe una entrega automática rectificable.';

COMMENT ON FUNCTION public.bc7_corregir_inventario_inicial_heredado_jornada(uuid, jsonb, text)
IS 'Rectifica atómicamente el inicio heredado y el cierre final exacto de su jornada anterior; preserva cortes originales, recepciones físicas y stock global, y bloquea movimientos intermedios.';

-- A reinvestment is already an applied, paid purchase. Its per-unit amount
-- becomes the product reference cost for future calculations, while the FIFO
-- lot keeps its own immutable purchase cost and the history trigger records it.
DO $migration$
DECLARE
  v_definition text;
  v_anchor text;
  v_replacement text;
  v_event_anchor text;
  v_event_replacement text;
BEGIN
  SELECT pg_get_functiondef(
    'public.bc7_registrar_reinversion_jornada(uuid,jsonb,uuid,text)'::regprocedure
  ) INTO v_definition;

  v_anchor := $anchor$      now(),'reinversion',v_uid,NULL
    );

    UPDATE public.stock st
    SET cantidad=st.cantidad+(v_line->>'cantidad_base')::numeric,updated_at=now()$anchor$;

  v_replacement := $replacement$      now(),'reinversion',v_uid,NULL
    );

    UPDATE public.productos p
    SET costo_unitario_referencia = round(
      (v_line->>'costo_total')::numeric / (v_line->>'cantidad_base')::numeric,
      4
    )
    WHERE p.id = (v_line->>'producto_id')::uuid;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'No se pudo actualizar el costo de referencia del producto.'
        USING ERRCODE = '23503';
    END IF;

    UPDATE public.stock st
    SET cantidad=st.cantidad+(v_line->>'cantidad_base')::numeric,updated_at=now()$replacement$;

  IF v_definition IS NULL OR position(v_anchor IN v_definition) = 0 THEN
    RAISE EXCEPTION 'No se encontró el punto seguro para actualizar el costo de referencia en bc7_registrar_reinversion_jornada.';
  END IF;

  v_definition := replace(v_definition, v_anchor, v_replacement);

  v_event_anchor := $event_anchor$'stock_global_actualizado',true,'lotes_fifo_creados',true,'salida_caja_registrada',true,$event_anchor$;
  v_event_replacement := $event_replacement$'stock_global_actualizado',true,'lotes_fifo_creados',true,'salida_caja_registrada',true,'costo_unitario_referencia_actualizado',true,$event_replacement$;

  IF position(v_event_anchor IN v_definition) = 0 THEN
    RAISE EXCEPTION 'No se encontró el punto de auditoría de reinversión para registrar el costo de referencia.';
  END IF;

  v_definition := replace(v_definition, v_event_anchor, v_event_replacement);
  EXECUTE v_definition;
END;
$migration$;
