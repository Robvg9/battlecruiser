-- BattleCruiser source candidate; NOT applied. Test in a source DEV instance.
-- Same transaction for both existing authorized projections. Refuse to claim
-- complete coverage if PostgREST did not honor the requested isolation level.
CREATE OR REPLACE FUNCTION public.sl11_inventory_snapshot_v1(p_almacen_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path=pg_catalog
SET default_transaction_isolation='repeatable read'
AS $$
DECLARE ordinary jsonb; mixed jsonb;
BEGIN
 IF auth.uid() IS NULL OR p_almacen_id IS NULL OR NOT public.tiene_permiso('reportes','ver') OR NOT public.bc_actor_is_admin() THEN RAISE EXCEPTION 'scope_unavailable' USING ERRCODE='42501';END IF;
 IF current_setting('transaction_isolation') NOT IN('repeatable read','serializable') THEN RAISE EXCEPTION 'snapshot_isolation_unavailable' USING ERRCODE='55000';END IF;
 IF NOT EXISTS(SELECT 1 FROM public.almacenes WHERE id=p_almacen_id AND activo) THEN RAISE EXCEPTION 'scope_unavailable' USING ERRCODE='42501';END IF;
 SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.producto_id),'[]'::jsonb) INTO ordinary FROM public.inventario_enriquecido(p_almacen_id) r;
 SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.producto_id),'[]'::jsonb) INTO mixed FROM public.inventario_mixto_enriquecido(p_almacen_id) r;
 IF jsonb_array_length(ordinary)>=1000 OR jsonb_array_length(mixed)>=1000 THEN RAISE EXCEPTION 'snapshot_limit' USING ERRCODE='54000';END IF;
 RETURN jsonb_build_object('warehouseId',p_almacen_id,'complete',true,'ordinary',ordinary,'mixed',mixed);
END $$;
REVOKE ALL ON FUNCTION public.sl11_inventory_snapshot_v1(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.sl11_inventory_snapshot_v1(uuid) TO authenticated;
