BEGIN;

-- A retroactively extended Jornada can be sealed at an earlier operational
-- cutoff. Exact-line inbound transfers received by the assigned responsible
-- after that cutoff, but still inside the scheduled period, are intentionally
-- attributed through the audited owner workflow. Until those lines are linked,
-- settlement must not present the resulting inventory delta as completed sales.
-- This patch never inserts links, moves stock, or changes approved cash.

DO $patch_pending_in_period_transfer_guard$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
BEGIN
  SELECT pg_get_functiondef(
    'public.bc7_liquidacion_inventario_jornada(uuid)'::regprocedure
  ) INTO v_definition;

  v_old := $old$  v_pending_post integer:=0;$old$;
  v_new := $new$  v_pending_post integer:=0;
  v_pending_period_transfers integer:=0;$new$;
  IF position(v_old IN v_definition)=0 OR
     length(v_definition)-length(replace(v_definition,v_old,''))<>length(v_old) THEN
    RAISE EXCEPTION 'Unexpected Jornada liquidation pending-post declaration; migration stopped safely.';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old := $old$  v_rate:=v_p.salario_porcentaje;$old$;
  v_new := $new$  -- Match the exact audited inbound-line queue. Do not count transfers
  -- after the scheduled period, transfers received by somebody else, or lines
  -- already attributed to this or another Jornada.
  SELECT count(*)::integer INTO v_pending_period_transfers
  FROM public.transferencias t
  JOIN public.transferencias_lineas tl ON tl.transferencia_id=t.id
  WHERE t.almacen_destino_id=v_s.almacen_id
    AND lower(t.estado)='completada'
    AND t.fecha<=now()
    AND v_s.estado='CERRADA_OPERATIVAMENTE'
    AND v_s.corte_operativo_at IS NOT NULL
    AND t.fecha>v_s.corte_operativo_at
    AND t.fecha>v_start_at
    AND t.fecha <= (
      (coalesce(v_p.fecha_fin,v_p.fecha)::timestamp+v_p.hora_fin_prevista)
      AT TIME ZONE coalesce(nullif(v_p.zona_horaria,''),'America/Havana')
    )
    AND t.recibido_por IS NOT DISTINCT FROM v_p.responsable_id
    AND NOT EXISTS(
      SELECT 1
      FROM public.turno_jornada_entradas_lineas_vinculadas linked_line
      WHERE linked_line.transferencia_linea_id=tl.id
    );

  v_rate:=v_p.salario_porcentaje;$new$;
  IF position(v_old IN v_definition)=0 OR
     length(v_definition)-length(replace(v_definition,v_old,''))<>length(v_old) THEN
    RAISE EXCEPTION 'Unexpected Jornada liquidation rate boundary; migration stopped safely.';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old := $old$  IF v_pending_post>0 THEN$old$;
  v_new := $new$  IF v_pending_post>0 OR v_pending_period_transfers>0 THEN$new$;
  IF position(v_old IN v_definition)=0 OR
     length(v_definition)-length(replace(v_definition,v_old,''))<>length(v_old) THEN
    RAISE EXCEPTION 'Unexpected Jornada provisional settlement guard; migration stopped safely.';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old := $old$    AND v_pending_post=0
    AND v_cash_received IS NOT NULL;$old$;
  v_new := $new$    AND v_pending_post=0
    AND v_pending_period_transfers=0
    AND v_cash_received IS NOT NULL;$new$;
  IF position(v_old IN v_definition)=0 OR
     length(v_definition)-length(replace(v_definition,v_old,''))<>length(v_old) THEN
    RAISE EXCEPTION 'Unexpected Jornada calculability contract; migration stopped safely.';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old := $old$    'movimientos_posteriores_pendientes',v_pending_post,$old$;
  v_new := $new$    'movimientos_posteriores_pendientes',v_pending_post,
    'entradas_transferencia_periodo_pendientes',v_pending_period_transfers,$new$;
  IF position(v_old IN v_definition)=0 OR
     length(v_definition)-length(replace(v_definition,v_old,''))<>length(v_old) THEN
    RAISE EXCEPTION 'Unexpected Jornada liquidation diagnostics output; migration stopped safely.';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old := $old$      'ajustes',v_pending_adjustments,'movimientos_posteriores_corte',v_pending_post,$old$;
  v_new := $new$      'ajustes',v_pending_adjustments,'movimientos_posteriores_corte',v_pending_post,
      'transferencias_entrada_periodo',v_pending_period_transfers,$new$;
  IF position(v_old IN v_definition)=0 OR
     length(v_definition)-length(replace(v_definition,v_old,''))<>length(v_old) THEN
    RAISE EXCEPTION 'Unexpected Jornada pending summary output; migration stopped safely.';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  EXECUTE v_definition;
END;
$patch_pending_in_period_transfer_guard$;

COMMIT;
