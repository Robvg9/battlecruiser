-- Include in-period purchase lines in both the canonical final-count set and its UI projection.
-- Patch the latest definitions dynamically so later Jornada safeguards (e.g. linked openings) remain intact.
DO $patch_jornada_purchase_products$
DECLARE
  v_product_set text;
  v_inventory_read text;
  v_old text;
  v_new text;
  v_marker text;
  v_purchase text;
  v_old_eligibility text;
  v_new_eligibility text;
  v_old_purchase_movement text;
  v_new_purchase_movement text;
  v_timezone text:=$tz$coalesce(nullif(v_p.zona_horaria,''),'America/Havana')$tz$;
BEGIN
  v_product_set:=pg_get_functiondef(
    'public.bc7_jornada_productos_corte(uuid,text)'::regprocedure
  );

  -- The base product-set function already reads purchase lots for movement totals; detect this specific expected-set branch instead.
  IF position('AND lc.fecha_compra >= (v_p.fecha::timestamp' IN v_product_set)=0 THEN
    v_marker:=$marker$    SELECT DISTINCT coalesce(p.producto_padre_id,p.id)
    FROM public.transferencias t$marker$;
    IF position(v_marker IN v_product_set)=0 THEN
      RAISE EXCEPTION 'Purchase inventory patch: canonical transfer product-set boundary not found.';
    END IF;

    v_purchase:=$purchase$    SELECT DISTINCT coalesce(p.producto_padre_id,p.id)
    FROM public.lotes_compra lc
    JOIN public.productos p ON p.id=lc.producto_id
    JOIN public.productos root ON root.id=coalesce(p.producto_padre_id,p.id)
    WHERE lc.almacen_id=v_s.almacen_id
      AND lower(coalesce(lc.origen,'compra'))='compra'
      AND lc.fecha_compra >= (v_p.fecha::timestamp AT TIME ZONE $purchase$||v_timezone||$purchase$)
      AND lc.fecha_compra < ((coalesce(v_p.fecha_fin,v_p.fecha)+1)::timestamp AT TIME ZONE $purchase$||v_timezone||$purchase$)
      AND root.producto_padre_id IS NULL
    UNION
