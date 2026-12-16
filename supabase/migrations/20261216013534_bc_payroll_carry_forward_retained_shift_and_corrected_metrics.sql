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
  v_loss_timing jsonb:='[]'::jsonb;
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
  v_retroactive:=coalesce(v_s.apertura_retroactiva,false);
  SELECT (a.tipo='minorista') INTO v_is_retail FROM public.almacenes a WHERE a.id=v_s.almacen_id;
  IF NOT v_is_retail THEN
    RETURN jsonb_build_object('aplica',false,'motivo','La liquidación por diferencia de inventario está habilitada para almacenes minoristas.');
  END IF;
  SELECT * INTO v_initial FROM public.turno_jornada_inventario_cortes
  WHERE turno_sesion_id=v_s.id AND tipo='INICIAL' AND estado='CONFIRMADO';
  SELECT * INTO v_final FROM public.turno_jornada_inventario_cortes
  WHERE turno_sesion_id=v_s.id AND tipo='FINAL' AND estado='CONFIRMADO';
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

AND (
  source_cut.corte_sucesora_origen_id=v_initial.id
  OR (
    source_cut.corte_sucesora_origen_id IS NULL
    AND source_session.corte_operativo_at IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.turno_jornada_inventario_entregas handover
      JOIN public.turno_jornada_inventario_recepciones receipt
        ON receipt.entrega_id=handover.id AND receipt.estado='ACEPTADA'
      JOIN public.turno_sesiones destination
        ON destination.id=handover.destino_sesion_id
      WHERE handover.origen_corte_id=source_cut.id
        AND handover.origen_sesion_id=source_session.id
        AND handover.destino_sesion_id=v_initial.turno_sesion_id
        AND handover.estado='ACEPTADA'
        AND handover.almacen_id=source_session.almacen_id
        AND destination.almacen_id=source_session.almacen_id
        AND destination.fecha>source_session.fecha
        AND source_session.corte_operativo_at<=v_initial.confirmado_en
    )
  )
)

      ),
      v_initial.confirmado_en,v_initial.creado_en,v_turno.apertura_real
    )
    ELSE coalesce(v_initial.confirmado_en,v_initial.creado_en,v_turno.apertura_real)
  END;
  v_start_at:=coalesce((select ic.inicio_heredado_at from public.turno_jornada_inventario_cortes ic where ic.id=v_initial.id),v_start_at);
  v_end_at:=CASE
    WHEN v_s.corte_operativo_at IS NOT NULL
      THEN v_s.corte_operativo_at
    ELSE coalesce(v_final.confirmado_en,v_final.creado_en,now())
  END;
  v_rate:=v_p.salario_porcentaje;

  -- Approved Bajas/Mermas registered or approved after the immutable final cut
  -- require an explicit Owner decision before sales/salary can be calculated.
  SELECT count(*)::integer INTO v_pending_post
  FROM (
    SELECT b.id FROM public.bajas b
    WHERE b.turno_sesion_id=v_s.id AND b.estado='APROBADA'
      AND coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)>v_end_at
      AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
        WHERE mr.turno_sesion_id=v_s.id AND mr.tipo_movimiento='BAJA' AND mr.movimiento_id=b.id)
    UNION ALL
    SELECT m.id FROM public.mermas m
    WHERE m.turno_sesion_id=v_s.id AND m.estado='APROBADA'
      AND coalesce(m.fecha_revision,m.actualizado_en,m.creado_en)>v_end_at
      AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
        WHERE mr.turno_sesion_id=v_s.id AND mr.tipo_movimiento='MERMA' AND mr.movimiento_id=m.id)
  ) unresolved;

  WITH
