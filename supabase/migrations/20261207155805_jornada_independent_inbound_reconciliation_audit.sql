CREATE OR REPLACE FUNCTION public.bc7_auditar_entradas_jornada(p_turno_sesion_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $audit$
DECLARE s public.turno_sesiones; p public.turno_jornada_programacion; j jsonb; discrepancies jsonb; start_at timestamptz; end_at timestamptz; linked_elsewhere integer; 
BEGIN
 IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() THEN RAISE EXCEPTION 'Solo ADMIN puede auditar jornadas.' USING ERRCODE='42501'; END IF;
 SELECT * INTO s FROM public.turno_sesiones WHERE id=p_turno_sesion_id AND bloque='JORNADA';
 IF NOT FOUND THEN RAISE EXCEPTION 'Jornada inexistente.' USING ERRCODE='23503'; END IF;
 SELECT * INTO p FROM public.turno_jornada_programacion WHERE id=s.jornada_programacion_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Programación inexistente.' USING ERRCODE='23503'; END IF;
 start_at:=(p.fecha+p.hora_inicio_prevista) AT TIME ZONE coalesce(nullif(p.zona_horaria,''),'America/Havana');
 end_at:=coalesce(s.corte_operativo_at,(coalesce(p.fecha_fin,p.fecha)+p.hora_fin_prevista) AT TIME ZONE coalesce(nullif(p.zona_horaria,''),'America/Havana'));
 j:=public.bc7_liquidacion_inventario_jornada(s.id);
 -- Independent source population: scheduled period and exact explicit attribution,
 -- rather than the liquidation's initial-cut timestamp. Differences are warnings,
 -- not proof of errors (e.g. late opening with a physical opening count).
 WITH inbound AS (
 SELECT coalesce(pr.producto_padre_id,pr.id) product_id,
   coalesce(rect.cantidad_corregida,tl.cantidad)::numeric qty,
   'TRANSFERENCIA'::text kind
 FROM public.transferencias t JOIN public.transferencias_lineas tl ON tl.transferencia_id=t.id
 JOIN public.productos pr ON pr.id=tl.producto_id
 LEFT JOIN LATERAL (SELECT r.cantidad_corregida FROM public.turno_jornada_rectificaciones_inventario_post_cierre r
 WHERE r.turno_sesion_id=s.id AND r.tipo='TRANSFERENCIA_ENTRADA' AND r.transferencia_linea_id=tl.id ORDER BY r.version DESC,r.creado_en DESC,r.id DESC LIMIT 1) rect ON true
 WHERE t.almacen_destino_id=s.almacen_id AND lower(t.estado)='completada'
 AND ((t.fecha>=start_at AND t.fecha<=end_at) OR EXISTS (
 SELECT 1 FROM public.turno_jornada_entradas_lineas_vinculadas l JOIN public.turno_jornada_entradas_vinculadas e ON e.id=l.entrada_vinculada_id
 WHERE l.transferencia_linea_id=tl.id AND e.turno_sesion_id=s.id))
 AND NOT EXISTS (SELECT 1 FROM public.turno_jornada_entradas_lineas_vinculadas l JOIN public.turno_jornada_entradas_vinculadas e ON e.id=l.entrada_vinculada_id WHERE l.transferencia_linea_id=tl.id AND e.turno_sesion_id<>s.id)
 UNION ALL
 SELECT coalesce(pr.producto_padre_id,pr.id),lc.cantidad_inicial::numeric,'COMPRA'
 FROM public.lotes_compra lc JOIN public.productos pr ON pr.id=lc.producto_id
 WHERE lc.almacen_id=s.almacen_id AND lower(lc.origen)='compra' AND lc.fecha_compra>=start_at AND lc.fecha_compra<=end_at
 UNION ALL
 SELECT coalesce(pr.producto_padre_id,pr.id),rl.cantidad_base::numeric,'REINVERSION'
 FROM public.reinversiones r JOIN public.reinversiones_lineas rl ON rl.reinversion_id=r.id JOIN public.productos pr ON pr.id=rl.producto_id
 WHERE r.turno_sesion_id=s.id AND r.almacen_id=s.almacen_id AND r.estado='APROBADA' AND r.fecha_revision IS NOT NULL
 ), expected AS (
 SELECT product_id,coalesce(sum(qty) FILTER(WHERE kind='TRANSFERENCIA'),0) transfers,coalesce(sum(qty) FILTER(WHERE kind='COMPRA'),0) purchases,coalesce(sum(qty) FILTER(WHERE kind='REINVERSION'),0) reinvestments FROM inbound GROUP BY product_id
 ), actual AS (
 SELECT (x->>'producto_id')::uuid product_id,coalesce((x->>'transferencias_entrada')::numeric,0) transfers,coalesce((x->>'compras')::numeric,0) purchases,coalesce((x->>'reinversiones_entrada')::numeric,0) reinvestments FROM jsonb_array_elements(coalesce(j->'lineas','[]'::jsonb)) x
 )
 SELECT coalesce(jsonb_agg(jsonb_build_object('producto_id',pr.id,'producto',pr.nombre,'transferencias_fuente',coalesce(e.transfers,0),'transferencias_motor',coalesce(a.transfers,0),'compras_fuente',coalesce(e.purchases,0),'compras_motor',coalesce(a.purchases,0),'reinversiones_fuente',coalesce(e.reinvestments,0),'reinversiones_motor',coalesce(a.reinvestments,0)) ORDER BY pr.nombre),'[]'::jsonb)
 INTO discrepancies FROM expected e FULL JOIN actual a USING(product_id) JOIN public.productos pr ON pr.id=coalesce(e.product_id,a.product_id)
 WHERE coalesce(e.transfers,0)<>coalesce(a.transfers,0) OR coalesce(e.purchases,0)<>coalesce(a.purchases,0) OR coalesce(e.reinvestments,0)<>coalesce(a.reinvestments,0);
 SELECT count(*) INTO linked_elsewhere FROM public.transferencias t JOIN public.transferencias_lineas tl ON tl.transferencia_id=t.id JOIN public.turno_jornada_entradas_lineas_vinculadas l ON l.transferencia_linea_id=tl.id JOIN public.turno_jornada_entradas_vinculadas e ON e.id=l.entrada_vinculada_id WHERE t.almacen_destino_id=s.almacen_id AND lower(t.estado)='completada' AND t.fecha>=start_at AND t.fecha<=end_at AND e.turno_sesion_id<>s.id;
 RETURN jsonb_build_object('sesion_id',s.id,'inicio_programado',start_at,'fin_operativo',end_at,'calculable',j->'calculable','lineas_diferentes',jsonb_array_length(discrepancies),'detalle',discrepancies,'lineas_periodo_atribuidas_a_otra_jornada',linked_elsewhere,'requiere_revision',jsonb_array_length(discrepancies)>0 OR linked_elsewhere>0,'modo','DIAGNOSTICO_NO_BLOQUEANTE');
END $audit$;
REVOKE ALL ON FUNCTION public.bc7_auditar_entradas_jornada(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_auditar_entradas_jornada(uuid) TO authenticated;
