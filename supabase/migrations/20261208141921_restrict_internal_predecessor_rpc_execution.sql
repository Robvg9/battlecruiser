-- The predecessor check is internal to the authenticated SECURITY DEFINER
-- iniciar_sesion_operativa RPC; it is not a standalone client endpoint.
DO $guard$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc
    WHERE oid = 'public.iniciar_sesion_operativa(uuid,uuid,text)'::regprocedure
      AND prosecdef
      AND proowner = (SELECT proowner FROM pg_proc WHERE oid = 'public.bc_sesion_tiene_predecesora_incompleta(uuid,uuid,integer,text)'::regprocedure)
      AND prosrc LIKE '%bc_sesion_tiene_predecesora_incompleta%'
  ) THEN
    RAISE EXCEPTION 'Unexpected predecessor RPC ownership or call path';
  END IF;
END
$guard$;
REVOKE EXECUTE ON FUNCTION public.bc_sesion_tiene_predecesora_incompleta(uuid,uuid,integer,text) FROM PUBLIC, anon, authenticated;
DO $verify$
BEGIN
  IF has_function_privilege('anon','public.bc_sesion_tiene_predecesora_incompleta(uuid,uuid,integer,text)','EXECUTE')
    OR has_function_privilege('authenticated','public.bc_sesion_tiene_predecesora_incompleta(uuid,uuid,integer,text)','EXECUTE')
    OR NOT has_function_privilege('service_role','public.bc_sesion_tiene_predecesora_incompleta(uuid,uuid,integer,text)','EXECUTE')
    OR NOT has_function_privilege('authenticated','public.iniciar_sesion_operativa(uuid,uuid,text)','EXECUTE')
    OR NOT has_function_privilege('postgres','public.bc_sesion_tiene_predecesora_incompleta(uuid,uuid,integer,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected predecessor RPC ACL';
  END IF;
END
$verify$;
