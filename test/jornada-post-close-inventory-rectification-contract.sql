-- PostgreSQL 17 disposable contract: closed-session inventory rectifications are
-- append-only, source-bound, idempotent and applied only to Jornada calculations.

-- The production payroll-on-close trigger reads the currency field; this minimal
-- fixture keeps its shape compatible with the live schema.
ALTER TABLE public.turno_descuentos ADD COLUMN IF NOT EXISTS moneda text NOT NULL DEFAULT 'CUP';
DO $post_close_inventory_rectification$
DECLARE
  v_owner uuid:='20000000-0000-0000-0000-000000000001';
  v_sesion uuid:='91000000-0000-0000-0000-000000000021';
  v_turno uuid:='90000000-0000-0000-0000-000000000021';
  v_pan uuid:='31000000-0000-0000-0000-000000000001';
  v_linked uuid:='31000000-0000-0000-0000-000000000003';
  v_transfer_line uuid:='98300000-0000-0000-0000-000000000006';
  v_cut uuid;
  v_key uuid:='a4b0dfb8-14ca-4a9f-9f2a-a141e25d9a01';
  v_result jsonb;
  v_retry jsonb;
  v_liq jsonb;
  v_line jsonb;
  v_stock_before numeric;
  v_stock_after numeric;
  v_transfer_qty numeric;
  v_error boolean:=false;
