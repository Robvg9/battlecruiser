-- Almacén Casa: consumo personal y venta local a precio manual.
-- Both operations are server-side transactions; the client never updates stock directly.

ALTER TABLE public.vales_salida
  DROP CONSTRAINT IF EXISTS vales_salida_tipo_check;

ALTER TABLE public.vales_salida
  ADD CONSTRAINT vales_salida_tipo_check
  CHECK (tipo = ANY (ARRAY[
    'merma'::text,
    'donacion'::text,
    'regalo'::text,
    'vencido'::text,
    'consumo_personal'::text
  ]));

COMMENT ON CONSTRAINT vales_salida_tipo_check ON public.vales_salida
  IS 'Permite registrar bajas, donaciones, regalos, vencidos y consumo personal.';

CREATE OR REPLACE FUNCTION public.bc_registrar_venta_local_almacen(
  p_almacen_id uuid,
  p_producto_id uuid,
  p_cantidad numeric,
  p_precio_unitario numeric,
  p_idempotency_key uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'private', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid;
  v_payload jsonb;
  v_existing uuid;
  v_warehouse_id uuid;
  v_product_id uuid;
  v_stock numeric;
  v_sale_id uuid;
  v_subtotal numeric;
  v_remaining numeric;
  v_lot record;
  v_take numeric;
  v_fifo_cost numeric := 0;
  v_fifo_unit_cost numeric;
BEGIN
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Se requiere una sesión autenticada.' USING errcode = '42501';
  END IF;

  IF NOT public.tiene_permiso('ventas', 'crear') THEN
    RAISE EXCEPTION 'Tu perfil no tiene permiso para registrar ventas.' USING errcode = '42501';
  END IF;

  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'Se requiere una clave de operación única.';
  END IF;
  IF p_almacen_id IS NULL OR p_producto_id IS NULL THEN
    RAISE EXCEPTION 'Selecciona un almacén y un producto.';
  END IF;
  IF p_cantidad IS NULL OR p_cantidad <= 0 THEN
    RAISE EXCEPTION 'La cantidad debe ser mayor que cero.';
  END IF;
  IF p_precio_unitario IS NULL OR p_precio_unitario <= 0 THEN
    RAISE EXCEPTION 'El precio manual debe ser mayor que cero.';
  END IF;

  SELECT a.id
    INTO v_warehouse_id
    FROM public.almacenes AS a
   WHERE a.id = p_almacen_id
     AND a.activo IS TRUE
     AND a.tipo = 'almacenamiento'
     AND regexp_replace(
       lower(translate(trim(a.nombre), 'ÁÉÍÓÚáéíóú', 'AEIOUaeiou')),
       '[^a-z0-9]', '', 'g'
     ) = 'almacencasa'
   FOR SHARE;

  IF v_warehouse_id IS NULL THEN
    RAISE EXCEPTION 'La venta rápida solo está disponible en el almacén activo Almacén Casa.';
  END IF;

  v_payload := jsonb_build_object(
    'almacen_id', p_almacen_id,
    'producto_id', p_producto_id,
    'cantidad', p_cantidad,
    'precio_unitario', p_precio_unitario
  );
  v_existing := private.reclamar_idempotencia(
    p_idempotency_key,
    v_uid,
    'bc_registrar_venta_local_almacen',
    v_payload
  );
  IF v_existing IS NOT NULL THEN
    RETURN v_existing;
  END IF;

  SELECT p.id
    INTO v_product_id
    FROM public.productos AS p
   WHERE p.id = p_producto_id
     AND p.activo IS TRUE
     AND p.archivado_at IS NULL
   FOR SHARE;

  IF v_product_id IS NULL THEN
    RAISE EXCEPTION 'El producto seleccionado está inactivo o archivado.';
  END IF;

  SELECT s.cantidad
    INTO v_stock
    FROM public.stock AS s
   WHERE s.producto_id = p_producto_id
     AND s.almacen_id = p_almacen_id
   FOR UPDATE;

  IF NOT FOUND OR v_stock < p_cantidad THEN
    RAISE EXCEPTION 'Existencia insuficiente en Almacén Casa. Actualiza el inventario antes de repetir la venta.';
  END IF;

  v_subtotal := round(p_cantidad * p_precio_unitario, 2);

  INSERT INTO public.ventas (
    almacen_id,
    creado_por,
    total,
    metodo_pago,
    idempotency_key,
    idempotency_payload_hash
  )
  VALUES (
    p_almacen_id,
    v_uid,
    0,
    'NO_DECLARADO',
    p_idempotency_key,
    md5(v_payload::text)
  )
  RETURNING id INTO v_sale_id;

  v_remaining := p_cantidad;
  FOR v_lot IN
    SELECT l.id, l.cantidad_restante, l.costo_unitario
      FROM public.lotes_compra AS l
     WHERE l.producto_id = p_producto_id
       AND l.almacen_id = p_almacen_id
       AND l.cantidad_restante > 0
     ORDER BY l.fecha_compra ASC, l.id ASC
     FOR UPDATE
  LOOP
    EXIT WHEN v_remaining <= 0;
    v_take := least(v_lot.cantidad_restante, v_remaining);
    UPDATE public.lotes_compra
       SET cantidad_restante = cantidad_restante - v_take
     WHERE id = v_lot.id;
    v_fifo_cost := v_fifo_cost + (v_take * v_lot.costo_unitario);
    v_remaining := v_remaining - v_take;
  END LOOP;

  IF v_remaining > 0 THEN
    RAISE EXCEPTION 'No existe trazabilidad FIFO suficiente para completar la venta local.';
  END IF;

  IF v_fifo_cost > 0 THEN
    v_fifo_unit_cost := v_fifo_cost / p_cantidad;
  ELSE
    v_fifo_unit_cost := NULL;
  END IF;

  INSERT INTO public.ventas_lineas (
    venta_id,
    producto_id,
    cantidad,
    precio_unitario,
    subtotal,
    costo_unitario_fifo
  )
  VALUES (
    v_sale_id,
    p_producto_id,
    p_cantidad,
    p_precio_unitario,
    v_subtotal,
    v_fifo_unit_cost
  );

  UPDATE public.stock
     SET cantidad = cantidad - p_cantidad
   WHERE producto_id = p_producto_id
     AND almacen_id = p_almacen_id;

  UPDATE public.ventas
     SET total = v_subtotal
   WHERE id = v_sale_id;

  UPDATE private.operaciones_idempotencia
     SET resultado_id = v_sale_id
   WHERE idempotency_key = p_idempotency_key;

  RETURN v_sale_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.bc_registrar_venta_local_almacen(uuid, uuid, numeric, numeric, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bc_registrar_venta_local_almacen(uuid, uuid, numeric, numeric, uuid)
  TO authenticated;

COMMENT ON FUNCTION public.bc_registrar_venta_local_almacen(uuid, uuid, numeric, numeric, uuid)
  IS 'Registra una venta rápida de Almacén Casa con precio manual, validación de permisos, bloqueo de stock, costo FIFO e idempotencia.';
