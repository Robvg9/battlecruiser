-- Keep the sealed cut immutable across approval and use validated historical tranches in all settlement readers.
DO $patch$
DECLARE
 d text;
 old_cut constant text := 'WHEN v_s.estado=''CERRADA_OPERATIVAMENTE'' AND v_s.corte_operativo_at IS NOT NULL';
 marker constant text := '  -- Do not present provisional sales or salary as if the missing final stock were zero.';
 price_patch constant text := $prices$
  -- Explicit historical price tranches are the canonical amounts in every reader.
  IF EXISTS(SELECT 1 FROM public.turno_jornada_precio_tramos t WHERE t.turno_sesion_id=v_s.id AND t.vigente) THEN
    WITH tranche AS (
      SELECT t.producto_id,sum(t.cantidad) qty,round(sum(t.cantidad*t.precio_unitario),2) amount,
        jsonb_agg(jsonb_build_object('cantidad',t.cantidad,'precio_unitario',t.precio_unitario) ORDER BY t.precio_unitario,t.id) details
      FROM public.turno_jornada_precio_tramos t WHERE t.turno_sesion_id=v_s.id AND t.vigente GROUP BY t.producto_id
    ), priced AS (
      SELECT x.value line, t.producto_id,t.details,t.qty,
        (x.value->>'unidades_vendidas')::numeric sold,
        CASE WHEN t.producto_id IS NULL THEN nullif(x.value->>'importe_estimado','')::numeric
          WHEN abs(t.qty-(x.value->>'unidades_vendidas')::numeric)<=0.0001 AND t.qty>0 THEN t.amount
          ELSE NULL END amount
      FROM jsonb_array_elements(v_lines) x(value) LEFT JOIN tranche t ON t.producto_id=(x.value->>'producto_id')::uuid
    )
    SELECT coalesce(jsonb_agg(line || CASE WHEN producto_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
        'precio_unitario',CASE WHEN amount IS NOT NULL THEN round(amount/nullif(qty,0),4) ELSE NULL END,
        'estado_precio','PRECIOS_POR_TRAMOS','precio_tramos',details,'precio_tramos_inconsistentes',amount IS NULL,
        'importe_estimado',amount) END ORDER BY line->>'nombre'),'[]'::jsonb),
      count(*),count(*) FILTER(WHERE sold>=0 AND (amount IS NOT NULL OR (sold=0 AND producto_id IS NULL))),
      count(*) FILTER(WHERE sold<0),count(*) FILTER(WHERE (sold>0 OR producto_id IS NOT NULL) AND amount IS NULL),
      coalesce(sum(sold),0),CASE WHEN count(*) FILTER(WHERE sold<0 OR ((sold>0 OR producto_id IS NOT NULL) AND amount IS NULL))>0 THEN NULL ELSE round(coalesce(sum(amount),0),2) END
    INTO v_lines,v_total_lines,v_priced_lines,v_negative_lines,v_missing_price_sold,v_total_units,v_sales_total FROM priced;
  END IF;

$prices$;
BEGIN
 d:=pg_get_functiondef('public.bc7_jornada_saldos_operativos(uuid)'::regprocedure);
 IF position('handover.destino_sesion_id=v_initial.turno_sesion_id' in d)=0 THEN RAISE EXCEPTION 'balance patch not found'; END IF;
 EXECUTE replace(d,'handover.destino_sesion_id=v_initial.turno_sesion_id','handover.destino_sesion_id=p_turno_sesion_id');
 d:=pg_get_functiondef('public.bc7_liquidacion_inventario_jornada(uuid)'::regprocedure);
 IF position(marker in d)=0 OR position(old_cut in d)=0 THEN RAISE EXCEPTION 'settlement patch not found'; END IF;
 d:=replace(d,old_cut,'WHEN v_s.corte_operativo_at IS NOT NULL');
 d:=replace(d,marker,price_patch||marker);
 EXECUTE d;
 d:=pg_get_functiondef('public.bc7_obtener_revision_jornada(uuid)'::regprocedure);
 IF position('WHEN jt.importe IS NOT NULL THEN jt.importe' in d)=0 THEN RAISE EXCEPTION 'review patch not found'; END IF;
 d:=replace(d,'WHEN jt.importe IS NOT NULL THEN jt.importe','WHEN jt.tramos IS NOT NULL THEN nullif(x.value->>''importe_estimado'','''')::numeric');
 d:=replace(d,'AND v_adjusted_negative=0','AND v_adjusted_negative=0 AND coalesce((v_liq->>''familias_sin_precio'')::integer,0)=0');
 EXECUTE d;
 d:=pg_get_functiondef('public.bc7_registrar_rectificacion_inventario_post_cierre_jornada(uuid,jsonb,text,text,text,uuid)'::regprocedure);
 IF position('IF NOT FOUND OR v_s.estado<>''COMPLETADA'' THEN' in d)=0 OR position('IF NOT FOUND OR coalesce(v_turn.estado_maestro,v_turn.estado)<>''CERRADO'' THEN' in d)=0 THEN RAISE EXCEPTION 'rectification patch not found'; END IF;
 d:=replace(d,'IF NOT FOUND OR v_s.estado<>''COMPLETADA'' THEN','IF NOT FOUND OR v_s.estado NOT IN (''COMPLETADA'',''CERRADA_OPERATIVAMENTE'') THEN');
 d:=replace(d,'IF NOT FOUND OR coalesce(v_turn.estado_maestro,v_turn.estado)<>''CERRADO'' THEN',$guard$IF NOT FOUND OR NOT (
   (v_s.estado='COMPLETADA' AND coalesce(v_turn.estado_maestro,v_turn.estado)='CERRADO')
   OR (v_s.estado='CERRADA_OPERATIVAMENTE' AND v_turn.estado='ABIERTO'
     AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_rectificaciones) j WHERE j->>'tipo'<>'TRANSFERENCIA_ENTRADA'))
 ) THEN$guard$);
 EXECUTE d;
END
$patch$;