BEGIN
  PERFORM set_config('request.jwt.claim.sub',v_owner::text,false);
  PERFORM set_config('test.bc_admin','true',false);

  SELECT cantidad INTO v_stock_before
  FROM public.stock
  WHERE almacen_id='10000000-0000-0000-0000-000000000009'
    AND producto_id=v_pan;
  IF v_stock_before<>321 THEN
    RAISE EXCEPTION 'Fixture stock baseline expected 321, got %.',v_stock_before;
  END IF;

  -- Original initial cut has Pan only; the exact linked transfer line adds the late SKU.
  INSERT INTO public.turno_jornada_inventario_cortes(
    turno_sesion_id,tipo,estado,creado_por,confirmado_por,observacion
  ) VALUES (
    v_sesion,'FINAL','CONFIRMADO',v_owner,v_owner,
    'Final snapshot for post-close rectification contract.'
  ) RETURNING id INTO v_cut;

  INSERT INTO public.turno_jornada_inventario_lineas(
    corte_id,producto_id,cantidad_contada,stock_sistema
  ) VALUES
    (v_cut,v_pan,16,321),
    (v_cut,v_linked,12,0);

  UPDATE public.turno_sesiones SET estado='COMPLETADA' WHERE id=v_sesion;
  -- This contract tests the post-close correction surface, not payroll snapshot creation.
  -- Payroll-on-close has a separate contract; disable user triggers only around this
  -- synthetic terminal-state fixture update so its schema cannot mask this test.
  EXECUTE 'ALTER TABLE public.turnos DISABLE TRIGGER USER';
  UPDATE public.turnos SET estado='CERRADO',estado_maestro='CERRADO' WHERE id=v_turno;
  EXECUTE 'ALTER TABLE public.turnos ENABLE TRIGGER USER';

  v_result:=public.bc7_registrar_rectificacion_inventario_post_cierre_jornada(
    v_sesion,
    jsonb_build_array(
      jsonb_build_object(
        'tipo','INVENTARIO_INICIAL',
        'producto_id',v_linked,
        'cantidad_original',0,
        'cantidad_corregida',8
      ),
      jsonb_build_object(
        'tipo','TRANSFERENCIA_ENTRADA',
        'producto_id',v_linked,
        'transferencia_linea_id',v_transfer_line,
        'cantidad_original',5,
        'cantidad_corregida',4
      )
    ),
    'Rectificación post-cierre respaldada por el libro Excel: inventario inicial del SKU 8 unidades; de la línea exacta de transferencia recibida, 4 unidades corresponden a esta Jornada. Se conservan sin editar el corte, la transferencia y las existencias globales.',
    'Fixture Noviembre-28-29-Adriana.xlsx · INV',
    repeat('a',64),
    v_key
  );

  IF v_result->>'ok'<>'true'
     OR jsonb_array_length(v_result->'rectificaciones')<>2
     OR coalesce((v_result->>'stock_global_modificado')::boolean,true)
     OR coalesce((v_result->>'cortes_originales_modificados')::boolean,true)
     OR coalesce((v_result->>'transferencias_originales_modificadas')::boolean,true) THEN
    RAISE EXCEPTION 'FAIL: post-close correction did not return an append-only source-preserving result: %',v_result;
  END IF;

  -- Source artifacts remain unchanged.
  SELECT cantidad INTO v_transfer_qty FROM public.transferencias_lineas WHERE id=v_transfer_line;
  IF v_transfer_qty<>5 THEN
    RAISE EXCEPTION 'FAIL: original transfer line was changed: %',v_transfer_qty;
  END IF;
  IF EXISTS(
    SELECT 1 FROM public.turno_jornada_inventario_lineas l
    JOIN public.turno_jornada_inventario_cortes c ON c.id=l.corte_id
    WHERE c.turno_sesion_id=v_sesion AND c.tipo='INICIAL' AND l.producto_id=v_linked
  ) THEN
    RAISE EXCEPTION 'FAIL: original initial inventory cut was mutated to add the missing product.';
  END IF;

  -- The production liquidation must now show the corrected initial/entry values.
  v_liq:=public.bc7_liquidacion_inventario_jornada(v_sesion);
  SELECT x.value INTO v_line
  FROM jsonb_array_elements(coalesce(v_liq->'lineas','[]'::jsonb)) x(value)
  WHERE x.value->>'producto_id'=v_linked::text;
  IF v_line IS NULL
     OR (v_line->>'inventario_inicial')::numeric<>8
     OR (v_line->>'transferencias_entrada')::numeric<>4
     OR (v_line->>'inventario_final')::numeric<>12
     OR (v_line->>'unidades_vendidas')::numeric<>0 THEN
    RAISE EXCEPTION 'FAIL: corrected post-close ledger should be 8 + 4 - 12 = 0 sold; got %',v_line;
  END IF;

  -- This SKU has a separate, exact post-period ADMIN link for 3 units.
  -- The unlinked 8-unit sibling from the in-period transfer must not be added:
  -- expected inbound is 3, not 11 (and not zero, because the Admin line is valid).
  SELECT x.value INTO v_line
  FROM jsonb_array_elements(coalesce(v_liq->'lineas','[]'::jsonb)) x(value)
  WHERE x.value->>'producto_id'='31000000-0000-0000-0000-000000000004';
  IF v_line IS NULL
     OR coalesce((v_line->>'transferencias_entrada')::numeric,0)<>3
     OR coalesce((v_line->>'unidades_vendidas')::numeric,0)<>3 THEN
    RAISE EXCEPTION 'FAIL: only the exact 3-unit post-period ADMIN line should remain; the unlinked 8-unit sibling must stay excluded: %',v_line;
  END IF;

  SELECT cantidad INTO v_stock_after
  FROM public.stock
  WHERE almacen_id='10000000-0000-0000-0000-000000000009'
    AND producto_id=v_pan;
  IF v_stock_after IS DISTINCT FROM v_stock_before THEN
    RAISE EXCEPTION 'FAIL: post-close correction mutated global stock (% -> %).',v_stock_before,v_stock_after;
  END IF;

  -- An exact retry must be idempotent and must not create another version.
  v_retry:=public.bc7_registrar_rectificacion_inventario_post_cierre_jornada(
    v_sesion,
    jsonb_build_array(
      jsonb_build_object('tipo','INVENTARIO_INICIAL','producto_id',v_linked,'cantidad_original',0,'cantidad_corregida',8),
      jsonb_build_object('tipo','TRANSFERENCIA_ENTRADA','producto_id',v_linked,
        'transferencia_linea_id',v_transfer_line,'cantidad_original',5,'cantidad_corregida',4)
    ),
    'Rectificación post-cierre respaldada por el libro Excel: inventario inicial del SKU 8 unidades; de la línea exacta de transferencia recibida, 4 unidades corresponden a esta Jornada. Se conservan sin editar el corte, la transferencia y las existencias globales.',
    'Fixture Noviembre-28-29-Adriana.xlsx · INV',
    repeat('a',64),v_key
  );
  IF coalesce((v_retry->>'idempotente')::boolean,false) IS NOT TRUE
     OR (SELECT count(*) FROM public.turno_jornada_rectificaciones_inventario_post_cierre
         WHERE idempotency_key=v_key)<>2 THEN
    RAISE EXCEPTION 'FAIL: exact retry duplicated post-close corrections.';
  END IF;

  -- The append-only ledger cannot be edited or deleted.
  v_error:=false;
  BEGIN
    UPDATE public.turno_jornada_rectificaciones_inventario_post_cierre
    SET cantidad_corregida=7 WHERE idempotency_key=v_key AND tipo='INVENTARIO_INICIAL';
  EXCEPTION WHEN insufficient_privilege THEN v_error:=true;
  END;
  IF NOT v_error THEN
    RAISE EXCEPTION 'FAIL: post-close inventory rectification row was mutable.';
  END IF;

  IF has_function_privilege('anon',
      'public.bc7_registrar_rectificacion_inventario_post_cierre_jornada(uuid,jsonb,text,text,text,uuid)','EXECUTE')
     OR NOT has_function_privilege('authenticated',
      'public.bc7_registrar_rectificacion_inventario_post_cierre_jornada(uuid,jsonb,text,text,text,uuid)','EXECUTE') THEN
    RAISE EXCEPTION 'FAIL: post-close correction RPC ACL must be authenticated-only.';
  END IF;

  RAISE NOTICE 'PASS: post-close inventory corrections are exact-line, source-hashed, append-only, idempotent, visible in liquidation and stock-neutral.';
END
$post_close_inventory_rectification$;
