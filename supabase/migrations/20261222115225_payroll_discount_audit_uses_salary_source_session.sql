-- Attribute payroll discount decisions to the completed source Jornada in the salary snapshot.
DO $patch$
DECLARE
  v_definition text;
  v_declaration text := '  v_discount_id uuid;';
  v_declaration_new text := '  v_discount_id uuid;' || chr(10) || '  v_event_session_id uuid;';
  v_anchor text := '  IF v_salary.estado <> ''LISTO_PARA_PAGO'' THEN';
  v_anchor_new text := $insert$
  SELECT nullif(x.value->>'id','')::uuid
  INTO v_event_session_id
  FROM jsonb_array_elements(coalesce(v_salary.snapshot->'sesiones','[]'::jsonb)) AS x(value)
  WHERE x.value->>'estado'='COMPLETADA'
  ORDER BY x.value->>'fecha',x.value->>'id'
  LIMIT 1;

  IF v_salary.estado <> 'LISTO_PARA_PAGO' THEN
$insert$;
  v_old_session text := 'v_salary.sucesor_sesion_id';
  v_count integer;
BEGIN
  SELECT pg_get_functiondef('public.bc7_payroll_confirm_discount_decision(uuid,numeric,uuid)'::regprocedure)
  INTO v_definition;

  IF length(v_definition)-length(replace(v_definition,v_declaration,'')) <> length(v_declaration) THEN
    RAISE EXCEPTION 'Unexpected discount function declaration; audit-session patch stopped safely.';
  END IF;
  IF length(v_definition)-length(replace(v_definition,v_anchor,'')) <> length(v_anchor) THEN
    RAISE EXCEPTION 'Unexpected discount function state guard; audit-session patch stopped safely.';
  END IF;

  v_definition := replace(v_definition,v_declaration,v_declaration_new);
  v_definition := replace(v_definition,v_anchor,v_anchor_new);
  v_count := (length(v_definition)-length(replace(v_definition,v_old_session,''))) / length(v_old_session);
  IF v_count <> 2 THEN
    RAISE EXCEPTION 'Unexpected number of audit session references (%); patch stopped safely.',v_count;
  END IF;
  v_definition := replace(v_definition,v_old_session,'v_event_session_id');
  EXECUTE v_definition;
END;
$patch$;