initial_lines AS (
    SELECT l.producto_id AS product_id,
      coalesce(postcut.cantidad_corregida,c.cantidad_corregida,l.cantidad_contada)::numeric AS qty
    FROM public.turno_jornada_inventario_lineas l
    LEFT JOIN public.turno_jornada_inventario_correcciones c
      ON c.turno_sesion_id=v_s.id AND c.tipo='INICIAL'
      AND c.producto_id=l.producto_id AND c.vigente
    LEFT JOIN LATERAL (
      SELECT r.cantidad_corregida
      FROM public.turno_jornada_rectificaciones_inventario_post_cierre r
      WHERE r.turno_sesion_id=v_s.id AND r.tipo='INVENTARIO_INICIAL'
        AND r.producto_id=l.producto_id
      ORDER BY r.version DESC,r.creado_en DESC,r.id DESC LIMIT 1
    ) postcut ON true
    WHERE l.corte_id=v_initial.id
    UNION ALL
    SELECT latest.producto_id,latest.cantidad_corregida::numeric
    FROM (
      SELECT DISTINCT ON (r.producto_id) r.producto_id,r.cantidad_corregida
      FROM public.turno_jornada_rectificaciones_inventario_post_cierre r
      WHERE r.turno_sesion_id=v_s.id AND r.tipo='INVENTARIO_INICIAL'
      ORDER BY r.producto_id,r.version DESC,r.creado_en DESC,r.id DESC
    ) latest
    WHERE NOT EXISTS (
      SELECT 1 FROM public.turno_jornada_inventario_lineas original_line
      WHERE original_line.corte_id=v_initial.id AND original_line.producto_id=latest.producto_id
    )
  ),
  final_lines AS (

    SELECT l.producto_id AS product_id,
      coalesce(c.cantidad_corregida,l.cantidad_contada)::numeric AS qty,
      l.cantidad_contada::numeric AS original_qty,
      c.cantidad_corregida AS corrected_qty
    FROM public.turno_jornada_inventario_lineas l
    LEFT JOIN public.turno_jornada_inventario_correcciones c
      ON c.turno_sesion_id=v_s.id AND c.tipo='FINAL'
      AND c.producto_id=l.producto_id AND c.vigente
    WHERE l.corte_id=v_final.id
  ),
  movement_events AS (
    SELECT CASE WHEN v_is_retail THEN coalesce(p.producto_padre_id,p.id) ELSE p.id END product_id,
           'TRANSFERENCIA_ENTRADA'::text kind,coalesce(postcut.cantidad_corregida,tl.cantidad)::numeric qty
    FROM public.transferencias t
    JOIN public.transferencias_lineas tl ON tl.transferencia_id=t.id
    JOIN public.productos p ON p.id=tl.producto_id
    LEFT JOIN LATERAL (
      SELECT r.cantidad_corregida
      FROM public.turno_jornada_rectificaciones_inventario_post_cierre r
      WHERE r.turno_sesion_id=v_s.id AND r.tipo='TRANSFERENCIA_ENTRADA'
        AND r.transferencia_linea_id=tl.id
      ORDER BY r.version DESC,r.creado_en DESC,r.id DESC LIMIT 1
    ) postcut ON true
    WHERE t.almacen_destino_id=v_s.almacen_id AND lower(t.estado)='completada'
      AND (
        t.fecha>v_start_at
        OR EXISTS (
          SELECT 1
          FROM public.turno_jornada_entradas_vinculadas linked_start
          JOIN public.turno_jornada_entradas_lineas_vinculadas linked_start_line
            ON linked_start_line.entrada_vinculada_id=linked_start.id
          WHERE linked_start.turno_sesion_id=v_s.id
            AND linked_start.transferencia_id=t.id
            AND linked_start_line.transferencia_linea_id=tl.id
        )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.turno_jornada_entradas_lineas_vinculadas allocated_line
        JOIN public.turno_jornada_entradas_vinculadas allocated_link
          ON allocated_link.id=allocated_line.entrada_vinculada_id
        WHERE allocated_line.transferencia_linea_id=tl.id
          AND allocated_link.turno_sesion_id<>v_s.id
      )
      AND (
        t.fecha<=v_end_at
        OR EXISTS (
          SELECT 1
          FROM public.turno_jornada_entradas_vinculadas linked_override
          JOIN public.turno_jornada_entradas_lineas_vinculadas linked_line
            ON linked_line.entrada_vinculada_id=linked_override.id
          WHERE linked_override.turno_sesion_id=v_s.id
            AND linked_override.transferencia_id=t.id
            AND linked_line.transferencia_linea_id=tl.id
        )
      )
      AND (NOT v_retroactive
        OR (t.fecha AT TIME ZONE coalesce(nullif(v_p.zona_horaria,''),'America/Havana'))::date BETWEEN v_p.fecha AND coalesce(v_p.fecha_fin,v_p.fecha)
        OR EXISTS(
          SELECT 1
          FROM public.turno_jornada_entradas_vinculadas linked
          JOIN public.turno_jornada_entradas_lineas_vinculadas linked_line
            ON linked_line.entrada_vinculada_id=linked.id
          WHERE linked.turno_sesion_id=v_s.id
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
      AND r.turno_sesion_id=v_s.id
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
        m.turno_sesion_id=v_s.id
        OR EXISTS(
          SELECT 1 FROM public.turno_jornada_movimiento_revision mr
          WHERE mr.turno_sesion_id=v_s.id
            AND mr.tipo_movimiento='MERMA'
            AND mr.movimiento_id=m.id
            AND mr.clasificacion='ANTES_CORTE'
        )
      )
      AND (
        (coalesce(m.fecha_revision,m.actualizado_en,m.creado_en)>v_start_at
          AND coalesce(m.fecha_revision,m.actualizado_en,m.creado_en)<=v_end_at
          AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
            WHERE mr.turno_sesion_id=v_s.id AND mr.tipo_movimiento='MERMA'
              AND mr.movimiento_id=m.id AND mr.clasificacion='DESPUES_CORTE'))
        OR (coalesce(m.fecha_revision,m.actualizado_en,m.creado_en)>v_start_at
          AND EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
            WHERE mr.turno_sesion_id=v_s.id AND mr.tipo_movimiento='MERMA'
              AND mr.movimiento_id=m.id AND mr.clasificacion='ANTES_CORTE'))
      )
    UNION ALL
    SELECT CASE WHEN v_is_retail THEN coalesce(p.producto_padre_id,p.id) ELSE p.id END,
           'BAJA',b.cantidad::numeric
    FROM public.bajas b
    JOIN public.productos p ON p.id=b.producto_id
    WHERE b.almacen_id=v_s.almacen_id AND b.estado='APROBADA'
      AND (
        b.turno_sesion_id=v_s.id
        OR EXISTS(
          SELECT 1 FROM public.turno_jornada_movimiento_revision mr
          WHERE mr.turno_sesion_id=v_s.id
            AND mr.tipo_movimiento='BAJA'
            AND mr.movimiento_id=b.id
            AND mr.clasificacion='ANTES_CORTE'
        )
      )
      AND (
        (coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)>v_start_at
          AND coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)<=v_end_at
          AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
            WHERE mr.turno_sesion_id=v_s.id AND mr.tipo_movimiento='BAJA'
              AND mr.movimiento_id=b.id AND mr.clasificacion='DESPUES_CORTE'))
        OR (coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)>v_start_at
          AND EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
            WHERE mr.turno_sesion_id=v_s.id AND mr.tipo_movimiento='BAJA'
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
      WHERE correction.turno_sesion_id=v_s.id
        AND correction.producto_id=p.id
        AND correction.vigente
      ORDER BY correction.creado_en DESC,correction.id DESC
      LIMIT 1
    ) historical_price ON true
    LEFT JOIN LATERAL (
      SELECT h.precio_venta_unitario
      FROM public.productos_valores_historial h
      WHERE h.producto_id=p.id
        AND h.effective_at <= coalesce(v_start_at,v_initial.confirmado_en,now())
      ORDER BY h.effective_at DESC,h.creado_en DESC,h.id DESC
      LIMIT 1
    ) persistent_values ON true
    LEFT JOIN public.productos ch ON ch.producto_padre_id=p.id AND ch.activo=true
    LEFT JOIN LATERAL (
      SELECT h.precio_venta_unitario
      FROM public.productos_valores_historial h
      WHERE h.producto_id=ch.id
        AND h.effective_at <= coalesce(v_start_at,v_initial.confirmado_en,now())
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
    WHERE c.turno_sesion_id=v_s.id AND c.estado='APLICADO'
  ) THEN
    -- The checkpoint following approval already accounts for this loss.
    -- Move its impact only when the owner selects an earlier checkpoint.
    WITH losses AS (
      SELECT b.id,b.cantidad,coalesce(p.producto_padre_id,p.id) product_id,
        coalesce(b.fecha_revision,b.actualizado_en,b.creado_en) approved_at
    FROM public.bajas b
    JOIN public.productos p ON p.id=b.producto_id
    WHERE b.almacen_id=v_s.almacen_id AND b.estado='APROBADA'
      AND (
        b.turno_sesion_id=v_s.id
        OR EXISTS(
          SELECT 1 FROM public.turno_jornada_movimiento_revision mr
          WHERE mr.turno_sesion_id=v_s.id
            AND mr.tipo_movimiento='BAJA'
            AND mr.movimiento_id=b.id
            AND mr.clasificacion='ANTES_CORTE'
        )
      )
      AND (
        (coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)>v_start_at
          AND coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)<=v_end_at
          AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
            WHERE mr.turno_sesion_id=v_s.id AND mr.tipo_movimiento='BAJA'
              AND mr.movimiento_id=b.id AND mr.clasificacion='DESPUES_CORTE'))
        OR (coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)>v_start_at
          AND EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
            WHERE mr.turno_sesion_id=v_s.id AND mr.tipo_movimiento='BAJA'
              AND mr.movimiento_id=b.id AND mr.clasificacion='ANTES_CORTE'))
      )
    ), options AS (
      SELECT l.*,c.id change_id,c.confirmado_en,c.precio_anterior,c.precio_nuevo,
        row_number() over(partition by l.id order by c.confirmado_en,c.id) pos,
        count(*) over(partition by l.id) total
      FROM losses l JOIN public.turno_jornada_cambios_precio c
        ON c.producto_id=l.product_id AND c.turno_sesion_id=v_s.id AND c.estado='APLICADO'
        AND c.confirmado_en<l.approved_at
    ), grouped AS (
      SELECT id,product_id,cantidad,approved_at,
        jsonb_agg(jsonb_build_object('key',change_id,'fecha',confirmado_en,'precio',precio_anterior)
          order by pos) || jsonb_build_array(jsonb_build_object('key','after','fecha',max(confirmado_en),
            'precio',max(precio_nuevo) filter(where pos=total))) choices
      FROM options GROUP BY id,product_id,cantidad,approved_at
    ), scoped AS (
      SELECT g.*,p.nombre,
        md5(jsonb_build_array(g.id,g.product_id,g.cantidad,extract(epoch from approved_at),
          (select jsonb_agg(jsonb_build_array(o->>'key',o->>'precio',extract(epoch from (o->>'fecha')::timestamptz)) order by ord)
           from jsonb_array_elements(g.choices) with ordinality e(o,ord)))::text) basis,
        (SELECT c.id FROM public.turno_jornada_cambios_precio c
          WHERE c.producto_id=g.product_id AND c.turno_sesion_id=v_s.id AND c.estado='APLICADO'
            AND c.confirmado_en>=g.approved_at ORDER BY c.confirmado_en,c.id LIMIT 1) original
      FROM grouped g join public.productos p on p.id=g.product_id
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',g.id,'producto_id',g.product_id,'nombre',g.nombre,
      'cantidad',g.cantidad,'opciones',g.choices,'base',g.basis,'original',g.original,
      'elegido',decision.period_key,'revision',coalesce(decision.revision,0),
      'precio',(select (o->>'precio')::numeric from jsonb_array_elements(g.choices) o where o->>'key'=decision.period_key))
      order by g.nombre,g.id),'[]'::jsonb) INTO v_loss_timing
    FROM scoped g LEFT JOIN LATERAL (
      SELECT d.period_key,d.revision FROM private.bc7_loss_timing d
      WHERE d.session_id=v_s.id AND d.loss_id=g.id AND d.basis=g.basis
      ORDER BY d.revision DESC LIMIT 1
    ) decision on true;

    WITH adjusted AS (
      SELECT c.*,
        c.unidades_vendidas_precio_anterior + coalesce((
          select sum((d->>'cantidad')::numeric *
            (case when d->>'original'=c.id::text then 1 else 0 end -
             case when d->>'elegido'=c.id::text then 1 else 0 end))
          from jsonb_array_elements(v_loss_timing) d
          where d->>'elegido' is not null and d->>'elegido'<>'after'
            and d->>'producto_id'=c.producto_id::text
        ),0) sold_before
      FROM public.turno_jornada_cambios_precio c
      WHERE c.turno_sesion_id=v_s.id AND c.estado='APLICADO'
    ), price_totals AS (
      SELECT c.producto_id,
        bool_or(c.sold_before<0) bad_period,sum(c.sold_before)::numeric AS old_price_units,
        round(sum(c.sold_before*c.precio_anterior),2) AS old_price_amount,
        (array_agg(c.precio_nuevo ORDER BY c.confirmado_en DESC,c.id DESC))[1] AS latest_price,
        jsonb_agg(jsonb_build_object(
          'precio_anterior',c.precio_anterior,
          'precio_nuevo',c.precio_nuevo,
          'stock_sistema',c.stock_sistema,
          'stock_contado',c.stock_contado,
          'unidades_vendidas_precio_anterior',c.sold_before,
          'confirmado_en',c.confirmado_en
        ) ORDER BY c.confirmado_en,c.id) AS price_changes
      FROM adjusted c
      WHERE c.turno_sesion_id=v_s.id AND c.estado='APLICADO'
      GROUP BY c.producto_id
    ),
    repriced AS (
      SELECT x.value AS line,pt.producto_id,
        coalesce((x.value->>'unidades_vendidas')::numeric,0) AS sold_qty,
        pt.old_price_units,pt.old_price_amount,pt.latest_price,pt.price_changes,
        CASE
          WHEN pt.producto_id IS NULL THEN nullif(x.value->>'importe_estimado','')::numeric
          WHEN pt.bad_period OR coalesce((x.value->>'unidades_vendidas')::numeric,0)<pt.old_price_units-0.0001 THEN NULL
          WHEN coalesce((x.value->>'unidades_vendidas')::numeric,0)<0 THEN NULL
          ELSE round(pt.old_price_amount
            + greatest(0,(x.value->>'unidades_vendidas')::numeric-pt.old_price_units)*pt.latest_price,2)
        END AS repriced_amount,
        pt.producto_id IS NOT NULL
          AND (pt.bad_period OR coalesce((x.value->>'unidades_vendidas')::numeric,0)<pt.old_price_units-0.0001) AS inconsistent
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


  -- Explicit historical price tranches are the canonical amounts in every reader.
  IF EXISTS(SELECT 1 FROM public.turno_jornada_precio_tramos t WHERE t.turno_sesion_id=v_s.id AND t.vigente) THEN
    WITH tranche AS (
      SELECT t.producto_id,sum(t.cantidad) qty,round(sum(t.cantidad*t.precio_unitario),2) amount,
        jsonb_agg(jsonb_build_object('cantidad',t.cantidad,'precio_unitario',t.precio_unitario) ORDER BY t.precio_unitario,t.id) details
      FROM public.turno_jornada_precio_tramos t WHERE t.turno_sesion_id=v_s.id AND t.vigente GROUP BY t.producto_id
    ), priced AS (
      SELECT x.value line, t.producto_id,t.details,t.qty,
        (x.value->>'unidades_vendidas')::numeric sold,
        CASE WHEN t.producto_id IS NULL THEN nullif(x.value->>'importe_estimado','')::numeric
          WHEN abs(t.qty-(x.value->>'unidades_vendidas')::numeric)<=0.0001 AND t.qty>0 THEN t.amount
          ELSE NULL END amount
      FROM jsonb_array_elements(v_lines) x(value) LEFT JOIN tranche t ON t.producto_id=(x.value->>'producto_id')::uuid
    )
    SELECT coalesce(jsonb_agg(line || CASE WHEN producto_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
        'precio_unitario',CASE WHEN amount IS NOT NULL THEN round(amount/nullif(qty,0),4) ELSE NULL END,
        'estado_precio','PRECIOS_POR_TRAMOS','precio_tramos',details,'precio_tramos_inconsistentes',amount IS NULL,
        'importe_estimado',amount) END ORDER BY line->>'nombre'),'[]'::jsonb),
      count(*),count(*) FILTER(WHERE sold>=0 AND (amount IS NOT NULL OR (sold=0 AND producto_id IS NULL))),
      count(*) FILTER(WHERE sold<0),count(*) FILTER(WHERE (sold>0 OR producto_id IS NOT NULL) AND amount IS NULL),
      coalesce(sum(sold),0),CASE WHEN count(*) FILTER(WHERE sold<0 OR ((sold>0 OR producto_id IS NOT NULL) AND amount IS NULL))>0 THEN NULL ELSE round(coalesce(sum(amount),0),2) END
    INTO v_lines,v_total_lines,v_priced_lines,v_negative_lines,v_missing_price_sold,v_total_units,v_sales_total FROM priced;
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
  FROM public.gastos g WHERE g.turno_sesion_id=v_s.id AND g.estado IN ('APROBADO','PENDIENTE');
  SELECT coalesce(sum(r.total) FILTER(WHERE r.estado='APROBADA'),0),
         count(*) FILTER(WHERE r.estado='PENDIENTE')
    INTO v_reinvestments,v_pending_reinvestments
  FROM public.reinversiones r
  WHERE r.almacen_id=v_s.almacen_id
    AND r.turno_sesion_id=v_s.id
    AND r.estado IN ('APROBADA','PENDIENTE');
  SELECT count(*) INTO v_pending_adjustments
  FROM (
    SELECT 1 FROM public.mermas m WHERE m.turno_sesion_id=v_s.id AND m.estado='PENDIENTE'
    UNION ALL
    SELECT 1 FROM public.bajas b WHERE b.turno_sesion_id=v_s.id AND b.estado='PENDIENTE'
  ) pending;
  v_daily_expected:=greatest(0,(coalesce(v_p.fecha_fin,v_p.fecha)-v_p.fecha+1)::integer);
  SELECT coalesce(sum(e.monto_aprobado) FILTER(WHERE e.estado='APROBADA'),0),
         count(*) FILTER(WHERE e.estado='PENDIENTE'),
         count(*) FILTER(WHERE e.estado='APROBADA')
    INTO v_daily_cash,v_daily_pending,v_daily_approved
  FROM public.turno_jornada_entregas_diarias e
  WHERE e.turno_sesion_id=v_s.id
    AND e.fecha BETWEEN v_p.fecha AND coalesce(v_p.fecha_fin,v_p.fecha);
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

  IF public.bc_actor_is_admin() OR EXISTS(SELECT 1 FROM public.bc_payroll_economic_policy ep WHERE ep.almacen_id=v_s.almacen_id AND v_p.fecha>=ep.inicio) THEN
    WITH included AS (
      SELECT CASE WHEN v_is_retail THEN coalesce(p.producto_padre_id,p.id) ELSE p.id END product_id,
        b.id,b.cantidad,coalesce(timing.precio,cert.precio,b.bc_precio_venta_registro) precio,
        CASE WHEN timing.precio IS NOT NULL THEN 'MOMENTO_BAJA' WHEN cert.id IS NOT NULL THEN 'CERTIFICADO_ADMIN' ELSE coalesce(b.bc_precio_venta_fuente,'SIN_EVIDENCIA') END fuente,
        cert.id cert_id,cert.motivo, b.bc_precio_venta_registrado_en registrado_en
      FROM public.bajas b JOIN public.productos p ON p.id=b.producto_id
      LEFT JOIN LATERAL (SELECT z.id,z.precio,z.motivo FROM private.bc25_baja_precio_certificaciones z
        WHERE z.baja_id=b.id AND z.turno_sesion_id=v_s.id ORDER BY z.creado_en DESC,z.id DESC LIMIT 1) cert ON true
      LEFT JOIN LATERAL (SELECT (d->>'precio')::numeric precio FROM jsonb_array_elements(v_loss_timing) d
        WHERE d->>'id'=b.id::text) timing ON true
      WHERE b.almacen_id=v_s.almacen_id AND b.estado='APROBADA'
        AND (b.turno_sesion_id=v_s.id OR EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
          WHERE mr.turno_sesion_id=v_s.id AND mr.tipo_movimiento='BAJA' AND mr.movimiento_id=b.id AND mr.clasificacion='ANTES_CORTE'))
        AND ((coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)>v_start_at
          AND coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)<=v_end_at
          AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr WHERE mr.turno_sesion_id=v_s.id AND mr.tipo_movimiento='BAJA' AND mr.movimiento_id=b.id AND mr.clasificacion='DESPUES_CORTE'))
          OR (coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)>v_start_at AND EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
            WHERE mr.turno_sesion_id=v_s.id AND mr.tipo_movimiento='BAJA' AND mr.movimiento_id=b.id AND mr.clasificacion='ANTES_CORTE')))
    ), evidence AS (
      SELECT product_id,sum(cantidad) cantidad,
       CASE WHEN bool_and(precio IS NOT NULL AND precio>0) THEN sum(round(cantidad*precio,2)) END importe,
       jsonb_agg(jsonb_build_object('id',id,'cantidad',cantidad,'precio',precio,'fuente',fuente,'certificacion_id',cert_id,'motivo',motivo,'registrado_en',registrado_en) ORDER BY id) detalle
      FROM included GROUP BY product_id
    )
    SELECT coalesce(jsonb_agg(x.value||jsonb_build_object(
      'bajas_evidencia_requerida',true,'bajas_cantidad_evidencia',coalesce(e.cantidad,0),
      'bajas_venta_certificada',CASE WHEN e.product_id IS NULL AND (x.value->>'bajas_aprobadas')::numeric=0 THEN 0
       WHEN e.cantidad=(x.value->>'bajas_aprobadas')::numeric THEN e.importe END,
      'bajas_evidencia',coalesce(e.detalle,'[]'::jsonb)) ORDER BY x.value->>'nombre'),'[]'::jsonb) INTO v_lines
    FROM jsonb_array_elements(v_lines) x(value) LEFT JOIN evidence e ON e.product_id=(x.value->>'producto_id')::uuid;
  END IF;
  v_complete:=v_initial.id IS NOT NULL AND v_final.id IS NOT NULL
    AND v_total_lines>0 AND v_priced_lines=v_total_lines AND v_missing_price_sold=0 AND v_negative_lines=0
    AND v_rate IS NOT NULL AND v_daily_pending=0 AND v_daily_missing=0
    AND v_pending_expenses=0 AND v_pending_reinvestments=0 AND v_pending_adjustments=0
    AND v_pending_post=0
    AND v_cash_received IS NOT NULL;

  RETURN jsonb_build_object(
    'aplica',true,'calculable',v_complete,'bajas_por_precio',v_loss_timing,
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
;
CREATE OR REPLACE FUNCTION public.bc7_obtener_revision_jornada(p_turno_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_turn public.turnos;
  v_s public.turno_sesiones;
  v_p public.turno_jornada_programacion;
  v_final public.turno_jornada_inventario_cortes;
  v_liq jsonb;
  v_lines jsonb;
  v_post jsonb;
  v_sessions jsonb:='[]'::jsonb;
  v_cost_covered integer;
  v_cost_total integer;
  v_sold_price_missing integer;
  v_pending_post integer;
  v_cash_declared numeric;
  v_cash_counted numeric;
  v_cash_state text;
  v_cash_declared_at timestamptz;
  v_cash_counted_at timestamptz;
  v_revision public.turno_revisiones;
  v_adjusted_lines jsonb;
  v_adjusted_sales numeric;
  v_adjusted_salary numeric;
  v_adjusted_expected numeric;
  v_adjusted_difference numeric;
  v_adjusted_missing_prices integer:=0;
  v_adjusted_negative integer:=0;
BEGIN
  IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() THEN
    RAISE EXCEPTION 'Solo el Dueño/Admin puede consultar la revisión integral.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_turn FROM public.turnos WHERE id=p_turno_id AND dias_turno IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'No existe un Turno de jornadas para revisar.' USING ERRCODE='23503'; END IF;
  SELECT * INTO v_revision FROM public.turno_revisiones WHERE turno_id=v_turn.id;
  FOR v_s IN SELECT * FROM public.turno_sesiones
    WHERE turno_id=v_turn.id AND bloque='JORNADA' ORDER BY numero_dia
  LOOP
    SELECT * INTO v_p FROM public.turno_jornada_programacion WHERE id=v_s.jornada_programacion_id;
    SELECT * INTO v_final FROM public.turno_jornada_inventario_cortes
      WHERE turno_sesion_id=v_s.id AND tipo='FINAL' AND estado='CONFIRMADO';
    v_liq:=public.bc7_liquidacion_inventario_jornada(v_s.id);

    -- Apply explicit values for this completed Jornada only; catalogue pricing remains untouched.
    SELECT coalesce(jsonb_agg(
      x.value || jsonb_build_object(
        'precio_catalogo_unitario',x.value->'precio_unitario',
        'precio_unitario',coalesce(jt.precio_ponderado,jv.precio_venta_unitario,nullif(x.value->>'precio_unitario','')::numeric),
        'precio_corregido_jornada',coalesce(jt.precio_ponderado,jv.precio_venta_unitario),
        'precio_tramos',jt.tramos,
        'estado_precio',CASE WHEN jt.tramos IS NOT NULL THEN 'PRECIOS_POR_TRAMOS' WHEN jv.precio_venta_unitario IS NOT NULL THEN 'PRECIO_CORREGIDO_JORNADA' ELSE x.value->>'estado_precio' END,
        'importe_estimado',CASE
          WHEN coalesce((x.value->>'precio_cambios_aplicado')::boolean,false) THEN nullif(x.value->>'importe_estimado','')::numeric
          WHEN jt.tramos IS NOT NULL THEN nullif(x.value->>'importe_estimado','')::numeric
          WHEN x.value->>'unidades_vendidas' IS NOT NULL
            AND coalesce(jv.precio_venta_unitario,nullif(x.value->>'precio_unitario','')::numeric) IS NOT NULL
            AND (x.value->>'unidades_vendidas')::numeric>=0
          THEN round((x.value->>'unidades_vendidas')::numeric*coalesce(jv.precio_venta_unitario,nullif(x.value->>'precio_unitario','')::numeric),2)
          ELSE NULL END
      ) ORDER BY x.value->>'nombre'
    ),'[]'::jsonb)
    INTO v_adjusted_lines
    FROM jsonb_array_elements(coalesce(v_liq->'lineas','[]'::jsonb)) x(value)
    LEFT JOIN public.turno_jornada_valores_correcciones jv
      ON jv.turno_sesion_id=v_s.id
     AND jv.producto_id=(x.value->>'producto_id')::uuid
     AND jv.vigente
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('cantidad',t.cantidad,'precio_unitario',t.precio_unitario)
                       ORDER BY t.precio_unitario) tramos,
             round(sum(t.cantidad*t.precio_unitario),2) importe,
             round(sum(t.cantidad*t.precio_unitario)/nullif(sum(t.cantidad),0),4) precio_ponderado
      FROM public.turno_jornada_precio_tramos t
      WHERE t.turno_sesion_id=v_s.id AND t.producto_id=(x.value->>'producto_id')::uuid AND t.vigente
    ) jt ON true;

    SELECT
      count(*) FILTER(WHERE coalesce((x.value->>'unidades_vendidas')::numeric,0)>0
        AND x.value->>'importe_estimado' IS NULL),
      count(*) FILTER(WHERE coalesce((x.value->>'unidades_vendidas')::numeric,0)<0)
    INTO v_adjusted_missing_prices,v_adjusted_negative
    FROM jsonb_array_elements(coalesce(v_adjusted_lines,'[]'::jsonb)) x(value);

    IF coalesce((v_liq->>'movimientos_posteriores_pendientes')::integer,0)=0
       AND coalesce((v_liq->>'faltan_cortes')::boolean,true)=false
       AND v_adjusted_negative=0 AND coalesce((v_liq->>'familias_sin_precio')::integer,0)=0
       AND v_adjusted_missing_prices=0 THEN
      SELECT round(coalesce(sum((x.value->>'importe_estimado')::numeric),0),2)
      INTO v_adjusted_sales
      FROM jsonb_array_elements(coalesce(v_adjusted_lines,'[]'::jsonb)) x(value);
    ELSE
      v_adjusted_sales:=NULL;
    END IF;
    v_adjusted_salary:=CASE WHEN v_adjusted_sales IS NOT NULL AND v_liq->>'salario_porcentaje' IS NOT NULL
      THEN round(v_adjusted_sales*(v_liq->>'salario_porcentaje')::numeric/100,2) ELSE NULL END;
    v_adjusted_expected:=CASE WHEN v_adjusted_sales IS NOT NULL
      THEN round(v_adjusted_sales-coalesce((v_liq->>'gastos_aprobados')::numeric,0)
        -coalesce((v_liq->>'reinversiones_aprobadas')::numeric,0),2) ELSE NULL END;
    v_adjusted_difference:=CASE WHEN v_adjusted_expected IS NOT NULL AND v_liq->>'dinero_recogido_total' IS NOT NULL
      THEN round(v_adjusted_expected-(v_liq->>'dinero_recogido_total')::numeric,2) ELSE NULL END;
    v_liq:=coalesce(v_liq,'{}'::jsonb)||jsonb_build_object(
      'lineas',v_adjusted_lines,
      'ventas_estimadas',v_adjusted_sales,
      'salario_calculado',v_adjusted_salary,
      'efectivo_esperado_despues_de_gastos_reinversiones',v_adjusted_expected,
      'efectivo_esperado_despues_de_gastos_reinversiones_salario',v_adjusted_expected,
      'formula_efectivo','Ventas - gastos aprobados - reinversiones aprobadas. El salario se acumula y paga por separado; no se descuenta de esta caja.',
      'diferencia',v_adjusted_difference,
      'familias_sin_precio',v_adjusted_missing_prices,
      'productos_vendidos_con_precio_faltante',v_adjusted_missing_prices,
      'calculable',
        coalesce((v_liq->>'faltan_cortes')::boolean,true)=false
        AND v_adjusted_missing_prices=0
        AND v_adjusted_negative=0 AND coalesce((v_liq->>'familias_sin_precio')::integer,0)=0
        AND v_adjusted_sales IS NOT NULL
        AND v_adjusted_salary IS NOT NULL
        AND coalesce((v_liq->>'movimientos_posteriores_pendientes')::integer,0)=0
        AND coalesce((v_liq->'pendientes'->>'gastos')::integer,0)=0
        AND coalesce((v_liq->'pendientes'->>'reinversiones')::integer,0)=0
        AND coalesce((v_liq->'pendientes'->>'ajustes')::integer,0)=0
        AND coalesce((v_liq->'pendientes'->>'entregas_diarias')::integer,0)=0
        AND coalesce((v_liq->'pendientes'->>'entregas_diarias_faltantes')::integer,0)=0
        AND v_liq->>'dinero_recogido_total' IS NOT NULL
    );

    SELECT coalesce(jsonb_agg(
      x.value || jsonb_build_object(
        'costo_lote_unitario',c.costo_unitario,
        'costo_corregido_jornada',jv.costo_unitario,
        'costo_referencia_producto',persistent_values.costo_unitario,
        'costo_unitario_estimado',coalesce(jv.costo_unitario,persistent_values.costo_unitario,c.costo_unitario),
        'estado_costo',CASE WHEN jv.costo_unitario IS NOT NULL THEN 'COSTO_CORREGIDO_JORNADA' WHEN persistent_values.costo_unitario IS NOT NULL THEN 'COSTO_PERSISTENTE_PRODUCTO' WHEN c.costo_unitario IS NULL THEN 'SIN_COSTO_COMPROBADO' ELSE 'COSTO_PROMEDIO_PONDERADO_LOTES' END,
        'costo_vendido_estimado',CASE WHEN coalesce(jv.costo_unitario,persistent_values.costo_unitario,c.costo_unitario) IS NOT NULL AND (x.value->>'unidades_vendidas')::numeric>=0
          THEN round((x.value->>'unidades_vendidas')::numeric*coalesce(jv.costo_unitario,persistent_values.costo_unitario,c.costo_unitario),2) ELSE NULL END,
        'ganancia_bruta_estimada',CASE WHEN coalesce(jv.costo_unitario,persistent_values.costo_unitario,c.costo_unitario) IS NOT NULL AND x.value->>'importe_estimado' IS NOT NULL
          THEN round((x.value->>'importe_estimado')::numeric-
            ((x.value->>'unidades_vendidas')::numeric*coalesce(jv.costo_unitario,persistent_values.costo_unitario,c.costo_unitario)),2) ELSE NULL END,
        'margen_bruto_estimado',CASE WHEN coalesce(jv.costo_unitario,persistent_values.costo_unitario,c.costo_unitario) IS NOT NULL
          AND nullif((x.value->>'importe_estimado')::numeric,0) IS NOT NULL
          THEN round(100*(((x.value->>'importe_estimado')::numeric-
            ((x.value->>'unidades_vendidas')::numeric*coalesce(jv.costo_unitario,persistent_values.costo_unitario,c.costo_unitario)))/
            (x.value->>'importe_estimado')::numeric),2) ELSE NULL END
      ) ORDER BY x.value->>'nombre'
    ),'[]'::jsonb)
    INTO v_lines
    FROM jsonb_array_elements(coalesce(v_liq->'lineas','[]'::jsonb)) x(value)
    LEFT JOIN LATERAL (
      SELECT round(sum(l.cantidad_inicial*l.costo_unitario)/nullif(sum(l.cantidad_inicial),0),2) costo_unitario
      FROM public.lotes_compra l
      JOIN public.productos p ON p.id=l.producto_id
      WHERE l.almacen_id=v_s.almacen_id
        AND coalesce(p.producto_padre_id,p.id)=(x.value->>'producto_id')::uuid
        AND l.fecha_compra<=coalesce(v_final.confirmado_en,now())
        AND coalesce(l.costo_unitario,0)>0
    ) c ON true
    LEFT JOIN LATERAL (
      SELECT h.costo_unitario
      FROM public.productos_valores_historial h
      WHERE h.producto_id=(x.value->>'producto_id')::uuid
        AND h.costo_unitario IS NOT NULL
        AND h.effective_at <= coalesce(v_final.confirmado_en,now())
      ORDER BY h.effective_at DESC,h.creado_en DESC,h.id DESC
      LIMIT 1
    ) persistent_values ON true
    LEFT JOIN public.turno_jornada_valores_correcciones jv
      ON jv.turno_sesion_id=v_s.id
     AND jv.producto_id=(x.value->>'producto_id')::uuid
     AND jv.vigente;
    SELECT
      count(*) FILTER(WHERE coalesce((x.value->>'unidades_vendidas')::numeric,0)>0
        AND x.value->>'estado_costo'<>'SIN_COSTO_COMPROBADO'),
      count(*) FILTER(WHERE coalesce((x.value->>'unidades_vendidas')::numeric,0)>0),
      count(*) FILTER(WHERE coalesce((x.value->>'unidades_vendidas')::numeric,0)>0
        AND x.value->>'importe_estimado' IS NULL)
      INTO v_cost_covered,v_cost_total,v_sold_price_missing
    FROM jsonb_array_elements(coalesce(v_lines,'[]'::jsonb)) x(value);
    SELECT coalesce(jsonb_agg(jsonb_build_object(
        'tipo',m.tipo,'id',m.id,'producto',m.producto,'cantidad',m.cantidad,
        'precio_unitario',m.precio_unitario,
        'valor_estimado',CASE WHEN m.precio_unitario IS NOT NULL THEN round(m.cantidad*m.precio_unitario,2) ELSE NULL END,
        'estado',m.estado,'creado_en',m.creado_en,'fecha_revision',m.fecha_revision,'motivo',m.motivo,
        'clasificacion',r.clasificacion,'comentario_revision',r.comentario
      ) ORDER BY m.creado_en,m.producto),'[]'::jsonb),
      count(*) FILTER(WHERE r.clasificacion IS NULL)
      INTO v_post,v_pending_post
    FROM (
      SELECT 'BAJA'::text tipo,b.id,p.nombre producto,b.cantidad,coalesce(p.precio_normal,pp.precio_normal) precio_unitario,b.estado,b.creado_en,coalesce(b.fecha_revision,b.actualizado_en) AS fecha_revision,b.motivo
      FROM public.bajas b JOIN public.productos p ON p.id=b.producto_id LEFT JOIN public.productos pp ON pp.id=p.producto_padre_id
      WHERE b.turno_sesion_id=v_s.id AND b.estado='APROBADA'
        AND v_final.id IS NOT NULL AND coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)>coalesce(v_s.corte_operativo_at,v_final.confirmado_en)
      UNION ALL
      SELECT 'MERMA'::text,m.id,p.nombre,m.cantidad,
        coalesce(p.precio_normal,pp.precio_normal) precio_unitario,
        m.estado,m.creado_en,coalesce(m.fecha_revision,m.actualizado_en) AS fecha_revision,m.motivo
      FROM public.mermas m
      JOIN public.productos p ON p.id=m.producto_id
      LEFT JOIN public.productos pp ON pp.id=p.producto_padre_id
      WHERE m.turno_sesion_id=v_s.id AND m.estado='APROBADA'
        AND v_final.id IS NOT NULL AND coalesce(m.fecha_revision,m.actualizado_en,m.creado_en)>coalesce(v_s.corte_operativo_at,v_final.confirmado_en)
    ) m
    LEFT JOIN public.turno_jornada_movimiento_revision r
      ON r.turno_sesion_id=v_s.id AND r.tipo_movimiento=m.tipo AND r.movimiento_id=m.id;
    SELECT d.monto,d.monto_contado,d.estado_aprobacion,d.declarado_at,d.contado_at
      INTO v_cash_declared,v_cash_counted,v_cash_state,v_cash_declared_at,v_cash_counted_at
    FROM public.turno_declaraciones d
    WHERE d.turno_sesion_id=v_s.id
    ORDER BY d.declarado_at DESC NULLS LAST LIMIT 1;
    v_liq:=coalesce(v_liq,'{}'::jsonb) || jsonb_build_object(
      'lineas',coalesce(v_lines,'[]'::jsonb),
      'costos_con_cobertura',coalesce(v_cost_covered,0),
      'costos_sin_cobertura',greatest(0,coalesce(v_cost_total,0)-coalesce(v_cost_covered,0)),
      'familias_total_costo',coalesce(v_cost_total,0),
      'ganancia_bruta_parcial',(
        SELECT sum((x.value->>'ganancia_bruta_estimada')::numeric)
        FROM jsonb_array_elements(coalesce(v_lines,'[]'::jsonb)) x(value)
        WHERE x.value->>'ganancia_bruta_estimada' IS NOT NULL
      ),
      'movimientos_posteriores_corte',coalesce(v_post,'[]'::jsonb),
      'movimientos_posteriores_pendientes',coalesce(v_pending_post,0),
      'productos_vendidos_con_precio_faltante',coalesce(v_sold_price_missing,0),
      'ganancia_bruta_es_total',coalesce(v_cost_covered,0)=coalesce(v_cost_total,0)
        AND coalesce(v_sold_price_missing,0)=0
        AND coalesce((v_liq->>'familias_con_vendidas_negativas')::integer,0)=0
    );
    IF coalesce(v_pending_post,0)>0 THEN
      v_liq:=v_liq||jsonb_build_object(
        'costos_con_cobertura',0,
        'costos_sin_cobertura',0,
        'familias_total_costo',0,
        'ganancia_bruta_parcial',NULL,
        'ganancia_bruta_es_total',false
      );
    END IF;

    IF public.bc_actor_is_admin() OR EXISTS(SELECT 1 FROM public.bc_payroll_economic_policy ep WHERE ep.almacen_id=v_s.almacen_id AND v_p.fecha>=ep.inicio) THEN
      v_liq:=v_liq||(SELECT public.bc7_management_profit(v_liq,
        coalesce(sum(g.monto) FILTER(WHERE g.categoria_nomina IN ('OTROS','UTILES_DE_LA_CAFETERIA')),0),
        coalesce(sum(g.monto) FILTER(WHERE g.categoria_nomina='SALARIOS'),0),
        coalesce(sum(g.monto) FILTER(WHERE g.categoria_nomina IS NULL OR g.categoria_nomina NOT IN ('OTROS','UTILES_DE_LA_CAFETERIA','SALARIOS')),0))
        FROM public.gastos g WHERE g.turno_sesion_id=v_s.id AND g.estado='APROBADO');
      IF v_liq->>'ganancia_limpia_estado'='BAJAS_PRECIO_NO_CERTIFICADO' THEN
        v_liq:=v_liq||(SELECT jsonb_build_object('ganancia_limpia_estimada',z->'ganancia_limpia','bajas_venta_estimada',z->'bajas_venta')
          FROM (SELECT public.bc7_management_profit(jsonb_set(v_liq,'{lineas}',(
            SELECT jsonb_agg(CASE WHEN l->>'bajas_venta_certificada' IS NULL AND (l->>'bajas_aprobadas')::numeric>0
             AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(l->'bajas_evidencia') e WHERE e->>'precio' IS NOT NULL)
             THEN l-'bajas_evidencia_requerida' ELSE l END) FROM jsonb_array_elements(v_liq->'lineas') l)),
          (v_liq->>'gastos_operativos_aprobados')::numeric,(v_liq->>'retiros_salarios_aprobados')::numeric,
          (v_liq->>'gastos_sin_clasificar')::numeric) z) est);
      END IF;
    END IF;
    v_sessions:=v_sessions||jsonb_build_array(jsonb_build_object(
      'id',v_s.id,'numero_dia',v_s.numero_dia,'fecha',v_p.fecha,'fecha_fin',coalesce(v_p.fecha_fin,v_p.fecha),
      'estado',v_s.estado,'corte_operativo_at',v_s.corte_operativo_at,'responsable_id',v_p.responsable_id,
      'es_minorista',coalesce((SELECT a.tipo='minorista' FROM public.almacenes a WHERE a.id=v_s.almacen_id),false),
      'hora_inicio',v_p.hora_inicio_prevista,'hora_fin',v_p.hora_fin_prevista,
      'salario_porcentaje',v_p.salario_porcentaje,
      'entregas_diarias',(SELECT coalesce(jsonb_agg(jsonb_build_object('fecha',e.fecha,'monto',e.monto_aprobado,'estado',e.estado) ORDER BY e.fecha),'[]'::jsonb) FROM public.turno_jornada_entregas_diarias e WHERE e.turno_sesion_id=v_s.id),
      'efectivo',CASE WHEN v_cash_state IS NULL THEN NULL ELSE jsonb_build_object(
        'declarado',v_cash_declared,'contado',v_cash_counted,'estado',v_cash_state,
        'declarado_at',v_cash_declared_at,'contado_at',v_cash_counted_at) END,
      'liquidacion',v_liq
    ));
  END LOOP;
  RETURN jsonb_build_object(
    'turno',jsonb_build_object('id',v_turn.id,'almacen_id',v_turn.almacen_id,
      'almacen_nombre',(SELECT a.nombre FROM public.almacenes a WHERE a.id=v_turn.almacen_id),
      'fecha',v_turn.fecha,'dias_turno',v_turn.dias_turno,
      'estado',v_turn.estado,'estado_maestro',v_turn.estado_maestro,
      'creado_en',v_turn.creado_en,'observacion',v_turn.observacion),
    'revision',CASE WHEN v_revision.id IS NULL THEN NULL ELSE jsonb_build_object(
      'estado',v_revision.estado,'comentario',v_revision.comentario,
      'revisado_at',v_revision.revisado_at) END,
    'sesiones',v_sessions
  );
