\set ON_ERROR_STOP on
-- Structural regression contract for the predecessor-FINAL / physical-receipt gate.
DO $contract$
DECLARE
  v_auto text;
  v_guard text;
  v_save text;
  v_receive text;
  v_detail text;
  v_initial_reconcile text;
  v_predecessor text;
  v_reconcile text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema='public' AND table_name='turno_sesiones'
      AND column_name='inicial_diferido_de'
  ) OR to_regclass('public.bc7_one_delayed_successor') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema='public' AND table_name='turno_jornada_inventario_cortes'
         AND column_name='inicio_heredado_at'
     ) THEN
    RAISE EXCEPTION 'FAIL: delayed predecessor support column/index must exist';
  END IF;

  SELECT pg_get_functiondef('public.bc7_predecesora_jornada(uuid)'::regprocedure) INTO v_predecessor;
  IF position('destination_warehouse.tipo = ''minorista''' IN v_predecessor) = 0
     OR position('destination.inicial_diferido_de' IN v_predecessor) = 0 THEN
    RAISE EXCEPTION 'FAIL: predecessor resolution must return the explicit delayed predecessor only for minorista warehouses';
  END IF;

  SELECT pg_get_functiondef('public._bc7_heredar_final(uuid)'::regprocedure) INTO v_auto;
  IF position('PENDIENTE_RECEPCION' IN v_auto) = 0 THEN
    RAISE EXCEPTION 'FAIL: predecessor FINAL does not publish a pending physical receipt';
  END IF;
  IF position('INSERT INTO public.turno_jornada_inventario_cortes' IN v_auto) > 0 THEN
    RAISE EXCEPTION 'FAIL: predecessor FINAL still creates an INITIAL automatically';
  END IF;
  IF position('estado = ''ACEPTADA''' IN v_auto) > 0
     OR position('estado=''ACEPTADA''' IN v_auto) > 0 THEN
    RAISE EXCEPTION 'FAIL: predecessor FINAL still auto-accepts its own handover';
  END IF;
  IF position('cantidad_efectiva = NULL' IN v_auto) = 0 THEN
    RAISE EXCEPTION 'FAIL: delivery effective quantity must remain unset before physical receipt';
  END IF;

  SELECT pg_get_functiondef('public.bc7_guard_shared_initial_cut()'::regprocedure) INTO v_guard;
  IF position('bc7_predecesora_jornada' IN v_guard) = 0
     OR position('turno_jornada_inventario_recepciones' IN v_guard) = 0
     OR position('r.estado = ''ACEPTADA''' IN v_guard) = 0 THEN
    RAISE EXCEPTION 'FAIL: INITIAL insert is not tied to the exact predecessor FINAL and accepted physical receipt';
  END IF;

  SELECT pg_get_functiondef('public.bc7_guardar_inventario_jornada(uuid,text,jsonb,text)'::regprocedure) INTO v_save;
  IF position('bc7_predecesora_jornada' IN v_save) = 0
     OR position('Inventario final bloqueado' IN v_save) = 0 THEN
    RAISE EXCEPTION 'FAIL: deferred successor FINAL is not blocked before physical INITIAL';
  END IF;

  SELECT pg_get_functiondef('public.bc7_recibir_entrega_jornada(uuid,jsonb,text,uuid)'::regprocedure) INTO v_receive;
  SELECT pg_get_functiondef('public._bc7_crear_inicial_desde_entrega(uuid,uuid,uuid,text)'::regprocedure) INTO v_initial_reconcile;
  IF position('_bc7_crear_inicial_desde_entrega' IN v_receive) = 0
     OR position('_bc7_resolver_cambios_precio_inicio' IN v_receive) = 0 THEN
    RAISE EXCEPTION 'FAIL: receipt path does not create INITIAL and resolve deferred price counts';
  END IF;
  
  IF position('Recepción física conciliada desde la entrega' IN v_initial_reconcile) = 0
     OR position('corte_inicial_base_inmutable' IN v_initial_reconcile) = 0 THEN
    RAISE EXCEPTION 'FAIL: an existing automatically inherited INITIAL is not reconciled through audited receipt overlays';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'bc7_heredar_ajuste'
      AND tgrelid = 'public.turno_jornada_inventario_correcciones'::regclass
      AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'FAIL: unsafe automatic FINAL-to-INITIAL propagation trigger remains active';
  END IF;

  SELECT pg_get_functiondef('public._bc7_rectificar_final_anterior_desde_recepcion(uuid,uuid,uuid)'::regprocedure) INTO v_reconcile;
  IF position('v_new.inicial_diferido_de IS NOT DISTINCT FROM v_old.id' IN v_reconcile) = 0
     OR position('inherited_initial.origen_corte_id = v_source.id' IN v_reconcile) = 0
     OR position('inherited_initial.inicio_heredado_at IS NOT NULL' IN v_reconcile) = 0 THEN
    RAISE EXCEPTION 'FAIL: legacy automatically inherited INITIAL must be accepted only when linked to the exact confirmed predecessor FINAL';
  END IF;

  SELECT pg_get_functiondef('public.bc7_obtener_inventario_jornada(uuid)'::regprocedure) INTO v_detail;
  IF position('espera_final_predecesora' IN v_detail) = 0
     OR position('recepcion_fisica_pendiente' IN v_detail) = 0 THEN
    RAISE EXCEPTION 'FAIL: PWA cannot distinguish a missing FINAL from an inherited INITIAL without physical receipt';
  END IF;

  RAISE NOTICE 'PASS: successor INITIAL requires confirmed predecessor FINAL + accepted physical receipt; deferred FINAL remains blocked; pending price counts resolve after receipt.';
END
$contract$;
