-- Forward candidate: purchase-only catalog, independent of selling formats.
CREATE TABLE private.bc_purchase_presentations(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 producto_id uuid NOT NULL REFERENCES public.productos(id),
 nombre text NOT NULL CHECK(length(btrim(nombre)) BETWEEN 1 AND 80),
 factor numeric NOT NULL CHECK(factor BETWEEN 1 AND 100000 AND factor=trunc(factor)),
 activo boolean NOT NULL DEFAULT true,
 actualizado_por uuid NOT NULL,
 actualizado_en timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX bc_purchase_presentations_name ON private.bc_purchase_presentations(producto_id,lower(btrim(nombre)));
ALTER TABLE private.bc_purchase_presentations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.bc_purchase_presentations FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.bc_purchase_presentations_list(p_producto_id uuid)
RETURNS TABLE(id uuid,nombre text,factor numeric,activo boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
 IF auth.uid() IS NULL OR NOT (public.tiene_permiso('productos','crear') OR public.tiene_permiso('productos','editar')) THEN RAISE EXCEPTION 'Sin permiso' USING ERRCODE='42501'; END IF;
 RETURN QUERY SELECT p.id,p.nombre,p.factor,p.activo FROM private.bc_purchase_presentations p
 WHERE p.producto_id=p_producto_id AND (p.activo OR (public.bc_actor_is_admin() AND public.tiene_permiso('productos','editar'))) ORDER BY p.nombre,p.id;
END;$$;
CREATE FUNCTION public.bc_purchase_presentations_save(p_producto_id uuid,p_nombre text,p_factor numeric,p_activo boolean,p_id uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE v_id uuid;
BEGIN
 IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() OR NOT public.tiene_permiso('productos','editar') THEN RAISE EXCEPTION 'Solo Administración puede configurar presentaciones' USING ERRCODE='42501'; END IF;
 IF p_nombre IS NULL OR length(btrim(p_nombre)) NOT BETWEEN 1 AND 80 OR p_factor IS NULL OR p_factor NOT BETWEEN 1 AND 100000 OR p_factor<>trunc(p_factor) OR p_activo IS NULL THEN RAISE EXCEPTION 'Nombre, factor entero positivo y estado requeridos'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.productos p WHERE p.id=p_producto_id AND (NOT p.inventario_mixto OR p.producto_padre_id IS NOT NULL)) THEN RAISE EXCEPTION 'Selecciona un producto o variante operativa'; END IF;
 IF p_id IS NULL THEN
 INSERT INTO private.bc_purchase_presentations(producto_id,nombre,factor,activo,actualizado_por) VALUES(p_producto_id,btrim(p_nombre),p_factor,p_activo,auth.uid())
 ON CONFLICT(producto_id,lower(btrim(nombre))) DO UPDATE SET factor=excluded.factor,activo=excluded.activo,actualizado_por=excluded.actualizado_por,actualizado_en=now()
 RETURNING id INTO v_id;
 ELSE
 UPDATE private.bc_purchase_presentations SET nombre=btrim(p_nombre),factor=p_factor,activo=p_activo,actualizado_por=auth.uid(),actualizado_en=now()
 WHERE id=p_id AND producto_id=p_producto_id RETURNING id INTO v_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Presentación no encontrada'; END IF;
 END IF;
 RETURN v_id;
END;$$;
CREATE FUNCTION public.bc_registrar_compra_catalogo(p_almacen_id uuid,p_proveedor text,p_fecha timestamptz,p_lineas jsonb,p_idempotency_key uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE v_line jsonb;v_row private.bc_purchase_presentations;v_lines jsonb:='[]';v_id uuid;v_key uuid;v_prior uuid;
BEGIN
 IF auth.uid() IS NULL OR NOT public.tiene_permiso('productos','crear') THEN RAISE EXCEPTION 'Sin permiso para comprar' USING ERRCODE='42501'; END IF;
 IF p_idempotency_key IS NULL OR jsonb_typeof(p_lineas) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lineas)=0 THEN RAISE EXCEPTION 'Compra inválida'; END IF;
 -- Serialize retries before reading a potentially changed catalog. Separate idempotency
 -- namespace for the original requested IDs and expected values.
 v_prior:=private.reclamar_idempotencia(p_idempotency_key,auth.uid(),'bc_registrar_compra_catalogo',jsonb_build_object('almacen',p_almacen_id,'proveedor',p_proveedor,'fecha',p_fecha,'lineas',p_lineas));
 IF v_prior IS NOT NULL THEN RETURN v_prior; END IF;
 -- Derive a stable separate UUID for the underlying legacy operation.
 v_key:=md5('bc-purchase-catalog-v1:'||p_idempotency_key::text)::uuid;
 FOR v_line IN SELECT value FROM jsonb_array_elements(p_lineas) LOOP
  IF v_line ? 'factor_compra' OR v_line ? 'nombre_embalaje' THEN RAISE EXCEPTION 'Utiliza una presentación predefinida'; END IF;
  IF nullif(v_line->>'catalogo_id','') IS NOT NULL THEN
   SELECT * INTO v_row FROM private.bc_purchase_presentations WHERE id=(v_line->>'catalogo_id')::uuid AND producto_id=(v_line->>'producto_id')::uuid AND activo FOR SHARE;
   IF NOT FOUND OR v_row.factor IS DISTINCT FROM (v_line->>'factor_esperado')::numeric OR v_row.nombre IS DISTINCT FROM v_line->>'nombre_esperado' THEN RAISE EXCEPTION 'La presentación cambió; vuelve a abrir la compra'; END IF;
   IF nullif(v_line->>'presentacion_id','') IS NOT NULL OR nullif(v_line->>'cantidad_presentacion','') IS NOT NULL THEN RAISE EXCEPTION 'Presentaciones incompatibles'; END IF;
   v_line:= (v_line - ARRAY['catalogo_id','factor_esperado','nombre_esperado']) || jsonb_build_object('factor_compra',v_row.factor,'nombre_embalaje',v_row.nombre);
  ELSE v_line:=v_line - ARRAY['catalogo_id','factor_esperado','nombre_esperado']; END IF;
  v_lines:=v_lines||jsonb_build_array(v_line);
 END LOOP;
 v_id:=public.bc_registrar_compra_embalajes(p_almacen_id,p_proveedor,p_fecha,v_lines,v_key);
 UPDATE private.operaciones_idempotencia SET resultado_id=v_id WHERE idempotency_key=p_idempotency_key;
 RETURN v_id;
END;$$;
CREATE FUNCTION public.bc_reportes_jornadas_v2(p_desde date,p_hasta date,p_almacen_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $$
DECLARE v_report jsonb;v_days jsonb;v_jornadas jsonb;
BEGIN
 v_report:=public.bc_reportes_jornadas_cerradas(p_desde,p_hasta,p_almacen_id);
 SELECT coalesce(jsonb_agg(jsonb_build_object('fecha',d.fecha,'efectivo_aprobado',d.total) ORDER BY d.fecha),'[]'::jsonb) INTO v_days FROM (
 SELECT e.fecha,sum(e.monto_aprobado) total FROM public.turno_jornada_entregas_diarias e
 JOIN public.turno_sesiones s ON s.id=e.turno_sesion_id JOIN public.turnos t ON t.id=s.turno_id JOIN public.almacenes a ON a.id=s.almacen_id
 WHERE e.estado='APROBADA' AND e.monto_aprobado IS NOT NULL AND s.bloque='JORNADA' AND s.estado='COMPLETADA' AND t.estado='CERRADO' AND a.tipo='minorista'
 AND e.fecha BETWEEN p_desde AND p_hasta AND (p_almacen_id IS NULL OR e.almacen_id=p_almacen_id) GROUP BY e.fecha
 ) d;
 -- Never reconstruct clean profit from today's costs or an unclassified withdrawal.
 SELECT coalesce(jsonb_agg(j||jsonb_build_object('ganancia_limpia',
 CASE WHEN snap.liq->>'ganancia_limpia_estado'='COMPLETA' AND jsonb_typeof(snap.liq->'ganancia_limpia')='number' THEN (snap.liq->>'ganancia_limpia')::numeric END) ORDER BY ord),'[]'::jsonb)
 INTO v_jornadas FROM jsonb_array_elements(v_report->'jornadas') WITH ORDINALITY e(j,ord)
 JOIN public.turno_sesiones s ON s.id=(j->>'id')::uuid
 LEFT JOIN LATERAL (SELECT CASE WHEN count(DISTINCT x->'liquidacion')=1 THEN (array_agg(x->'liquidacion'))[1] END liq
 FROM public.bc_nomina_salarios n CROSS JOIN LATERAL jsonb_array_elements(
 CASE WHEN jsonb_typeof(n.snapshot->'sesiones')='array' THEN n.snapshot->'sesiones' ELSE '[]'::jsonb END) x
 WHERE n.turno_id=s.turno_id AND x->>'id'=s.id::text) snap ON true;
 RETURN v_report||jsonb_build_object('dias',v_days,'jornadas',v_jornadas);
END;$$;
REVOKE ALL ON FUNCTION public.bc_purchase_presentations_list(uuid),public.bc_purchase_presentations_save(uuid,text,numeric,boolean,uuid),public.bc_registrar_compra_catalogo(uuid,text,timestamptz,jsonb,uuid),public.bc_reportes_jornadas_v2(date,date,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc_purchase_presentations_list(uuid),public.bc_purchase_presentations_save(uuid,text,numeric,boolean,uuid),public.bc_registrar_compra_catalogo(uuid,text,timestamptz,jsonb,uuid),public.bc_reportes_jornadas_v2(date,date,uuid) TO authenticated;

-- Archived products: expose only a bounded, admin-authorized read model.
CREATE FUNCTION public.bc_inventory_archived_products()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO '' AS $$
DECLARE v_result jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT public.tiene_permiso('productos','editar') OR NOT public.bc_actor_is_admin() THEN RAISE EXCEPTION 'Sin permiso para consultar archivo' USING ERRCODE='42501'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'nombre',p.nombre,'unidad',p.unidad,'archivado_at',p.archivado_at,'motivo',p.motivo_archivo,
 'ultima_compra',CASE WHEN l.id IS NOT NULL THEN jsonb_build_object('fecha',l.fecha_compra,'costo_unitario',l.costo_unitario,'cantidad',l.cantidad_inicial,'embalaje',l.compra_embalaje,'factor',l.compra_factor,'costo_documento',l.compra_costo_documento) END,
 'historial',coalesce(h.events,'[]'::jsonb)) ORDER BY p.archivado_at DESC,p.nombre),'[]'::jsonb) INTO v_result
 FROM public.productos p
 LEFT JOIN LATERAL (SELECT x.* FROM public.lotes_compra x WHERE x.producto_id=p.id AND x.origen='compra' ORDER BY x.fecha_compra DESC,x.id DESC LIMIT 1) l ON true
 LEFT JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('accion',x.accion,'motivo',x.motivo,'fecha',x.creado_en) ORDER BY x.creado_en DESC,x.id DESC) events FROM (SELECT * FROM public.productos_archivo_historial WHERE producto_id=p.id ORDER BY creado_en DESC,id DESC LIMIT 20) x) h ON true
 WHERE p.archivado_at IS NOT NULL;
 RETURN v_result;
END;$$;
REVOKE ALL ON FUNCTION public.bc_inventory_archived_products() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc_inventory_archived_products() TO authenticated;