END;
$function$
;
CREATE OR REPLACE FUNCTION public.bc7_payroll_economic_plan(p_difference numeric, p_successor_difference numeric, p_available numeric, p_salary_net numeric, p_prior_shortage_discount numeric, p_review_no_surplus boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'pg_catalog', 'pg_temp'
AS $function$
DECLARE v_need numeric;v_used numeric;v_discount numeric;v_reason text;
BEGIN
 IF p_difference IS NULL OR p_successor_difference IS NULL OR p_available IS NULL
   OR p_salary_net IS NULL OR p_prior_shortage_discount IS NULL
   OR p_available<0 OR p_salary_net<0 OR p_prior_shortage_discount<0
   OR p_prior_shortage_discount>greatest(p_difference,0) THEN
   RETURN jsonb_build_object('estado','REVISION','razon','EVIDENCIA_INCOMPLETA');
 END IF;
 v_need:=greatest(p_difference-p_prior_shortage_discount,0);
 v_used:=least(v_need,p_available);v_discount:=round(v_need-v_used,2);
 v_reason:=CASE
   WHEN v_discount>p_salary_net THEN 'FALTANTE_SUPERA_SALARIO'
   WHEN p_salary_net-v_discount=0 THEN 'SALARIO_CERO_REQUIERE_LIQUIDACION'
   ELSE 'COMPENSACION_CALCULADA' END;
 RETURN jsonb_build_object('estado',CASE WHEN v_reason='COMPENSACION_CALCULADA' THEN 'RESUELTO' ELSE 'REVISION' END,
   'razon',v_reason,'faltante',v_need,'compensacion',v_used,'descuento',v_discount,
   'neto',CASE WHEN v_reason='COMPENSACION_CALCULADA' THEN round(p_salary_net-v_discount,2) ELSE NULL END);
END $function$
;
CREATE OR REPLACE FUNCTION public.bc7_payroll_live_preview(p_mes date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_start date; v_end date; v_result jsonb;
BEGIN
 PERFORM public.bc7_payroll_assert_admin();
 IF p_mes IS NULL THEN RAISE EXCEPTION 'Selecciona un mes.' USING ERRCODE='22023'; END IF;
 v_start:=date_trunc('month',p_mes)::date; v_end:=(v_start+interval '1 month')::date;
 WITH scoped AS (
 SELECT s.id,s.turno_id,s.almacen_id,a.nombre almacen,p.fecha,p.fecha_fin,p.salario_porcentaje
 FROM public.turno_sesiones s JOIN public.turnos t ON t.id=s.turno_id
 JOIN public.turno_jornada_programacion p ON p.id=s.jornada_programacion_id
 JOIN public.almacenes a ON a.id=s.almacen_id
 WHERE s.bloque='JORNADA' AND s.estado IN ('EN_CURSO','CERRADA_OPERATIVAMENTE','COMPLETADA')
 AND coalesce(t.estado_maestro,t.estado) NOT IN ('CERRADO','CANCELADO')
 AND coalesce(p.fecha_fin,p.fecha)>=v_start AND coalesce(p.fecha_fin,p.fecha)<v_end
 ), progress AS (
 SELECT s.*,coalesce(c.efectivo,0) efectivo_aprobado,coalesce(c.dias,0) dias_aprobados,
 coalesce(c.pendientes,0) entregas_pendientes,
 greatest(0,coalesce(s.fecha_fin,s.fecha)-s.fecha+1-coalesce(c.dias,0)) dias_sin_entrega,
 coalesce(z.ventas,0) ventas_atribuidas,coalesce(z.unidades,0) unidades_atribuidas,
 coalesce(z.tramos,0) tramos,coalesce(z.con_costo,0) tramos_con_costo,z.bruta_parcial,
 CASE WHEN s.salario_porcentaje IS NOT NULL THEN round(coalesce(z.ventas,0)*s.salario_porcentaje/100,2) END salario_sobre_atribuidas,
 EXISTS(SELECT 1 FROM public.turno_jornada_inventario_cortes i WHERE i.turno_sesion_id=s.id AND i.tipo='FINAL' AND i.estado='CONFIRMADO') final_confirmado,
 EXISTS(SELECT 1 FROM public.bc_payroll_economic_policy ep WHERE ep.almacen_id=s.almacen_id AND s.fecha>=ep.inicio) politica_activa
 FROM scoped s
 LEFT JOIN LATERAL (SELECT sum(e.monto_aprobado) FILTER(WHERE e.estado='APROBADA') efectivo,
 count(DISTINCT e.fecha) FILTER(WHERE e.estado='APROBADA')::int dias,
 count(*) FILTER(WHERE e.estado<>'APROBADA')::int pendientes
 FROM public.turno_jornada_entregas_diarias e WHERE e.turno_sesion_id=s.id)c ON true
 LEFT JOIN LATERAL (SELECT sum(z.unidades_vendidas_precio_anterior*z.precio_anterior) ventas,
 sum(z.unidades_vendidas_precio_anterior) unidades,count(*)::int tramos,
 count(*) FILTER(WHERE z.costo_anterior IS NOT NULL AND z.costo_anterior>0)::int con_costo,
 sum(z.unidades_vendidas_precio_anterior*(z.precio_anterior-z.costo_anterior)) FILTER(WHERE z.costo_anterior>0) bruta_parcial
 FROM public.turno_jornada_cambios_precio z WHERE z.turno_sesion_id=s.id AND z.estado='APLICADO' AND z.unidades_vendidas_precio_anterior>0)z ON true
 )
 SELECT coalesce(jsonb_agg(to_jsonb(p)||jsonb_build_object(
 'diferencia_provisional',case when v.liq->>'calculable'='true' then v.liq->'diferencia' end,
 'familias_total_costo',v.liq->'familias_total_costo','costos_con_cobertura',v.liq->'costos_con_cobertura',
 'ventas_totales_provisionales',v.liq->'ventas_estimadas','salario_total_provisional',v.liq->'salario_calculado',
 'ganancia_limpia_provisional',coalesce(v.liq->>'ganancia_limpia',v.liq->>'ganancia_limpia_estimada')::numeric,'bajas_venta_estimada',v.liq->'bajas_venta_estimada','estado_ganancia',v.liq->'ganancia_limpia_estado')
 || case when v.liq->>'calculable'='true' then jsonb_build_object(
 'tramos',v.liq->'familias_total_costo','tramos_con_costo',v.liq->'costos_con_cobertura',
 'ventas_atribuidas',v.liq->'ventas_estimadas','unidades_atribuidas',v.liq->'unidades_vendidas',
 'salario_sobre_atribuidas',v.liq->'salario_calculado','bruta_parcial',v.liq->'ganancia_bruta_parcial') else '{}'::jsonb end
 ORDER BY p.fecha,p.id),'[]'::jsonb) INTO v_result
 FROM progress p
 LEFT JOIN LATERAL (
  SELECT x.value->'liquidacion' liq FROM jsonb_array_elements(
   CASE WHEN p.final_confirmado THEN coalesce(public.bc7_obtener_revision_jornada(p.turno_id)->'sesiones','[]'::jsonb) ELSE '[]'::jsonb END
  ) x(value) WHERE x.value->>'id'=p.id::text LIMIT 1
 ) v ON true;
 RETURN v_result;
END $function$
;
CREATE OR REPLACE FUNCTION public.bc7_payroll_economic_activate(p_almacen_id uuid, p_inicio date, p_saldo_inicial numeric, p_motivo text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
 PERFORM public.bc7_payroll_assert_admin();
 IF p_almacen_id IS NULL OR p_inicio IS NULL OR p_saldo_inicial IS NULL OR length(btrim(coalesce(p_motivo,'')))<5
    THEN
   RAISE EXCEPTION 'Se requiere fecha de inicio válida, saldo firmado y motivo.' USING ERRCODE='23514';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('bc-payroll-econ:'||p_almacen_id::text,0));
 IF p_almacen_id='672a50ad-3dc5-4f19-9f03-064cb97aa406' AND EXISTS(SELECT 1 FROM public.bc_nomina_salarios WHERE almacen_id=p_almacen_id AND estado='RETENIDO' AND fecha_inicio<p_inicio) THEN RAISE EXCEPTION 'Incluye la nómina retenida desde su fecha de inicio.'; END IF;
 IF EXISTS(SELECT 1 FROM public.bc_nomina_salarios n WHERE n.almacen_id=p_almacen_id AND n.fecha_fin>=p_inicio AND (n.estado<>'RETENIDO' OR n.fecha_inicio<>p_inicio OR n.sucesor_turno_id IS NOT NULL OR n.cuevacoin_transaccion_id IS NOT NULL OR n.pagado_en IS NOT NULL))
 OR EXISTS(SELECT 1 FROM public.bc_payroll_economic_policy c WHERE c.almacen_id=p_almacen_id) THEN
   RAISE EXCEPTION 'No se puede activar sobre salarios procesados o varios turnos ni reemplazar la política existente.' USING ERRCODE='23514';
 END IF;
 IF EXISTS(SELECT 1 FROM public.turno_jornada_programacion p WHERE p.almacen_id=p_almacen_id
   AND p.trabaja AND p.estado<>'CANCELADA' GROUP BY p.turno_id
   HAVING min(p.fecha)<p_inicio AND max(coalesce(p.fecha_fin,p.fecha))>=p_inicio) THEN
   RAISE EXCEPTION 'La fecha de activación no puede dividir un turno.' USING ERRCODE='23514';
 END IF;
 INSERT INTO public.bc_payroll_economic_policy(almacen_id,inicio,saldo_inicial,motivo,actor)
 VALUES(p_almacen_id,p_inicio,round(p_saldo_inicial,2),btrim(p_motivo),auth.uid());
 IF p_saldo_inicial<0 THEN
   INSERT INTO public.bc_payroll_economic_surplus(almacen_id,fecha,importe)
   VALUES(p_almacen_id,p_inicio,round(-p_saldo_inicial,2));
 END IF;
 PERFORM public.bc7_payroll_economic_capture(n.turno_id) FROM public.bc_nomina_salarios n WHERE n.almacen_id=p_almacen_id AND n.fecha_inicio=p_inicio;
 IF public.bc7_payroll_economic_has_gap(p_almacen_id,p_inicio,current_date+1) OR EXISTS(
 SELECT 1 FROM public.bc_nomina_salarios n LEFT JOIN public.bc_payroll_economic_turn t ON t.turno_id=n.turno_id
 WHERE n.almacen_id=p_almacen_id AND n.fecha_inicio>=p_inicio AND t.valido IS NOT TRUE) THEN
 RAISE EXCEPTION 'Falta evidencia del turno retenido.'; END IF;
 RETURN jsonb_build_object('ok',true,'inicio',p_inicio,'saldo_inicial',round(p_saldo_inicial,2));
END $function$
;
CREATE OR REPLACE FUNCTION public.bc7_payroll_economic_month(p_mes date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_month date;v_next date;v_rows jsonb;v_policies jsonb;v_summary jsonb;v_eligible jsonb;v_coverage jsonb;
BEGIN
 PERFORM public.bc7_payroll_assert_admin();
 IF p_mes IS NULL THEN RAISE EXCEPTION 'Mes requerido.' USING ERRCODE='23514'; END IF;
 v_month:=date_trunc('month',p_mes)::date;v_next:=(v_month+interval '1 month')::date;
 SELECT coalesce(jsonb_agg(jsonb_build_object(
   'salario_id',n.id,'turno_id',n.turno_id,'almacen_id',n.almacen_id,'almacen',a.nombre,
   'dependienta',u.nombre,'fecha_inicio',n.fecha_inicio,'fecha_fin',n.fecha_fin,'salario_bruto',n.salario_bruto,
   'descuentos',n.descuentos_aprobados,'salario_neto',n.salario_neto,
   'neto_certificado',CASE WHEN n.estado IN ('LISTO_PARA_PAGO','PROCESANDO','PAGADO') THEN n.salario_neto END,
   'estado',n.estado,'pagado_en',n.pagado_en,
   'transaccion_id',n.cuevacoin_transaccion_id,'diferencia',coalesce((select et.diferencia from public.bc_payroll_economic_turn et where et.turno_id=n.turno_id and et.valido),q.diferencia),'ganancia_limpia',q.ganancia,
   'bajas_costo_estimado',q.bajas_costo,'bajas_venta',q.bajas_venta,
   'aplica_ganancia_limpia',true,'diferencia_congelada', (select sum((s->'liquidacion'->>'diferencia')::numeric) from jsonb_array_elements(n.snapshot->'sesiones') s), 'ganancia_limpia_estimada',q.estimada,
   'ganancia_limpia_estado',q.ganancia_estado,'compensacion',r.compensacion,'descuento_automatico',r.descuento_automatico,
   'descuento_previo_faltante',r.descuento_previo_faltante,'revision',r.razon,'sucesor_turno_id',n.sucesor_turno_id,
   'fuentes_compensacion',coalesce((SELECT jsonb_agg(jsonb_build_object('turno_id',s.turno_id,'fecha',s.fecha,'importe',l.importe) ORDER BY s.fecha,s.id)
      FROM public.bc_payroll_economic_allocation l JOIN public.bc_payroll_economic_surplus s ON s.id=l.sobrante_id WHERE l.salario_id=n.id),'[]'::jsonb)
 ) ORDER BY n.fecha_fin,n.turno_id,n.id),'[]'::jsonb) INTO v_rows
 FROM public.bc_nomina_salarios n JOIN public.almacenes a ON a.id=n.almacen_id JOIN public.usuarios u ON u.id=n.usuario_id
 LEFT JOIN public.bc_payroll_economic_resolution r ON r.salario_id=n.id
 LEFT JOIN LATERAL (
   SELECT CASE WHEN bool_and(coalesce(s->'liquidacion'->>'ganancia_limpia',s->'liquidacion'->>'ganancia_limpia_estimada') is not null) THEN sum(coalesce(s->'liquidacion'->>'ganancia_limpia',s->'liquidacion'->>'ganancia_limpia_estimada')::numeric) END estimada,
 CASE WHEN count(*)>0 AND bool_and(s->'liquidacion'->>'calculable' IS NOT DISTINCT FROM 'true') AND bool_and(jsonb_typeof(s->'liquidacion'->'diferencia') IS NOT DISTINCT FROM 'number') THEN sum((s->'liquidacion'->>'diferencia')::numeric) END diferencia,
    CASE WHEN count(*)>0 AND bool_and(jsonb_typeof(s->'liquidacion'->'ganancia_limpia') IS NOT DISTINCT FROM 'number') THEN sum((s->'liquidacion'->>'ganancia_limpia')::numeric) END ganancia,
    CASE WHEN count(*)>0 AND bool_and(bl.completo) THEN sum(bl.costo) END bajas_costo,
    CASE WHEN count(*)>0 AND bool_and(jsonb_typeof(s->'liquidacion'->'bajas_venta') IS NOT DISTINCT FROM 'number') THEN sum((s->'liquidacion'->>'bajas_venta')::numeric) END bajas_venta,
    CASE WHEN count(*)>0 AND bool_and(s->'liquidacion'->>'ganancia_limpia_estado' IS NOT DISTINCT FROM 'COMPLETA') THEN 'COMPLETA' ELSE 'PENDIENTE' END ganancia_estado
   FROM jsonb_array_elements(coalesce(n.snapshot->'sesiones','[]'::jsonb)) orig
   CROSS JOIN LATERAL (SELECT CASE WHEN n.fecha_inicio>='2026-11-30' AND n.almacen_id='672a50ad-3dc5-4f19-9f03-064cb97aa406' AND (NOT EXISTS(SELECT 1 FROM public.bc_payroll_economic_turn et WHERE et.turno_id=n.turno_id) OR NOT (orig->'liquidacion' ? 'ganancia_limpia_estado'))
   THEN (SELECT x FROM jsonb_array_elements(public.bc7_obtener_revision_jornada(n.turno_id)->'sesiones') x WHERE x->>'id'=orig->>'id') ELSE orig END s OFFSET 0) actual
   LEFT JOIN LATERAL (
     SELECT count(*)>0 AND coalesce(bool_and(jsonb_typeof(l->'bajas_aprobadas') IS NOT DISTINCT FROM 'number' AND
       ((l->>'bajas_aprobadas')::numeric=0 OR jsonb_typeof(l->'costo_unitario_estimado') IS NOT DISTINCT FROM 'number')),false) completo,
       sum(CASE WHEN jsonb_typeof(l->'bajas_aprobadas')='number' AND (l->>'bajas_aprobadas')::numeric=0 THEN 0
         WHEN jsonb_typeof(l->'bajas_aprobadas')='number' AND jsonb_typeof(l->'costo_unitario_estimado')='number'
         THEN (l->>'bajas_aprobadas')::numeric*(l->>'costo_unitario_estimado')::numeric END) costo
     FROM jsonb_array_elements(coalesce(s->'liquidacion'->'lineas','[]'::jsonb)) l
   ) bl ON true
 ) q ON true
 WHERE n.fecha_fin>=v_month AND n.fecha_fin<v_next;
 SELECT coalesce(jsonb_agg(jsonb_build_object('almacen_id',c.almacen_id,'almacen',a.nombre,'inicio',c.inicio,'saldo_inicial',c.saldo_inicial,
  'saldo_apertura',CASE WHEN v_next>c.inicio AND NOT public.bc7_payroll_economic_has_gap(c.almacen_id,c.inicio,v_month) THEN c.saldo_inicial+
    coalesce((SELECT sum(t.diferencia) FROM public.bc_payroll_economic_turn t WHERE t.almacen_id=c.almacen_id AND t.fecha_fin<v_month),0)-
    coalesce((SELECT sum(r.descuento_previo_faltante+r.descuento_automatico) FROM public.bc_payroll_economic_resolution r
      JOIN public.bc_payroll_economic_turn t ON t.turno_id=r.turno_id WHERE t.almacen_id=c.almacen_id AND t.fecha_fin<v_month AND r.estado='RESUELTO'),0) END,
  'saldo_cierre',CASE WHEN c.inicio<v_next AND NOT public.bc7_payroll_economic_has_gap(c.almacen_id,c.inicio,v_next) AND NOT EXISTS(SELECT 1 FROM public.bc_payroll_economic_turn t
      WHERE t.almacen_id=c.almacen_id AND t.fecha_fin<v_next AND NOT t.valido) THEN c.saldo_inicial+
    coalesce((SELECT sum(t.diferencia) FROM public.bc_payroll_economic_turn t WHERE t.almacen_id=c.almacen_id AND t.fecha_fin<v_next),0)-
    coalesce((SELECT sum(r.descuento_previo_faltante+r.descuento_automatico) FROM public.bc_payroll_economic_resolution r
      JOIN public.bc_payroll_economic_turn t ON t.turno_id=r.turno_id WHERE t.almacen_id=c.almacen_id AND t.fecha_fin<v_next AND r.estado='RESUELTO'),0) END,
  'sobrante_disponible',coalesce((SELECT sum(s.importe-s.reservado_apertura-coalesce((SELECT sum(l.importe) FROM public.bc_payroll_economic_allocation l WHERE l.sobrante_id=s.id),0))
    FROM public.bc_payroll_economic_surplus s WHERE s.almacen_id=c.almacen_id AND s.fecha<v_next),0)
 ) ORDER BY a.nombre),'[]'::jsonb) INTO v_policies
 FROM public.bc_payroll_economic_policy c JOIN public.almacenes a ON a.id=c.almacen_id WHERE c.inicio<v_next;
 SELECT jsonb_build_object('jornadas',count(DISTINCT x->>'turno_id'),'salarios',count(*),
   'salario_bruto',coalesce(sum((x->>'salario_bruto')::numeric),0),'descuentos',coalesce(sum((x->>'descuentos')::numeric),0),
   'salario_neto',CASE WHEN bool_and(x->>'salario_neto' IS NOT NULL) THEN sum((x->>'salario_neto')::numeric) END,
   'pagados',count(*) FILTER(WHERE x->>'estado'='PAGADO'),
   'salario_pagado',coalesce(sum((x->>'salario_neto')::numeric) FILTER(WHERE x->>'estado'='PAGADO'),0),
   'neto_listo',coalesce(sum((x->>'neto_certificado')::numeric) FILTER(WHERE x->>'estado' IN ('LISTO_PARA_PAGO','PROCESANDO')),0),
   'salarios_retenidos',count(*) FILTER(WHERE x->>'estado' IN ('RETENIDO','REVISION_MANUAL')),
   'neto_retenido_provisional',coalesce(sum((x->>'salario_neto')::numeric) FILTER(WHERE x->>'estado' IN ('RETENIDO','REVISION_MANUAL')),0),
   'descuentos_automaticos',coalesce(sum((x->>'descuento_automatico')::numeric),0),
   'ganancia_limpia',CASE WHEN count(*) FILTER(WHERE x->>'aplica_ganancia_limpia'='true')>0 AND
     bool_and(x->>'ganancia_limpia' IS NOT NULL) FILTER(WHERE x->>'aplica_ganancia_limpia'='true')
     THEN sum((x->>'ganancia_limpia')::numeric) FILTER(WHERE x->>'aplica_ganancia_limpia'='true') END,
   'bajas_venta',CASE WHEN count(*) FILTER(WHERE x->>'aplica_ganancia_limpia'='true')>0 AND
     bool_and(x->>'bajas_venta' IS NOT NULL) FILTER(WHERE x->>'aplica_ganancia_limpia'='true')
     THEN sum((x->>'bajas_venta')::numeric) FILTER(WHERE x->>'aplica_ganancia_limpia'='true') END,
   'ganancia_jornadas_en_politica',count(DISTINCT x->>'turno_id') FILTER(WHERE x->>'aplica_ganancia_limpia'='true'),
   'ganancia_jornadas_con_importe',count(DISTINCT x->>'turno_id') FILTER(WHERE x->>'aplica_ganancia_limpia'='true' AND x->>'ganancia_limpia' IS NOT NULL),
   'ganancia_criterio','DEVENGO_BAJAS_VENTA_V1',
   'bajas_costo_estimado',CASE WHEN count(*)>0 AND bool_and(x->>'bajas_costo_estimado' IS NOT NULL) THEN sum((x->>'bajas_costo_estimado')::numeric) END,
   'diferencia',CASE WHEN count(*)>0 AND bool_and(x->>'diferencia' IS NOT NULL) THEN sum((x->>'diferencia')::numeric) END)
 INTO v_summary FROM jsonb_array_elements(v_rows) x;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'nombre',a.nombre,
   'inicio_minimo',coalesce((select n.fecha_inicio from public.bc_nomina_salarios n where n.almacen_id=a.id and n.estado='RETENIDO' and n.sucesor_turno_id is null order by n.fecha_fin desc limit 1),(now() AT TIME ZONE 'America/Havana')::date)) ORDER BY a.nombre),'[]'::jsonb)
 INTO v_eligible FROM public.almacenes a WHERE a.activo AND NOT EXISTS(
   SELECT 1 FROM public.bc_payroll_economic_policy c WHERE c.almacen_id=a.id);
 -- Coverage includes approved closed turns, not merely frozen wage rows.
 WITH closed AS (
   SELECT t.id,max(coalesce(p.fecha_fin,p.fecha)) fecha_fin
   FROM public.turnos t JOIN public.turno_jornada_programacion p ON p.turno_id=t.id
   WHERE t.dias_turno IS NOT NULL AND coalesce(t.estado_maestro,t.estado)='CERRADO'
     AND p.trabaja AND p.estado<>'CANCELADA'
     AND EXISTS(SELECT 1 FROM public.turno_sesiones j WHERE j.turno_id=t.id AND j.bloque='JORNADA' AND j.estado='COMPLETADA')
   GROUP BY t.id
 ), covered AS (
   SELECT c.id,EXISTS(SELECT 1 FROM public.bc_nomina_salarios n WHERE n.turno_id=c.id AND n.fecha_fin>=v_month AND n.fecha_fin<v_next) congelado
   FROM closed c WHERE c.fecha_fin>=v_month AND c.fecha_fin<v_next
 )
 SELECT jsonb_build_object('turnos_aprobados',count(*),'turnos_sin_nomina',count(*) FILTER(WHERE NOT congelado),
    'turnos_con_nomina',count(*) FILTER(WHERE congelado)) INTO v_coverage FROM covered;
 RETURN jsonb_build_object('mes',v_month,'filas',v_rows,'resumen',v_summary,'cobertura',v_coverage,'almacenes',v_policies,'almacenes_configurables',v_eligible,'criterio_mes','fecha_fin_turno','criterio_saldo','recalculado_con_resoluciones_actuales');
