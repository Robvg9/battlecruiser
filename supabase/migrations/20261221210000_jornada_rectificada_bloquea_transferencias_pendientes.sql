BEGIN;

-- The base Jornada liquidation already nulls provisional sales and cash when
-- exact inbound transfer lines remain unattributed. The post-close rectified
-- reader must preserve that guard instead of rebuilding a zero-sales result
-- from the intentionally stripped provisional lines.
-- This patch changes no stock, transfer attribution, declared cash or history.

DO $patch_rectified_jornada_pending_transfer_guard$
DECLARE
  v_definition text;
  v_old text;
  v_new text;
BEGIN
  SELECT pg_get_functiondef(
    'public.bc7_obtener_revision_jornada_rectificada(uuid)'::regprocedure
  ) INTO v_definition;

  v_old := $old$    IF coalesce((v_liq->>'faltan_cortes')::boolean,true)=false
       AND coalesce(v_missing,0)=0
       AND coalesce(v_negative,0)=0
       AND coalesce((v_liq->>'movimientos_posteriores_pendientes')::integer,0)=0
       AND v_line_count>0 THEN$old$;
  v_new := $new$    IF coalesce((v_liq->>'faltan_cortes')::boolean,true)=false
       AND coalesce(v_missing,0)=0
       AND coalesce(v_negative,0)=0
       AND coalesce((v_liq->>'movimientos_posteriores_pendientes')::integer,0)=0
       AND coalesce((v_liq->>'entradas_transferencia_periodo_pendientes')::integer,0)=0
       AND v_line_count>0 THEN$new$;
  IF position(v_old IN v_definition)=0 OR
     length(v_definition)-length(replace(v_definition,v_old,''))<>length(v_old) THEN
    RAISE EXCEPTION 'Unexpected rectified Jornada sales guard; migration stopped safely.';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  v_old := $old$      'diferencia',v_difference,
      'familias_sin_precio',coalesce(v_missing,0),$old$;
  v_new := $new$      'diferencia',v_difference,
      'calculable',coalesce((v_liq->>'calculable')::boolean,false) AND v_sales IS NOT NULL,
      'entradas_transferencia_periodo_pendientes',
        coalesce((v_liq->>'entradas_transferencia_periodo_pendientes')::integer,0),
      'familias_sin_precio',coalesce(v_missing,0),$new$;
  IF position(v_old IN v_definition)=0 OR
     length(v_definition)-length(replace(v_definition,v_old,''))<>length(v_old) THEN
    RAISE EXCEPTION 'Unexpected rectified Jornada output boundary; migration stopped safely.';
  END IF;
  v_definition:=replace(v_definition,v_old,v_new);

  EXECUTE v_definition;
END;
$patch_rectified_jornada_pending_transfer_guard$;

COMMIT;
