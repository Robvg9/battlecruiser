\set ON_ERROR_STOP on

INSERT INTO public.almacenes (id, nombre, tipo, activo) VALUES
  ('10000000-0000-4000-8000-000000000001', 'Almacen Casa', 'almacenamiento', true),
  ('10000000-0000-4000-8000-000000000002', 'Almacen Secundario', 'almacenamiento', true);

INSERT INTO public.productos (id, nombre, activo, archivado_at) VALUES
  ('20000000-0000-4000-8000-000000000001', 'Producto FIFO completo', true, NULL),
  ('20000000-0000-4000-8000-000000000002', 'Producto FIFO incompleto', true, NULL),
  ('20000000-0000-4000-8000-000000000003', 'Producto archivado', true, now());

INSERT INTO public.stock (producto_id, almacen_id, cantidad) VALUES
  ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 10),
  ('20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', 5);

INSERT INTO public.lotes_compra (id, producto_id, almacen_id, cantidad_restante, costo_unitario, fecha_compra) VALUES
  ('30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 3, 2.00, DATE '2026-01-01'),
  ('30000000-0000-4000-8000-000000000002', '20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 7, 4.00, DATE '2026-02-01'),
  ('30000000-0000-4000-8000-000000000003', '20000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000001', 2, 7.00, DATE '2026-03-01');

DO $$
DECLARE
  v_first uuid;
  v_replay uuid;
BEGIN
  IF NOT has_function_privilege(
    'authenticated',
    'public.bc_registrar_venta_local_almacen(uuid,uuid,numeric,numeric,uuid)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'authenticated must be able to execute local sale RPC';
  END IF;

  IF has_function_privilege(
    'anon',
    'public.bc_registrar_venta_local_almacen(uuid,uuid,numeric,numeric,uuid)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'anon must not be able to execute local sale RPC';
  END IF;

  IF has_function_privilege(
    'public',
    'public.bc_registrar_venta_local_almacen(uuid,uuid,numeric,numeric,uuid)',
    'EXECUTE'
  ) THEN
    RAISE EXCEPTION 'PUBLIC must not be able to execute local sale RPC';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'bc_registrar_venta_local_almacen'
      AND p.prosecdef IS TRUE
  ) THEN
    RAISE EXCEPTION 'local sale RPC must be SECURITY DEFINER';
  END IF;
END;
$$;

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '40000000-0000-4000-8000-000000000001', false);
SELECT set_config('test.allow_sales', 'true', false);

DO $$
DECLARE
  v_first uuid;
  v_replay uuid;
BEGIN
  v_first := public.bc_registrar_venta_local_almacen(
    '10000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000001',
    4,
    17,
    '50000000-0000-4000-8000-000000000001'
  );

  v_replay := public.bc_registrar_venta_local_almacen(
    '10000000-0000-4000-8000-000000000001',
    '20000000-0000-4000-8000-000000000001',
    4,
    17,
    '50000000-0000-4000-8000-000000000001'
  );

  IF v_first IS NULL OR v_first <> v_replay THEN
    RAISE EXCEPTION 'repeating the same idempotency key must return the original sale id';
  END IF;
END;
$$;

-- Denied users cannot create local sales even when the RPC is callable by their role.
SELECT set_config('test.allow_sales', 'false', false);
DO $$
BEGIN
  BEGIN
    PERFORM public.bc_registrar_venta_local_almacen(
      '10000000-0000-4000-8000-000000000001',
      '20000000-0000-4000-8000-000000000001',
      1,
      17,
      '50000000-0000-4000-8000-000000000002'
    );
    RAISE EXCEPTION 'expected permission denial';
  EXCEPTION
    WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;

-- A partial FIFO ledger must reject the sale and roll back its sale, lot and stock mutations.
SELECT set_config('test.allow_sales', 'true', false);
DO $$
DECLARE
  v_failed boolean := false;
BEGIN
  BEGIN
    PERFORM public.bc_registrar_venta_local_almacen(
      '10000000-0000-4000-8000-000000000001',
      '20000000-0000-4000-8000-000000000002',
      3,
      19,
      '50000000-0000-4000-8000-000000000003'
    );
  EXCEPTION
    WHEN OTHERS THEN
      v_failed := true;
  END;

  IF NOT v_failed THEN
    RAISE EXCEPTION 'partial FIFO coverage must reject the sale';
  END IF;
END;
$$;

RESET ROLE;

DO $$
DECLARE
  v_sale_id uuid;
  v_sale_count integer;
  v_line_count integer;
  v_stock numeric;
  v_fifo_old numeric;
  v_fifo_new numeric;
  v_fifo_partial numeric;
  v_fifo_cost numeric;
  v_sale_total numeric;
  v_payment text;
BEGIN
  SELECT count(*) INTO v_sale_count
  FROM public.ventas
  WHERE idempotency_key = '50000000-0000-4000-8000-000000000001';

  SELECT id INTO v_sale_id
  FROM public.ventas
  WHERE idempotency_key = '50000000-0000-4000-8000-000000000001'
  ORDER BY id
  LIMIT 1;

  IF v_sale_count <> 1 OR v_sale_id IS NULL THEN
    RAISE EXCEPTION 'idempotent sale must create exactly one sales row';
  END IF;

  SELECT count(*) INTO v_line_count FROM public.ventas_lineas WHERE venta_id = v_sale_id;
  IF v_line_count <> 1 THEN
    RAISE EXCEPTION 'sale must write exactly one sales line';
  END IF;

  SELECT total, metodo_pago INTO v_sale_total, v_payment
  FROM public.ventas WHERE id = v_sale_id;

  IF v_sale_total <> 68 OR v_payment <> 'NO_DECLARADO' THEN
    RAISE EXCEPTION 'manual price must determine the actual sale total';
  END IF;

  SELECT costo_unitario_fifo INTO v_fifo_cost
  FROM public.ventas_lineas WHERE venta_id = v_sale_id;

  IF v_fifo_cost <> 2.5 THEN
    RAISE EXCEPTION 'FIFO unit cost must use oldest lots first (expected 2.5, got %)', v_fifo_cost;
  END IF;

  SELECT cantidad INTO v_stock
  FROM public.stock
  WHERE producto_id = '20000000-0000-4000-8000-000000000001'
    AND almacen_id = '10000000-0000-4000-8000-000000000001';

  IF v_stock <> 6 THEN
    RAISE EXCEPTION 'stock must be deducted atomically after a local sale';
  END IF;

  SELECT cantidad_restante INTO v_fifo_old FROM public.lotes_compra
  WHERE id = '30000000-0000-4000-8000-000000000001';
  SELECT cantidad_restante INTO v_fifo_new FROM public.lotes_compra
  WHERE id = '30000000-0000-4000-8000-000000000002';
  SELECT cantidad_restante INTO v_fifo_partial FROM public.lotes_compra
  WHERE id = '30000000-0000-4000-8000-000000000003';

  IF v_fifo_old <> 0 OR v_fifo_new <> 6 OR v_fifo_partial <> 2 THEN
    RAISE EXCEPTION 'FIFO lots must be consumed oldest first and rolled back on incomplete coverage';
  END IF;

  IF (SELECT count(*) FROM public.ventas) <> 1 THEN
    RAISE EXCEPTION 'failed or replayed sales must not create duplicates';
  END IF;

  IF (SELECT cantidad FROM public.stock
      WHERE producto_id = '20000000-0000-4000-8000-000000000002'
        AND almacen_id = '10000000-0000-4000-8000-000000000001') <> 5 THEN
    RAISE EXCEPTION 'failed sale must leave the original stock intact';
  END IF;

  IF (SELECT cantidad_restante FROM public.lotes_compra
      WHERE id = '30000000-0000-4000-8000-000000000003') <> 2 THEN
    RAISE EXCEPTION 'failed sale must roll back partial FIFO lot consumption';
  END IF;

  IF EXISTS (
    SELECT 1 FROM private.operaciones_idempotencia
    WHERE idempotency_key = '50000000-0000-4000-8000-000000000003'
  ) THEN
    RAISE EXCEPTION 'failed sale must not leave a claimed idempotency key';
  END IF;
END;
$$;

INSERT INTO public.vales_salida (tipo) VALUES ('consumo_personal');

DO $$
BEGIN
  IF (SELECT count(*) FROM public.vales_salida WHERE tipo = 'consumo_personal') <> 1 THEN
    RAISE EXCEPTION 'consumo_personal must be an accepted salida type';
  END IF;

  BEGIN
    INSERT INTO public.vales_salida (tipo) VALUES ('valor_invalido');
    RAISE EXCEPTION 'unexpected salida type should be rejected';
  EXCEPTION
    WHEN check_violation THEN NULL;
  END;
END;
$$;

\echo 'PASS: Almacen Casa local sale permissions, manual price, stock, FIFO, idempotency and consumo_personal contract'
