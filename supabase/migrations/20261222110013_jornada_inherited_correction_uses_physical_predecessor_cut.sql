-- Use the confirmed physical predecessor FINAL cut as the start of the
-- inherited-opening correction safety window. The operational seal can precede
-- the actual physical count by days; transfers already included in that final
-- count must not be mistaken for movements between FINAL and inherited INITIAL.
DO $patch$
DECLARE
  v_definition text;
  v_old text := 'v_start := coalesce(v_source.corte_operativo_at, v_source_cut.confirmado_en);';
  v_new text := 'v_start := v_source_cut.confirmado_en;';
BEGIN
  SELECT pg_get_functiondef(
    'public.bc7_corregir_inventario_inicial_heredado_jornada(uuid,jsonb,text)'::regprocedure
  ) INTO v_definition;

  IF position(v_old IN v_definition) = 0
     OR length(v_definition) - length(replace(v_definition, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION
      'Unexpected inherited-opening correction boundary; migration stopped safely.';
  END IF;

  v_definition := replace(v_definition, v_old, v_new);
  EXECUTE v_definition;
END;
$patch$;
