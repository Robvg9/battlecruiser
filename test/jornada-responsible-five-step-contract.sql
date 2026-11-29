\set ON_ERROR_STOP on
DO $responsible_five_step_contract$
DECLARE
  v_confirm text:=pg_get_functiondef('public.bc7_confirmar_bloque_jornada(uuid,text,boolean)'::regprocedure);
  v_state text:=pg_get_functiondef('public.bc7_estado_confirmaciones_jornada(uuid)'::regprocedure);
  v_cash text:=pg_get_functiondef('public.bc5_responsable_declarar_dinero_jornada(uuid,numeric)'::regprocedure);
  v_inventory text:=pg_get_functiondef('public.bc7_responsable_registrar_inventario_final_sellado_jornada(uuid,jsonb,text,uuid)'::regprocedure);
  v_helper text:=pg_get_functiondef('public.bc7_validar_bloque_abierto_jornada(uuid,text,uuid)'::regprocedure);
  v_gasto text:=pg_get_functiondef('public.bc7_registrar_gasto_jornada(uuid,text,numeric,text,uuid)'::regprocedure);
  v_reinversion text:=pg_get_functiondef('public.bc7_registrar_reinversion_jornada(uuid,jsonb,uuid,text)'::regprocedure);
  v_bajas text:=pg_get_functiondef('public.bc7_registrar_bajas_multiple_jornada(uuid,jsonb,text,uuid)'::regprocedure);
  v_ajuste text:=pg_get_functiondef('public.bc7_registrar_ajuste_jornada(uuid,text,uuid,numeric,text,uuid)'::regprocedure);
  v_liquidacion text:=pg_get_functiondef('public.bc7_liquidacion_inventario_jornada(uuid)'::regprocedure);
  v_close text:=pg_get_functiondef('public.bc5_cerrar_jornada(uuid,text)'::regprocedure);
  v_transfer text:=pg_get_functiondef('public.bc7_vincular_lineas_transferencia_jornada(uuid,uuid,uuid[],text)'::regprocedure);
  v_transfer_legacy text:=pg_get_functiondef('public.bc7_vincular_transferencia_jornada(uuid,uuid,text)'::regprocedure);
  v_count text:=pg_get_functiondef('public.bc7_contar_efectivo_dueno_jornada(uuid,numeric,text)'::regprocedure);
  v_read_count text:=pg_get_functiondef('public.bc7_estado_conteo_efectivo_jornada(uuid)'::regprocedure);
  v_approvals text:=pg_get_functiondef('public.listar_aprobaciones_admin()'::regprocedure);
  v_owner_review text:=pg_get_functiondef('public.bc7_obtener_revision_jornada(uuid)'::regprocedure);
  v_responsible_validator text:=pg_get_functiondef('public.bc7_validar_tramo_responsable_jornada(uuid)'::regprocedure);
  v_inventory_write text:=pg_get_functiondef('public.bc7_guardar_inventario_jornada(uuid,text,jsonb,text)'::regprocedure);
  v_daily_entry text:=pg_get_functiondef('public.bc7_registrar_entrega_diaria_jornada(uuid,date,numeric,text,uuid)'::regprocedure);
  v_acl boolean;