$purchase$;
    v_product_set:=replace(v_product_set,v_marker,v_purchase||v_marker);
    EXECUTE v_product_set;
  END IF;

  v_product_set:=pg_get_functiondef(
    'public.bc7_jornada_productos_corte(uuid,text)'::regprocedure
  );
  v_old_purchase_movement:=$purchase_movement_old$AND lc.fecha_compra>v_start_at AND lc.fecha_compra<=v_end_at$purchase_movement_old$;
  v_new_purchase_movement:=$purchase_movement_new$AND lc.fecha_compra>v_start_at AND lc.fecha_compra<=v_end_at
        AND lc.fecha_compra >= (v_p.fecha::timestamp AT TIME ZONE $purchase_movement_new$||v_timezone||$purchase_movement_new$)
        AND lc.fecha_compra < ((coalesce(v_p.fecha_fin,v_p.fecha)+1)::timestamp AT TIME ZONE $purchase_movement_new$||v_timezone||$purchase_movement_new$)$purchase_movement_new$;
  IF position(v_new_purchase_movement IN v_product_set)=0 THEN
    IF position(v_old_purchase_movement IN v_product_set)=0 THEN
      RAISE EXCEPTION 'Purchase inventory patch: movement purchase window boundary not found.';
    END IF;
    v_product_set:=replace(v_product_set,v_old_purchase_movement,v_new_purchase_movement);
    EXECUTE v_product_set;
  END IF;

  -- A purchase dated inside the programmed period is evidence that the family must be counted,
  -- even when its ledger timestamp falls before a late-recorded opening cut.
  v_product_set:=pg_get_functiondef(
    'public.bc7_jornada_productos_corte(uuid,text)'::regprocedure
  );
  v_old_eligibility:=$eligible_old$    WHERE coalesce(i.qty,0)<>0
       OR coalesce(f.qty,0)<>0
       OR m.product_id IS NOT NULL$eligible_old$;
  v_new_eligibility:=$eligible_new$    WHERE coalesce(i.qty,0)<>0
       OR coalesce(f.qty,0)<>0
       OR m.product_id IS NOT NULL
       OR EXISTS (
         SELECT 1
         FROM public.lotes_compra lc
         JOIN public.productos bought ON bought.id=lc.producto_id
         WHERE lc.almacen_id=v_s.almacen_id
           AND lower(coalesce(lc.origen,'compra'))='compra'
           AND lc.fecha_compra >= (v_p.fecha::timestamp AT TIME ZONE $eligible_new$||v_timezone||$eligible_new$)
           AND lc.fecha_compra < ((coalesce(v_p.fecha_fin,v_p.fecha)+1)::timestamp AT TIME ZONE $eligible_new$||v_timezone||$eligible_new$)
           AND coalesce(bought.producto_padre_id,bought.id)=e.producto_id
       )$eligible_new$;
  IF position(v_new_eligibility IN v_product_set)=0 THEN
    IF position(v_old_eligibility IN v_product_set)=0 THEN
      RAISE EXCEPTION 'Purchase inventory patch: final product eligibility boundary not found.';
    END IF;
    v_product_set:=replace(v_product_set,v_old_eligibility,v_new_eligibility);
    EXECUTE v_product_set;
  END IF;

  v_inventory_read:=pg_get_functiondef(
    'public.bc7_obtener_inventario_jornada(uuid)'::regprocedure
  );
  v_old:=$read_old$        AND EXISTS (
          SELECT 1
          FROM public.bc7_jornada_productos_corte(
            v_s.id,
            CASE WHEN EXISTS (
              SELECT 1 FROM public.turno_jornada_inventario_cortes initial_cut
              WHERE initial_cut.turno_sesion_id=v_s.id AND initial_cut.tipo='INICIAL'
            ) THEN 'FINAL' ELSE 'INICIAL' END
          ) expected
          WHERE expected.producto_id=p.id
        )$read_old$;
  IF position(v_old IN v_inventory_read)=0 THEN
    v_new:=$read_new$        AND (
          EXISTS (
            SELECT 1
            FROM public.bc7_jornada_productos_corte(
              v_s.id,
              CASE WHEN EXISTS (
                SELECT 1 FROM public.turno_jornada_inventario_cortes initial_cut
                WHERE initial_cut.turno_sesion_id=v_s.id AND initial_cut.tipo='INICIAL'
              ) THEN 'FINAL' ELSE 'INICIAL' END
            ) expected
            WHERE expected.producto_id=p.id
          )
          OR EXISTS (
            SELECT 1
            FROM public.lotes_compra lc
            JOIN public.productos bought ON bought.id=lc.producto_id
            WHERE lc.almacen_id=v_s.almacen_id
              AND lower(coalesce(lc.origen,'compra'))='compra'
              AND lc.fecha_compra >= (v_p.fecha::timestamp AT TIME ZONE $read_new$||v_timezone||$read_new$)
              AND lc.fecha_compra < ((coalesce(v_p.fecha_fin,v_p.fecha)+1)::timestamp AT TIME ZONE $read_new$||v_timezone||$read_new$)
              AND coalesce(bought.producto_padre_id,bought.id)=p.id
          )
        )$read_new$;
    v_old:=$read_old$        AND EXISTS (
          SELECT 1
          FROM public.bc7_jornada_productos_corte(
            v_s.id,
            CASE WHEN EXISTS (
              SELECT 1 FROM public.turno_jornada_inventario_cortes initial_cut
              WHERE initial_cut.turno_sesion_id=v_s.id AND initial_cut.tipo='INICIAL'
            ) THEN 'FINAL' ELSE 'INICIAL' END
          ) expected
          WHERE expected.producto_id=p.id
        )$read_old$;
  END IF;

  IF position(v_new IN v_inventory_read)=0 THEN
    IF position(v_old IN v_inventory_read)=0 THEN
      RAISE EXCEPTION 'Purchase inventory patch: canonical UI product projection boundary not found.';
    END IF;
    v_inventory_read:=replace(v_inventory_read,v_old,v_new);
    EXECUTE v_inventory_read;
  END IF;
END
$patch_jornada_purchase_products$;

REVOKE ALL ON FUNCTION public.bc7_jornada_productos_corte(uuid,text) FROM PUBLIC,anon,authenticated;