END $function$
;
CREATE OR REPLACE FUNCTION public.bc7_payroll_unlock_predecessor(p_successor_turn_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_store uuid;v_count integer;n record;
BEGIN
 PERFORM public.bc7_payroll_assert_admin();
 SELECT almacen_id INTO v_store FROM public.turnos WHERE id=p_successor_turn_id;
 IF v_store IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended('bc-payroll-econ:'||v_store::text,0)); END IF;
 IF v_store='672a50ad-3dc5-4f19-9f03-064cb97aa406' AND NOT EXISTS(SELECT 1 FROM public.bc_payroll_economic_policy WHERE almacen_id=v_store) THEN
 RAISE EXCEPTION 'Configura el saldo de apertura de La Cueva antes de aprobar la jornada.' USING ERRCODE='23514'; END IF;
 v_count:=public.bc7_payroll_unlock_predecessor_before_economic(p_successor_turn_id);
 IF NOT EXISTS(SELECT 1 FROM public.bc_payroll_economic_policy WHERE almacen_id=v_store) THEN RETURN v_count; END IF;
 PERFORM public.bc7_payroll_economic_capture(p_successor_turn_id);
 FOR n IN SELECT s.id,s.turno_id FROM public.bc_nomina_salarios s
   JOIN public.bc_payroll_economic_policy c ON c.almacen_id=s.almacen_id AND s.fecha_inicio>=c.inicio
   WHERE s.sucesor_turno_id=p_successor_turn_id AND s.estado IN ('LISTO_PARA_PAGO','REVISION_MANUAL')
     AND NOT EXISTS(SELECT 1 FROM public.bc_payroll_economic_resolution r WHERE r.salario_id=s.id)
   ORDER BY s.fecha_inicio,s.id
 LOOP
   PERFORM public.bc7_payroll_economic_capture(n.turno_id);
   PERFORM public.bc7_payroll_economic_resolve(n.id,false,0,NULL);
 END LOOP;
 RETURN v_count;