BEGIN
  IF v_confirm NOT LIKE '%bc7_validar_tramo_responsable_jornada%'
     OR v_confirm NOT LIKE '%BC7_SEALED_WORKER_BLOCK_CONFIRM_V3%'
     OR v_confirm LIKE '%Solo ADMIN puede confirmar bloques%'
     OR v_confirm LIKE '%Todavía hay gastos pendientes de revisión%'
     OR v_confirm LIKE '%Todavía hay reinversiones pendientes de revisión%' THEN
    RAISE EXCEPTION 'FAIL: the assigned worker must be able to confirm completeness after seal, independently of Owner approvals.';
  END IF;

  IF v_state NOT LIKE '%turno_jornada_entregas_diarias%'
     OR v_state NOT LIKE '%v_daily_registered=v_daily_expected%'
     OR v_state NOT LIKE '%declaracion_registrada%'
     OR v_state NOT LIKE '%entregas_diarias_esperadas%'
     OR v_state LIKE '%public.turno_declaraciones%'
     OR v_state LIKE '%DINERO_DECLARADO%' THEN
    RAISE EXCEPTION 'FAIL: Step 5 must be completed by exactly one daily entry for each calendar date, without a separate worker final declaration.';
  END IF;

  IF v_liquidacion LIKE '%turno_jornada_conteos_caja%'
     OR v_liquidacion NOT LIKE '%v_daily_cash%'
     OR v_liquidacion NOT LIKE '%v_daily_approved=v_daily_expected%'
     OR v_liquidacion NOT LIKE '%coalesce(v_daily_cash,0)%'
     OR v_liquidacion LIKE '%v_daily_cash+v_final_counted%'
     OR v_liquidacion NOT LIKE '%coalesce(v_p.fecha_fin,v_p.fecha)-v_p.fecha+1%' THEN
    RAISE EXCEPTION 'FAIL: retail settlement must use the complete sum of Owner-approved daily cash, without a second aggregate count.';
  END IF;

  IF v_close NOT LIKE '%turno_jornada_entregas_diarias%'
     OR v_close NOT LIKE '%a.tipo=''minorista''%'
     OR v_close NOT LIKE '%Antes de entregar la Jornada debes registrar una entrega de dinero por cada fecha%'
     OR v_close NOT LIKE '%turno_declaraciones%' THEN
    RAISE EXCEPTION 'FAIL: retail close must require daily entries only while legacy non-retail declaration handling remains isolated.';
  END IF;

  IF to_regclass('public.turno_jornada_conteos_caja') IS NULL
     OR v_count NOT LIKE '%turno_jornada_conteos_caja%'
     OR v_count NOT LIKE '%v_daily_total%'
     OR v_read_count LIKE '%turno_jornada_conteos_caja%'
     OR v_read_count NOT LIKE '%requiere_conteo_fisico%' THEN
    RAISE EXCEPTION 'FAIL: legacy physical-count evidence must remain available, but the active retail daily-cash status must not read or require it.';
  END IF;

  RAISE NOTICE 'Owner count diagnostics: table=%, count_table_ref=%, count_difference_id=%, read_resolution=%, list_con_diferencia=%, approve_aprobada_con_diferencia=%',
    to_regclass('public.turno_diferencias') IS NOT NULL,
    v_count LIKE '%turno_diferencias%',
    v_count LIKE '%diferencia_id%',
    v_read_count LIKE '%resolucion%',
    pg_get_functiondef('public.bc7_listar_diferencias_conteo_efectivo_jornada()'::regprocedure) LIKE '%CON_DIFERENCIA%',
    pg_get_functiondef('public.bc_aprobar_diferencia(uuid,text)'::regprocedure) LIKE '%APROBADA_CON_DIFERENCIA%';
  IF to_regclass('public.turno_jornada_conteos_caja_diferencia_id_idx') IS NULL THEN
    RAISE EXCEPTION 'FAIL: Owner cash discrepancy FK must have a supporting index.';
  END IF;

  IF to_regclass('public.turno_diferencias') IS NULL
     OR v_count NOT LIKE '%turno_diferencias%'
     OR v_count NOT LIKE '%diferencia_id%'
     OR v_read_count NOT LIKE '%resolucion%'
     OR pg_get_functiondef('public.bc7_listar_diferencias_conteo_efectivo_jornada()'::regprocedure) NOT LIKE '%CON_DIFERENCIA%'
     OR pg_get_functiondef('public.bc_aprobar_diferencia(uuid,text)'::regprocedure) NOT LIKE '%APROBADA_CON_DIFERENCIA%' THEN
    RAISE EXCEPTION 'FAIL: a mismatched Owner count must enter the Admin exception inbox and be resolvable without changing the physical count.';
  END IF;

  IF v_approvals NOT LIKE '%coalesce(a.tipo,'''')<>''minorista''%'
     OR v_approvals NOT LIKE '%''entrega_diaria''::text%'
     OR v_approvals NOT LIKE '%''declaracion_jornada''::text%' THEN
    RAISE EXCEPTION 'FAIL: daily retail deliveries remain reviewable, but legacy final-declaration rows must stay out of retail approvals without being deleted.';
  END IF;

  IF v_owner_review NOT LIKE '%''es_minorista''%'
     OR v_owner_review NOT LIKE '%a.tipo=''minorista''%' THEN
    RAISE EXCEPTION 'FAIL: Owner review must know whether each session is retail so historical declarations can be hidden from its active cash flow.';
  END IF;

  IF v_transfer NOT LIKE '%CERRADA_OPERATIVAMENTE%'
     OR v_transfer NOT LIKE '%v_s.estado NOT IN%'
     OR v_transfer NOT LIKE '%v_s.turno_id%'
     OR v_transfer NOT LIKE '%t.estado=''ABIERTO''%'
     OR v_transfer NOT LIKE '%v_t.fecha<=v_period_end%'
     OR v_transfer NOT LIKE '%v_t.almacen_destino_id<>v_s.almacen_id%'
     OR v_transfer NOT LIKE '%v_existing_count>0%'
     OR v_transfer NOT LIKE '%v_same_session_count=cardinality%'
     OR v_transfer NOT LIKE '%TRANSFERENCIA_LINEAS_RETROACTIVAS_VINCULADAS%'
     OR v_transfer NOT LIKE '%tl.id=ANY(p_transferencia_linea_ids)%' THEN
    RAISE EXCEPTION 'FAIL: historical transfer-line attribution must retain master-turn, period, date, destination, idempotency and audit guards.';
  END IF;

  IF v_transfer_legacy NOT LIKE '%RAISE EXCEPTION%'
     OR v_transfer_legacy LIKE '%INSERT INTO public.turno_jornada_entradas_vinculadas%' THEN
    RAISE EXCEPTION 'FAIL: legacy whole-transfer attribution must stay disabled after line-level migration.';
  END IF;

  IF v_cash NOT LIKE '%bc7_validar_tramo_responsable_jornada%'
     OR v_cash NOT LIKE '%DINERO_DECLARACION_TRANSCRITA_ADMIN%'
     OR v_cash NOT LIKE '%DINERO_DECLARACION_RESPONSABLE_SUSTITUYE_TRANSCRIPCION%'
     OR v_cash NOT LIKE '%DINERO_DECLARACION_RESPONSABLE_RECTIFICA_RECHAZO%'
     OR v_cash NOT LIKE '%transcripcion_original_conservada%'
     OR v_cash NOT LIKE '%declarado_at=now()%' THEN
    RAISE EXCEPTION 'FAIL: worker cash declaration must replace an ADMIN transcription without erasing its audit trail.';
  END IF;

  IF v_inventory NOT LIKE '%bc7_validar_tramo_responsable_jornada%'
     OR v_inventory NOT LIKE '%CERRADA_OPERATIVAMENTE%'
     OR v_inventory NOT LIKE '%corte_operativo_at%'
     OR v_inventory NOT LIKE '%v_initial_cut%'
     OR v_inventory NOT LIKE '%bc7_jornada_saldos_operativos%'
     OR v_inventory NOT LIKE '%stock_global_modificado%'
     OR v_inventory NOT LIKE '%idempotency_key%' THEN
    RAISE EXCEPTION 'FAIL: sealed final inventory must be assigned-worker-only, anchored to the opening product set and immutable cutoff, audited and idempotent.';
  END IF;

  IF v_helper NOT LIKE '%turno_jornada_confirmaciones%'
     OR v_helper NOT LIKE '%idempotency_key%'
     OR v_gasto NOT LIKE '%bc7_validar_bloque_abierto_jornada%'
     OR v_reinversion NOT LIKE '%bc7_validar_bloque_abierto_jornada%'
     OR v_bajas NOT LIKE '%bc7_validar_bloque_abierto_jornada%'
     OR v_ajuste NOT LIKE '%bc7_validar_bloque_abierto_jornada%' THEN
    RAISE EXCEPTION 'FAIL: closed expense, reinvestment, Baja and merma blocks must be protected by server-side locks while exact idempotent retries remain valid.';
  END IF;

  SELECT has_function_privilege('authenticated',
      'public.bc5_responsable_declarar_dinero_jornada(uuid,numeric)','EXECUTE')
     AND NOT has_function_privilege('anon',
      'public.bc5_responsable_declarar_dinero_jornada(uuid,numeric)','EXECUTE')
     AND has_function_privilege('authenticated',
      'public.bc7_responsable_registrar_inventario_final_sellado_jornada(uuid,jsonb,text,uuid)','EXECUTE')
     AND NOT has_function_privilege('anon',
      'public.bc7_responsable_registrar_inventario_final_sellado_jornada(uuid,jsonb,text,uuid)','EXECUTE')
    INTO v_acl;
  IF NOT v_acl THEN
    RAISE EXCEPTION 'FAIL: new responsible-only RPC grants must be limited to authenticated callers.';
  END IF;

  -- Regression gate: daily cash is the only retail cash verification; historical count evidence remains intact but is not a close/review gate.
  -- Every worker write must be tied to the authenticated current assignee and her exact tranche.
  -- UI hiding is not an authorization boundary; these checks protect direct RPC calls too.
  RAISE NOTICE 'Responsible gate diagnostics: owner=%, assignment=%, nonretired=%, tranche=%, inventory_table=%, inventory_assignment=%, inventory_owner=%, inventory_tranche=%, daily=%, expense=%, reinvestment=%, bajas=%, adjustment=%',
    v_responsible_validator LIKE '%v_p.responsable_id IS DISTINCT FROM auth.uid()%',
    v_responsible_validator LIKE '%a.usuario_id=auth.uid()%',
    v_responsible_validator LIKE '%a.retirado_at IS NULL%',
    v_responsible_validator LIKE '%usuario_id=auth.uid()%',
    v_inventory_write LIKE '%turno_asignaciones%',
    v_inventory_write LIKE '%a.usuario_id=v_uid%',
    v_inventory_write LIKE '%v_p.responsable_id IS DISTINCT FROM v_uid%',
    v_inventory_write LIKE '%bc7_validar_tramo_responsable_jornada(v_s.id)%',
    v_daily_entry LIKE '%bc7_validar_tramo_responsable_jornada%',
    v_gasto LIKE '%bc7_validar_tramo_responsable_jornada%',
    v_reinversion LIKE '%bc7_validar_tramo_responsable_jornada%',
    v_bajas LIKE '%bc7_validar_tramo_responsable_jornada%',
    v_ajuste LIKE '%bc7_validar_tramo_responsable_jornada%';

  IF v_responsible_validator NOT LIKE '%v_p.responsable_id IS DISTINCT FROM auth.uid()%'
     OR v_responsible_validator NOT LIKE '%a.usuario_id=auth.uid()%'
     OR v_responsible_validator NOT LIKE '%a.retirado_at IS NULL%'
     OR v_responsible_validator NOT LIKE '%usuario_id=auth.uid()%'
     OR v_inventory_write NOT LIKE '%turno_asignaciones%'
     OR v_inventory_write NOT LIKE '%a.usuario_id=v_uid%'
     OR v_inventory_write NOT LIKE '%v_p.responsable_id IS DISTINCT FROM v_uid%'
     OR v_inventory_write NOT LIKE '%bc7_validar_tramo_responsable_jornada(v_s.id)%'
     OR v_daily_entry NOT LIKE '%bc7_validar_tramo_responsable_jornada%'
     OR v_gasto NOT LIKE '%bc7_validar_tramo_responsable_jornada%'
     OR v_reinversion NOT LIKE '%bc7_validar_tramo_responsable_jornada%'
     OR v_bajas NOT LIKE '%bc7_validar_tramo_responsable_jornada%'
     OR v_ajuste NOT LIKE '%bc7_validar_tramo_responsable_jornada%' THEN
    RAISE EXCEPTION 'FAIL: a different worker must not be able to submit cash, expense, reinvestment, Baja/Merma, or inventory forms for another worker''s Jornada.';
  END IF;

  RAISE NOTICE 'PASS Jornada contract: five-step completion, daily-only cash handover, no redundant Owner recount, exact responsible-only write gates, non-duplicated settlement, sealed transfer attribution and legacy evidence preserved.';
END
$responsible_five_step_contract$;
