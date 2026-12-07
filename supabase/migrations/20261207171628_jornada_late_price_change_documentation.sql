CREATE OR REPLACE FUNCTION public.bc7_documentar_cambio_precio_tardio(p_turno_sesion_id uuid,p_producto_id uuid,p_precio_anterior numeric,p_precio_nuevo numeric,p_stock_contado numeric,p_ventas_anteriores numeric,p_comentario text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $late$
DECLARE s public.turno_sesiones; t public.turnos; pr public.productos; l jsonb; sold numeric; available numeric; incoming numeric; outgoing numeric; change_id uuid; note text;
BEGIN
 IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() THEN RAISE EXCEPTION 'Solo ADMIN puede documentar cambios tardíos.' USING ERRCODE='42501'; END IF;
 IF p_precio_anterior IS NULL OR p_precio_nuevo IS NULL OR p_stock_contado IS NULL OR p_ventas_anteriores IS NULL OR p_precio_anterior<0 OR p_precio_nuevo<0 OR p_precio_nuevo=p_precio_anterior OR p_stock_contado<0 OR p_ventas_anteriores<0 OR p_precio_nuevo<>round(p_precio_nuevo,2) OR p_stock_contado<>round(p_stock_contado,3) OR p_ventas_anteriores<>round(p_ventas_anteriores,3) OR length(btrim(coalesce(p_comentario,'')))<5 OR length(p_comentario)>350 THEN RAISE EXCEPTION 'Introduce precios, conteo, ventas anteriores y evidencia válidos.' USING ERRCODE='22023'; END IF;
 SELECT * INTO s FROM public.turno_sesiones WHERE id=p_turno_sesion_id AND bloque='JORNADA' FOR UPDATE;
 IF NOT FOUND OR s.estado NOT IN ('COMPLETADA','CERRADA_OPERATIVAMENTE') OR s.corte_operativo_at IS NULL THEN RAISE EXCEPTION 'La Jornada debe estar sellada y en revisión.' USING ERRCODE='23514'; END IF;
 SELECT * INTO t FROM public.turnos WHERE id=s.turno_id FOR UPDATE;
 IF NOT FOUND OR t.estado<>'ABIERTO' OR coalesce(t.estado_maestro,t.estado) IN ('CERRADO','CANCELADO') THEN RAISE EXCEPTION 'Liquidación congelada.' USING ERRCODE='23514'; END IF;
 SELECT * INTO pr FROM public.productos WHERE id=p_producto_id FOR UPDATE;
 IF NOT FOUND OR pr.precio_normal IS DISTINCT FROM p_precio_anterior THEN RAISE EXCEPTION 'El catálogo no coincide con el precio anterior; revisa cambios posteriores antes de continuar.' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM public.turno_jornada_cambios_precio c WHERE c.turno_sesion_id=s.id AND c.producto_id=pr.id AND c.estado<>'CANCELADO') OR EXISTS(SELECT 1 FROM public.turno_jornada_precio_tramos tr WHERE tr.turno_sesion_id=s.id AND tr.producto_id=pr.id AND tr.vigente) THEN RAISE EXCEPTION 'Ya existen cambios o tramos para este producto; revisa el historial para evitar duplicados.' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT 1 FROM public.productos_valores_historial h WHERE h.producto_id=pr.id AND h.effective_at>s.corte_operativo_at AND h.precio_venta_unitario IS DISTINCT FROM p_precio_anterior) THEN RAISE EXCEPTION 'Hay un precio posterior distinto; no se sobrescribe.' USING ERRCODE='23514'; END IF;
 SELECT x INTO l FROM jsonb_array_elements(public.bc7_liquidacion_inventario_jornada(s.id)->'lineas') x WHERE x->>'producto_id'=pr.id::text;
 sold:=(l->>'unidades_vendidas')::numeric;
 available:=(l->>'inventario_inicial')::numeric;
 incoming:=coalesce((l->>'transferencias_entrada')::numeric,0)+coalesce((l->>'compras')::numeric,0)+coalesce((l->>'reinversiones_entrada')::numeric,0);
 outgoing:=coalesce((l->>'transferencias_salida')::numeric,0)+coalesce((l->>'vales_salida')::numeric,0)+coalesce((l->>'mermas_aprobadas')::numeric,0)+coalesce((l->>'bajas_aprobadas')::numeric,0);
 IF sold IS NULL OR sold<0 OR p_ventas_anteriores>sold OR (l->>'precio_unitario')::numeric IS DISTINCT FROM p_precio_anterior OR p_stock_contado+p_ventas_anteriores<available-outgoing OR p_stock_contado+p_ventas_anteriores>available+incoming THEN RAISE EXCEPTION 'El seguimiento no cuadra con ventas y movimientos de la jornada.' USING ERRCODE='23514'; END IF;
 note:='Registro tardío por ADMIN; saldo previo reconstruido; hora física no determinada. '||btrim(p_comentario);
 INSERT INTO public.turno_jornada_cambios_precio(turno_sesion_id,almacen_id,producto_id,precio_anterior,precio_nuevo,estado,stock_sistema,stock_contado,unidades_vendidas_precio_anterior,comentario,creado_por,confirmado_por,confirmado_en)
 VALUES(s.id,s.almacen_id,pr.id,p_precio_anterior,p_precio_nuevo,'APLICADO',p_stock_contado+p_ventas_anteriores,p_stock_contado,p_ventas_anteriores,note,auth.uid(),auth.uid(),now()) RETURNING id INTO change_id;
 PERFORM set_config('app.bc_product_values_source','JORNADA_CORRECTION',true);
 PERFORM set_config('app.bc_product_values_session_id',s.id::text,true);
 PERFORM set_config('app.bc_product_values_comment',note,true);
 UPDATE public.productos SET precio_normal=p_precio_nuevo WHERE id=pr.id;
 INSERT INTO public.productos_valores_historial(producto_id,precio_venta_unitario,costo_unitario,effective_at,origen,turno_sesion_id,comentario,creado_por) VALUES(pr.id,p_precio_nuevo,pr.costo_unitario_referencia,s.corte_operativo_at,'JORNADA_CORRECTION',s.id,note,auth.uid());
 INSERT INTO public.turno_jornada_eventos(almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues) VALUES(s.almacen_id,s.jornada_programacion_id,auth.uid(),'PRECIO_TARDIO_DOCUMENTADO',note,jsonb_build_object('producto_id',pr.id,'precio_anterior',p_precio_anterior),jsonb_build_object('cambio_id',change_id,'stock_contado',p_stock_contado,'precio_nuevo',p_precio_nuevo,'ventas_anteriores',p_ventas_anteriores,'ventas_nuevas',sold-p_ventas_anteriores,'hora_fisica_conocida',false));
 RETURN jsonb_build_object('ok',true,'id',change_id,'ventas_anteriores',p_ventas_anteriores,'ventas_nuevas',sold-p_ventas_anteriores);
END $late$;
REVOKE ALL ON FUNCTION public.bc7_documentar_cambio_precio_tardio(uuid,uuid,numeric,numeric,numeric,numeric,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_documentar_cambio_precio_tardio(uuid,uuid,numeric,numeric,numeric,numeric,text) TO authenticated;
