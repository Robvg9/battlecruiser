DO $audit_contract$
DECLARE f text:=pg_get_functiondef('public.bc7_auditar_entradas_jornada(uuid)'::regprocedure);
BEGIN
 IF has_function_privilege('anon','public.bc7_auditar_entradas_jornada(uuid)','EXECUTE') OR NOT has_function_privilege('authenticated','public.bc7_auditar_entradas_jornada(uuid)','EXECUTE') THEN RAISE EXCEPTION 'Audit RPC ACL invalid'; END IF;
 IF position('bc_actor_is_admin()' in f)=0 OR position('DIAGNOSTICO_NO_BLOQUEANTE' in f)=0 OR position('FULL JOIN actual a' in f)=0 OR position('t.fecha>=start_at' in f)=0 OR position('lc.fecha_compra>=start_at' in f)=0 OR position('e.turno_sesion_id<>s.id' in f)=0 THEN RAISE EXCEPTION 'Independent audit contract invalid'; END IF;
 IF (SELECT provolatile FROM pg_proc WHERE oid='public.bc7_auditar_entradas_jornada(uuid)'::regprocedure)<>'s' THEN RAISE EXCEPTION 'Audit is not read-only stable'; END IF;
END $audit_contract$;
