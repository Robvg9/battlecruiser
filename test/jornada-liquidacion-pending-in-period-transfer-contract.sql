-- Structural regression contract for the sealed Jornada settlement guard.
-- This checks the compiled PostgreSQL function after applying migrations.
DO $test$
DECLARE
  v_function text := pg_get_functiondef(
    'public.bc7_liquidacion_inventario_jornada(uuid)'::regprocedure
  );
BEGIN
  IF position('v_pending_period_transfers' IN v_function)=0 THEN
    RAISE EXCEPTION 'Settlement must count unlinked in-period inbound transfer lines.';
  END IF;
  IF position('t.fecha>v_s.corte_operativo_at' IN v_function)=0
     OR position('t.fecha>v_start_at' IN v_function)=0 THEN
    RAISE EXCEPTION 'The pending-transfer guard must preserve the sealed cutoff and scheduled opening.';
  END IF;
  IF position('t.recibido_por IS NOT DISTINCT FROM v_p.responsable_id' IN v_function)=0 THEN
    RAISE EXCEPTION 'Only in-period transfers received by the assigned responsible can block this attribution path.';
  END IF;
  IF position('linked_line.transferencia_linea_id=tl.id' IN v_function)=0 THEN
    RAISE EXCEPTION 'Only exact lines that remain unlinked may block settlement.';
  END IF;
  IF position('v_pending_period_transfers=0' IN v_function)=0 THEN
    RAISE EXCEPTION 'Calculability must require all eligible in-period lines to be attributed.';
  END IF;
  IF position('entradas_transferencia_periodo_pendientes' IN v_function)=0 THEN
    RAISE EXCEPTION 'The liquidation response must expose the pending in-period transfer count.';
  END IF;
  RAISE NOTICE 'PASS: pending in-period inbound transfer lines block definitive Jornada sales/settlement until exact-line attribution.';
END
$test$;
