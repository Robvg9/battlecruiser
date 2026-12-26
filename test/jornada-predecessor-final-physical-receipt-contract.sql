\set ON_ERROR_STOP on
-- Structural regression contract for the predecessor-FINAL / physical-receipt gate.
DO $contract$
DECLARE
  v_auto text;
  v_guard text;
  v_save text;
  v_receive text;
  v_detail text;
BEGIN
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
  IF position('_bc7_crear_inicial_desde_entrega' IN v_receive) = 0
     OR position('_bc7_resolver_cambios_precio_inicio' IN v_receive) = 0 THEN
    RAISE EXCEPTION 'FAIL: receipt path does not create INITIAL and resolve deferred price counts';
  END IF;
  
  SELECT pg_get_functiondef('public.bc7_obtener_inventario_jornada(uuid)'::regprocedure) INTO v_detail;
  IF position('espera_final_predecesora' IN v_detail) = 0 THEN
    RAISE EXCEPTION 'FAIL: PWA cannot distinguish a missing predecessor FINAL';
  END IF;

  RAISE NOTICE 'PASS: successor INITIAL requires confirmed predecessor FINAL + accepted physical receipt; deferred FINAL remains blocked; pending price counts resolve after receipt.';
END
$contract$;
