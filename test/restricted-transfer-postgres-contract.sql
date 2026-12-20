\set ON_ERROR_STOP on

DO $$
DECLARE
  v_flag boolean;
BEGIN
  SELECT restringida_por_edad INTO v_flag
  FROM public.categorias
  WHERE id = '00000000-0000-0000-0000-000000000001';
  IF v_flag IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Restricted category was not tagged by migration';
  END IF;

  SELECT restringida_por_edad INTO v_flag
  FROM public.productos
  WHERE id = '00000000-0000-0000-0000-000000000011';
  IF v_flag IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Product inherited restricted category flag';
  END IF;

  SELECT restringida_por_edad INTO v_flag
  FROM public.productos
  WHERE id = '00000000-0000-0000-0000-000000000012';
  IF v_flag IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Restricted product name was not tagged';
  END IF;

  SELECT restringida_por_edad INTO v_flag
  FROM public.productos
  WHERE id = '00000000-0000-0000-0000-000000000013';
  IF v_flag IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Allowed test product was incorrectly tagged';
  END IF;

  IF has_function_privilege('anon', 'public.bc_producto_restringido_para_transferencia(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Internal classification helper must not be executable by anon';
  END IF;
  IF has_function_privilege('authenticated', 'public.bc_guard_transferencia_producto_restringido()', 'EXECUTE') THEN
    RAISE EXCEPTION 'Trigger function must not be directly executable by authenticated';
  END IF;
END
$$;

-- A permitted product remains transferable.
INSERT INTO public.transferencias_lineas (id, producto_id)
VALUES (1, '00000000-0000-0000-0000-000000000013');

-- The database trigger rejects a restricted product, even if inserted directly.
DO $$
BEGIN
  BEGIN
    INSERT INTO public.transferencias_lineas (id, producto_id)
    VALUES (2, '00000000-0000-0000-0000-000000000011');
    RAISE EXCEPTION 'Restricted product was accepted by transfer-line trigger'
      USING ERRCODE = 'P0001';
  EXCEPTION
    WHEN SQLSTATE '42501' THEN
      NULL;
  END;
END
$$;

-- The category flag remains sticky after a rename; the product flag survives reassignment.
UPDATE public.categorias
SET nombre = 'Categoria renombrada'
WHERE id = '00000000-0000-0000-0000-000000000001';

UPDATE public.productos
SET categoria_id = '00000000-0000-0000-0000-000000000002'
WHERE id = '00000000-0000-0000-0000-000000000011';

DO $$
DECLARE
  v_flag boolean;
BEGIN
  SELECT restringida_por_edad INTO v_flag
  FROM public.categorias
  WHERE id = '00000000-0000-0000-0000-000000000001';
  IF v_flag IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Category restriction flag was cleared by rename';
  END IF;

  SELECT restringida_por_edad INTO v_flag
  FROM public.productos
  WHERE id = '00000000-0000-0000-0000-000000000011';
  IF v_flag IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Product restriction flag was cleared by category reassignment';
  END IF;
END
$$;

DO $$
BEGIN
  BEGIN
    INSERT INTO public.transferencias_lineas (id, producto_id)
    VALUES (3, '00000000-0000-0000-0000-000000000011');
    RAISE EXCEPTION 'Renamed/reassigned restricted product was accepted'
      USING ERRCODE = 'P0001';
  EXCEPTION
    WHEN SQLSTATE '42501' THEN
      NULL;
  END;

  BEGIN
    INSERT INTO public.transferencias_lineas (id, producto_id)
    VALUES (4, '00000000-0000-0000-0000-000000000012');
    RAISE EXCEPTION 'Product-name restriction was not enforced'
      USING ERRCODE = 'P0001';
  EXCEPTION
    WHEN SQLSTATE '42501' THEN
      NULL;
  END;

  BEGIN
    UPDATE public.transferencias_lineas
    SET producto_id = '00000000-0000-0000-0000-000000000012'
    WHERE id = 1;
    RAISE EXCEPTION 'Transfer-line update bypassed the restriction trigger'
      USING ERRCODE = 'P0001';
  EXCEPTION
    WHEN SQLSTATE '42501' THEN
      NULL;
  END;
END
$$;

SELECT 'restricted-transfer-postgres-contract=PASS' AS result;