END $function$
;
CREATE OR REPLACE FUNCTION public.bc7_payroll_economic_resolve(p_salary_id uuid, p_review boolean DEFAULT false, p_prior_shortage_discount numeric DEFAULT 0, p_motivo text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE n public.bc_nomina_salarios%ROWTYPE;a public.bc_payroll_economic_turn%ROWTYPE;
 b public.bc_payroll_economic_turn%ROWTYPE;r public.bc_payroll_economic_resolution%ROWTYPE;
 v_available numeric;v_plan jsonb;v_remaining numeric;v_take numeric;v_item record;v_reason text;
 v_comp numeric;v_discount numeric;
BEGIN
 SELECT * INTO n FROM public.bc_nomina_salarios WHERE id=p_salary_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Salario inexistente.' USING ERRCODE='23503'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('bc-payroll-econ:'||n.almacen_id::text,0));
 SELECT * INTO n FROM public.bc_nomina_salarios WHERE id=p_salary_id FOR UPDATE;
 IF n.estado IN ('PAGADO','PROCESANDO') OR n.sucesor_turno_id IS NULL THEN
   RAISE EXCEPTION 'Salario pagado, en proceso o sin sucesión validada.' USING ERRCODE='23514';
 END IF;
 SELECT * INTO r FROM public.bc_payroll_economic_resolution WHERE salario_id=n.id;
 IF FOUND AND r.estado='RESUELTO' THEN RETURN to_jsonb(r); END IF;
 IF NOT p_review AND FOUND AND r.razon<>'REVISION_ANTERIOR_PENDIENTE' THEN RETURN to_jsonb(r); END IF;
 SELECT * INTO a FROM public.bc_payroll_economic_turn WHERE turno_id=n.turno_id;
 SELECT * INTO b FROM public.bc_payroll_economic_turn WHERE turno_id=n.sucesor_turno_id;
 IF p_review AND length(btrim(coalesce(p_motivo,'')))<5 THEN
   RAISE EXCEPTION 'Se requiere motivo de revisión.' USING ERRCODE='23514';
 END IF;
 IF p_prior_shortage_discount IS NULL OR p_prior_shortage_discount<0
 OR p_prior_shortage_discount>n.descuentos_aprobados
 OR (NOT p_review AND p_prior_shortage_discount<>0) THEN
   RAISE EXCEPTION 'Descuento previo no válido.' USING ERRCODE='23514';
 END IF;
 IF NOT coalesce(a.valido,false) OR NOT coalesce(b.valido,false) OR a.almacen_id IS DISTINCT FROM n.almacen_id
 OR b.almacen_id IS DISTINCT FROM n.almacen_id OR b.fecha_inicio<=a.fecha_fin
 OR n.salario_neto IS NULL OR n.salario_bruto<n.descuentos_aprobados THEN
   v_reason:='EVIDENCIA_INCOMPLETA';
 ELSIF public.bc7_payroll_economic_has_gap(n.almacen_id,
   (SELECT inicio FROM public.bc_payroll_economic_policy WHERE almacen_id=n.almacen_id),a.fecha_inicio) THEN
   v_reason:='EVIDENCIA_ANTERIOR_INCOMPLETA';
 ELSIF EXISTS(SELECT 1 FROM public.bc_nomina_salarios earlier
   JOIN public.bc_payroll_economic_turn et ON et.turno_id=earlier.turno_id
   LEFT JOIN public.bc_payroll_economic_resolution er ON er.salario_id=earlier.id
   WHERE earlier.almacen_id=n.almacen_id AND et.fecha_fin<a.fecha_inicio
     AND earlier.estado <> 'PAGADO'
     AND (er.estado IS DISTINCT FROM 'RESUELTO')) THEN
   v_reason:='REVISION_ANTERIOR_PENDIENTE';
 ELSIF a.diferencia>0 AND n.descuentos_aprobados>0 AND NOT p_review THEN
   v_reason:='DESCUENTOS_PREVIOS_REQUIEREN_CLASIFICACION';
 ELSE
   SELECT coalesce(sum(s.importe-s.reservado_apertura-coalesce(x.usado,0)),0) INTO v_available
   FROM public.bc_payroll_economic_surplus s
   LEFT JOIN LATERAL (SELECT sum(l.importe) usado FROM public.bc_payroll_economic_allocation l WHERE l.sobrante_id=s.id) x ON true
   WHERE s.almacen_id=n.almacen_id AND s.fecha<=b.fecha_fin;
   v_plan:=public.bc7_payroll_economic_plan(a.diferencia,b.diferencia,v_available,n.salario_neto,p_prior_shortage_discount,p_review);
   v_reason:=v_plan->>'razon';
 END IF;
 IF coalesce(v_plan->>'estado','REVISION')<>'RESUELTO' THEN
   INSERT INTO public.bc_payroll_economic_resolution(salario_id,turno_id,sucesor_turno_id,diferencia,saldo_sucesor,estado,razon,revisado_por,motivo_revision)
   VALUES(n.id,n.turno_id,n.sucesor_turno_id,a.diferencia,b.diferencia,'REVISION',v_reason,
     CASE WHEN p_review THEN auth.uid() END,p_motivo)
   ON CONFLICT(salario_id) DO UPDATE SET razon=excluded.razon,revisado_por=excluded.revisado_por,
     motivo_revision=excluded.motivo_revision,actualizado_en=now() WHERE bc_payroll_economic_resolution.estado='REVISION';
   UPDATE public.bc_nomina_salarios SET estado='REVISION_MANUAL',actualizado_en=now() WHERE id=n.id;
   RETURN jsonb_build_object('estado','REVISION','razon',v_reason,'propuesta',v_plan);
 END IF;
 v_comp:=(v_plan->>'compensacion')::numeric;v_discount:=(v_plan->>'descuento')::numeric;
 INSERT INTO public.bc_payroll_economic_resolution(salario_id,turno_id,sucesor_turno_id,diferencia,saldo_sucesor,
   descuento_previo_faltante,compensacion,descuento_automatico,estado,razon,revisado_por,motivo_revision)
 VALUES(n.id,n.turno_id,n.sucesor_turno_id,a.diferencia,b.diferencia,p_prior_shortage_discount,v_comp,v_discount,'RESUELTO',v_reason,
   CASE WHEN p_review THEN auth.uid() END,p_motivo)
 ON CONFLICT(salario_id) DO UPDATE SET descuento_previo_faltante=excluded.descuento_previo_faltante,
   compensacion=excluded.compensacion,descuento_automatico=excluded.descuento_automatico,
   estado='RESUELTO',razon=excluded.razon,revisado_por=excluded.revisado_por,motivo_revision=excluded.motivo_revision,actualizado_en=now()
 WHERE bc_payroll_economic_resolution.estado='REVISION';
 v_remaining:=v_comp;
 -- Oldest eligible credit first, including the explicitly confirmed opening surplus.
 FOR v_item IN SELECT s.id,s.importe-s.reservado_apertura-coalesce((SELECT sum(l.importe) FROM public.bc_payroll_economic_allocation l WHERE l.sobrante_id=s.id),0) disponible
   FROM public.bc_payroll_economic_surplus s WHERE s.almacen_id=n.almacen_id AND s.fecha<=b.fecha_fin
   ORDER BY s.fecha,s.turno_id NULLS FIRST,s.id
 LOOP
   EXIT WHEN v_remaining<=0;
   v_take:=least(v_remaining,v_item.disponible);
   IF v_take>0 THEN
     INSERT INTO public.bc_payroll_economic_allocation(salario_id,sobrante_id,importe) VALUES(n.id,v_item.id,v_take);
     v_remaining:=v_remaining-v_take;
   END IF;
 END LOOP;
 IF v_remaining<>0 THEN RAISE EXCEPTION 'No se pudo conciliar el saldo disponible.' USING ERRCODE='23514'; END IF;
 UPDATE public.bc_nomina_salarios SET descuentos_aprobados=descuentos_aprobados+v_discount,
   salario_neto=(v_plan->>'neto')::numeric,estado='LISTO_PARA_PAGO',actualizado_en=now(),
   snapshot=snapshot||jsonb_build_object('compensacion_faltantes',v_plan||jsonb_build_object('sucesor_turno_id',b.turno_id,
     'descuento_previo_faltante',p_prior_shortage_discount,'revisado_por',CASE WHEN p_review THEN auth.uid() END,'motivo_revision',p_motivo))
 WHERE id=n.id;
 RETURN v_plan;
END $function$
;
