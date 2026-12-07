-- Regression: verified operational handover (without reverse pointer), immutable
-- cutoff, pre-approval exact-line correction, and validated price tranches.
DO $contract$
DECLARE
 f text;
 sig text;
BEGIN
 FOREACH sig IN ARRAY ARRAY['public.bc7_jornada_productos_corte(uuid,text)','public.bc7_jornada_saldos_operativos(uuid)','public.bc7_liquidacion_inventario_jornada(uuid)'] LOOP
  f:=pg_get_functiondef(sig::regprocedure);
  IF position('receipt.estado=''ACEPTADA''' in f)=0 OR position('handover.origen_corte_id=source_cut.id' in f)=0 OR position('handover.estado=''ACEPTADA''' in f)=0 OR position('source_cut.corte_sucesora_origen_id IS NULL' in f)=0 THEN
   RAISE EXCEPTION 'Missing verified handover boundary: %',sig;
  END IF;
  IF position('allocated_line.transferencia_linea_id=tl.id' in replace(f,' ',''))=0 THEN RAISE EXCEPTION 'Missing cross-session line exclusion: %',sig; END IF;
 END LOOP;
 f:=pg_get_functiondef('public.bc7_jornada_saldos_operativos(uuid)'::regprocedure);
 IF position('handover.destino_sesion_id=p_turno_sesion_id' in f)=0 THEN RAISE EXCEPTION 'Operational balance references an unavailable record field'; END IF;
 f:=pg_get_functiondef('public.bc7_liquidacion_inventario_jornada(uuid)'::regprocedure);
 IF position('WHEN v_s.corte_operativo_at IS NOT NULL' in f)=0 OR position('abs(t.qty-(x.value->>''unidades_vendidas'')::numeric)<=0.0001' in f)=0 OR position('precio_tramos_inconsistentes' in f)=0 THEN RAISE EXCEPTION 'Sealed cutoff or canonical price tranche validation missing'; END IF;
 f:=pg_get_functiondef('public.bc7_obtener_revision_jornada(uuid)'::regprocedure);
 IF position('WHEN jt.tramos IS NOT NULL THEN nullif(x.value->>''importe_estimado'','''')::numeric' in f)=0 THEN RAISE EXCEPTION 'Owner review must use canonical tranche amount'; END IF;
 f:=pg_get_functiondef('public.bc7_registrar_rectificacion_inventario_post_cierre_jornada(uuid,jsonb,text,text,text,uuid)'::regprocedure);
 IF position('v_s.estado=''CERRADA_OPERATIVAMENTE'' AND v_turn.estado=''ABIERTO''' in f)=0 OR position('j->>''tipo''<>''TRANSFERENCIA_ENTRADA''' in f)=0 THEN RAISE EXCEPTION 'Exact-line sealed correction guard missing'; END IF;
 RAISE NOTICE 'PASS: handover, immutable operational cutoff, sealed correction, and canonical price tranche definitions.';
END
$contract$;
