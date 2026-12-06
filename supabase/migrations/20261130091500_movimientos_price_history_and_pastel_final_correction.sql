-- Movimientos price-change history + Owner-confirmed omitted FINAL count.
BEGIN;
CREATE OR REPLACE FUNCTION public.bc_movimientos_historial_cambios_precio(
  p_almacen_id uuid DEFAULT NULL,p_desde date DEFAULT NULL,p_hasta date DEFAULT NULL
)
RETURNS TABLE(
  id uuid,fecha timestamptz,tipo text,cantidad numeric,producto_id uuid,producto text,
  almacen_id uuid,almacen text,usuario_id uuid,usuario text,operacion_id uuid,
  precio_anterior numeric,precio_nuevo numeric,costo_anterior numeric,costo_nuevo numeric,
  estado text,stock_sistema numeric,stock_contado numeric,unidades_vendidas_precio_anterior numeric,
  comentario text,turno_sesion_id uuid,jornada_fecha date,jornada_fecha_fin date,jornada_dia integer,
  responsable text,solicitado_por text,aplicado_por text,creado_en timestamptz,confirmado_en timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Debes iniciar sesión.' USING ERRCODE='42501'; END IF;
  IF NOT public.bc_actor_is_admin() AND NOT public.tiene_permiso('reportes','ver') THEN
    RAISE EXCEPTION 'No tienes permiso para consultar el historial de movimientos.' USING ERRCODE='42501';
  END IF;
  RETURN QUERY
  SELECT c.id,coalesce(c.confirmado_en,c.creado_en),'cambio_precio'::text,0::numeric,
    p.id,p.nombre,a.id,a.nombre,coalesce(c.confirmado_por,c.creado_por),
    coalesce(applied.nombre,requested.nombre,'Usuario no identificado'),c.id,
    c.precio_anterior,c.precio_nuevo,c.costo_anterior,c.costo_nuevo,c.estado,
    c.stock_sistema,c.stock_contado,c.unidades_vendidas_precio_anterior,c.comentario,
    s.id,jp.fecha,jp.fecha_fin,s.numero_dia,responsible.nombre,requested.nombre,applied.nombre,c.creado_en,c.confirmado_en
  FROM public.turno_jornada_cambios_precio c
  JOIN public.turno_sesiones s ON s.id=c.turno_sesion_id
  JOIN public.turno_jornada_programacion jp ON jp.id=s.jornada_programacion_id
  JOIN public.productos p ON p.id=c.producto_id
  JOIN public.almacenes a ON a.id=c.almacen_id
  LEFT JOIN public.usuarios requested ON requested.id=c.creado_por
  LEFT JOIN public.usuarios applied ON applied.id=c.confirmado_por
  LEFT JOIN public.usuarios responsible ON responsible.id=jp.responsable_id
  WHERE (p_almacen_id IS NULL OR c.almacen_id=p_almacen_id)
    AND (p_desde IS NULL OR (coalesce(c.confirmado_en,c.creado_en) AT TIME ZONE 'America/Havana')::date>=p_desde)
    AND (p_hasta IS NULL OR (coalesce(c.confirmado_en,c.creado_en) AT TIME ZONE 'America/Havana')::date<=p_hasta)
  ORDER BY coalesce(c.confirmado_en,c.creado_en) DESC,c.id;
END;
$function$;
REVOKE ALL ON FUNCTION public.bc_movimientos_historial_cambios_precio(uuid,date,date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc_movimientos_historial_cambios_precio(uuid,date,date) TO authenticated;

-- Owner-confirmed final count: Dahiana, Cafeteria La Cueva, Jornada 25–27 Nov.
-- Picapau already equals 48 in the confirmed FINAL cut, and is guarded.
-- Pastel de $180 was omitted from that cut despite 100 approved reinvested units.
DO $final_count$
DECLARE
  v_session_id uuid := '585e6380-55c7-41cf-a3a4-ff89dad6633e';
  v_cut_id uuid := '60d0b487-c7ff-4781-88b2-8f38d25da976';
  v_product_id uuid := '49f23af1-96aa-49e8-8548-ad0c75372235';
  v_picapau_id uuid := '467b7860-e9a0-41a2-80ef-89de95bcdf97';
  v_owner_id uuid := 'c05bc584-d135-4455-8cd3-8cc4fc5c6e4d';
  v_effective numeric;
  v_system numeric;
  v_correction_id uuid;
  v_delivery_id uuid;
  v_delivery_quantity numeric;
  v_pending_delivery_count integer;
  v_inserted_line boolean:=false;
BEGIN
  IF NOT EXISTS(
    SELECT 1 FROM public.turno_sesiones s
    JOIN public.almacenes a ON a.id=s.almacen_id
    JOIN public.turno_jornada_programacion jp ON jp.id=s.jornada_programacion_id
    JOIN public.usuarios u ON u.id=jp.responsable_id
    WHERE s.id=v_session_id AND s.fecha='2026-11-25'
      AND a.nombre='Cafeteria La Cueva' AND u.nombre='Dahiana'
  ) THEN RAISE EXCEPTION 'La Jornada objetivo no coincide con Dahiana/Cafetería La Cueva.'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.productos
    WHERE id=v_product_id AND nombre='Pastel de $180' AND precio_normal=180)
  THEN RAISE EXCEPTION 'El producto objetivo ya no es Pastel de $180; corrección detenida.'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.productos
    WHERE id=v_picapau_id AND nombre='Galletas Picapau')
  THEN RAISE EXCEPTION 'El producto de protección Picapau no coincide; corrección detenida.'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.turno_jornada_inventario_cortes
    WHERE id=v_cut_id AND turno_sesion_id=v_session_id AND tipo='FINAL' AND estado='CONFIRMADO')
  THEN RAISE EXCEPTION 'No se encontró el corte FINAL confirmado esperado.'; END IF;

  -- The correction triggers also invoke the general handover reconciler.
  -- Abort unless its only possible changes are for the authorized Pastel row.
  SELECT count(*) INTO v_pending_delivery_count
  FROM public.turno_jornada_inventario_entregas e
  WHERE e.origen_sesion_id=v_session_id
    AND e.estado='PENDIENTE_PROGRAMACION'
    AND e.destino_sesion_id IS NULL;
  IF v_pending_delivery_count IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'La sesión no tiene exactamente una entrega pendiente; corrección detenida.';
  END IF;

  SELECT e.id INTO v_delivery_id
  FROM public.turno_jornada_inventario_entregas e
  WHERE e.origen_sesion_id=v_session_id
    AND e.origen_corte_id=v_cut_id
    AND e.estado='PENDIENTE_PROGRAMACION'
    AND e.destino_sesion_id IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No existe la entrega pendiente exacta del corte FINAL; corrección detenida.';
  END IF;

  PERFORM 1 FROM public.turno_jornada_inventario_entrega_lineas
    WHERE entrega_id=v_delivery_id FOR UPDATE;
  PERFORM 1 FROM public.turno_jornada_inventario_lineas
    WHERE corte_id=v_cut_id FOR UPDATE;
  PERFORM 1 FROM public.turno_jornada_inventario_correcciones
    WHERE turno_sesion_id=v_session_id AND tipo='FINAL' FOR UPDATE;

  IF EXISTS (
    WITH product_ids AS (
      SELECT dl.producto_id FROM public.turno_jornada_inventario_entrega_lineas dl WHERE dl.entrega_id=v_delivery_id
      UNION
      SELECT l.producto_id FROM public.turno_jornada_inventario_lineas l WHERE l.corte_id=v_cut_id
      UNION
      SELECT cc.producto_id FROM public.turno_jornada_inventario_correcciones cc
      WHERE cc.turno_sesion_id=v_session_id AND cc.tipo='FINAL' AND cc.vigente
    ),
    effective AS (
      SELECT i.producto_id,coalesce(
        (SELECT cc.cantidad_corregida FROM public.turno_jornada_inventario_correcciones cc
         WHERE cc.turno_sesion_id=v_session_id AND cc.tipo='FINAL'
           AND cc.producto_id=i.producto_id AND cc.vigente
         ORDER BY cc.creado_en DESC,cc.id DESC LIMIT 1),
        (SELECT l.cantidad_contada FROM public.turno_jornada_inventario_lineas l
         WHERE l.corte_id=v_cut_id AND l.producto_id=i.producto_id LIMIT 1)
      ) qty
      FROM product_ids i
    ),
    delivery AS (
      SELECT dl.producto_id,dl.cantidad_declarada,dl.cantidad_efectiva
      FROM public.turno_jornada_inventario_entrega_lineas dl WHERE dl.entrega_id=v_delivery_id
    )
    SELECT 1 FROM effective e LEFT JOIN delivery d USING(producto_id)
    WHERE e.producto_id<>v_product_id
      AND (e.qty IS NULL OR d.cantidad_declarada IS NULL
        OR e.qty IS DISTINCT FROM d.cantidad_declarada
        OR d.cantidad_efectiva IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'Hay diferencias de entrega en productos ajenos a Pastel; corrección detenida.';
  END IF;

  SELECT coalesce(c.cantidad_corregida,l.cantidad_contada) INTO v_effective
  FROM public.turno_jornada_inventario_lineas l
  LEFT JOIN LATERAL (SELECT cc.cantidad_corregida FROM public.turno_jornada_inventario_correcciones cc
    WHERE cc.turno_sesion_id=v_session_id AND cc.tipo='FINAL' AND cc.producto_id=l.producto_id AND cc.vigente
    ORDER BY cc.creado_en DESC LIMIT 1) c ON true
  WHERE l.corte_id=v_cut_id AND l.producto_id=v_picapau_id;
  IF v_effective IS DISTINCT FROM 48 THEN RAISE EXCEPTION 'Picapau FINAL no coincide con 48; no se sobrescribió.'; END IF;

  SELECT cantidad_actual INTO v_system FROM public.bc7_jornada_saldos_operativos(v_session_id)
  WHERE producto_id=v_product_id;
  IF v_system IS DISTINCT FROM 100 THEN RAISE EXCEPTION 'Saldo operativo de Pastel cambió; corrección detenida.'; END IF;

  -- Create the correction overlay before the structural source line. The existing
  -- correction trigger synchronizes the pending handover directly to 23, never
  -- transiently publishing the structural placeholder 0 as a physical count.
  SELECT coalesce(
    (SELECT cc.cantidad_corregida
     FROM public.turno_jornada_inventario_correcciones cc
     WHERE cc.turno_sesion_id=v_session_id AND cc.tipo='FINAL'
       AND cc.producto_id=v_product_id AND cc.vigente
     ORDER BY cc.creado_en DESC,cc.id DESC LIMIT 1),
    (SELECT l.cantidad_contada
     FROM public.turno_jornada_inventario_lineas l
     WHERE l.corte_id=v_cut_id AND l.producto_id=v_product_id LIMIT 1)
  ) INTO v_effective;

  SELECT id INTO v_correction_id
  FROM public.turno_jornada_inventario_correcciones
  WHERE turno_sesion_id=v_session_id AND tipo='FINAL'
    AND producto_id=v_product_id AND vigente
  ORDER BY creado_en DESC,id DESC LIMIT 1;

  IF v_effective IS DISTINCT FROM 23 OR v_correction_id IS NULL THEN
    UPDATE public.turno_jornada_inventario_correcciones SET vigente=false
    WHERE turno_sesion_id=v_session_id AND tipo='FINAL' AND producto_id=v_product_id AND vigente;
    INSERT INTO public.turno_jornada_inventario_correcciones(
      turno_sesion_id,tipo,producto_id,cantidad_original,cantidad_corregida,comentario,creado_por
    ) VALUES(v_session_id,'FINAL',v_product_id,coalesce(v_effective,0),23,
      'Rectificación auditada por el Dueño: Pastel de $180 fue omitido del FINAL confirmado. Conteo físico confirmado: 23. La línea estructural 0 representa solo una fila técnica añadida; el valor físico y de entrega vigente es 23.',
      v_owner_id) RETURNING id INTO v_correction_id;
  END IF;

  IF NOT EXISTS(SELECT 1 FROM public.turno_jornada_inventario_lineas
    WHERE corte_id=v_cut_id AND producto_id=v_product_id) THEN
    INSERT INTO public.turno_jornada_inventario_lineas(corte_id,producto_id,cantidad_contada,stock_sistema)
    VALUES(v_cut_id,v_product_id,0,v_system) ON CONFLICT(corte_id,producto_id) DO NOTHING;
    v_inserted_line:=true;
  END IF;

  -- Scope the successor reconciliation to Pastel only; never rewrite other FINAL counts.
  PERFORM public.bc7_sync_pending_handover_product_from_final(v_cut_id,v_product_id,v_owner_id);

  SELECT e.id,dl.cantidad_declarada
  INTO v_delivery_id,v_delivery_quantity
  FROM public.turno_jornada_inventario_entregas e
  LEFT JOIN public.turno_jornada_inventario_entrega_lineas dl
    ON dl.entrega_id=e.id AND dl.producto_id=v_product_id
  WHERE e.origen_sesion_id=v_session_id AND e.origen_corte_id=v_cut_id
    AND e.estado='PENDIENTE_PROGRAMACION' AND e.destino_sesion_id IS NULL
  ORDER BY e.creado_en DESC,e.id DESC LIMIT 1;

  IF v_delivery_id IS NULL OR v_delivery_quantity IS DISTINCT FROM 23 THEN
    RAISE EXCEPTION 'La entrega pendiente no refleja el conteo físico 23 para Pastel de $180; transacción cancelada.';
  END IF;

  IF NOT EXISTS(
    SELECT 1 FROM public.turno_jornada_eventos e
    WHERE e.programacion_id=(SELECT jornada_programacion_id FROM public.turno_sesiones WHERE id=v_session_id)
      AND e.tipo='INVENTARIO_FINAL_CORREGIDO'
      AND e.estado_despues @> jsonb_build_object('correccion_id',v_correction_id,'cantidad_final_fisica',23)
  ) THEN
    INSERT INTO public.turno_jornada_eventos(
      almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues
    )
    SELECT s.almacen_id,s.jornada_programacion_id,v_owner_id,'INVENTARIO_FINAL_CORREGIDO',
      'Pastel de $180: conteo físico FINAL confirmado por el Dueño; producto omitido incorporado mediante corrección auditada.',
      jsonb_build_object('sesion_id',v_session_id,'corte_id',v_cut_id,'producto_omitido',true,'cantidad_original_en_corte',null),
      jsonb_build_object('sesion_id',v_session_id,'corte_id',v_cut_id,'producto_id',v_product_id,
        'correccion_id',v_correction_id,'cantidad_final_fisica',23,'linea_estructural_agregada',v_inserted_line,
        'entrega_id',v_delivery_id,'cantidad_declarada_entrega',v_delivery_quantity)
    FROM public.turno_sesiones s WHERE s.id=v_session_id;
  END IF;
END;
$final_count$;
COMMIT;
