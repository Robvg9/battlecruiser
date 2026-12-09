BEGIN;
DO $test$
DECLARE q text; rejected boolean; permitted boolean; sig text;
BEGIN
 PERFORM set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000003',true);
 PERFORM set_config('test.bc_admin','false',true);
 PERFORM set_config('test.perms','',true);
 IF public.tiene_permiso('turnos','ver') THEN RAISE EXCEPTION 'QA permission fixture did not deny';END IF;
 FOREACH q IN ARRAY ARRAY[
 'select public.bc_cerrar_turno_sesion(gen_random_uuid())',
 'select public.bc_crear_sucesor_turno(gen_random_uuid(),1)',
 'select public.bc_declarar_dinero(gen_random_uuid(),1)',
 'select public.bc_declarar_y_cerrar_turno_sesion(gen_random_uuid(),1)',
 'select public.bc_iniciar_turno_sesion_secuencial(gen_random_uuid())',
 'select public.bc_iniciar_turno_sesion(gen_random_uuid())',
 'select public.bc_interrumpir_y_relevar_con_declaracion(gen_random_uuid(),gen_random_uuid(),''QA'',1)',
 'select public.bc_interrumpir_y_relevar(gen_random_uuid(),gen_random_uuid(),''QA'')',
 'select public.bc_recibir_entrega_inventario_y_crear_sucesor(gen_random_uuid(),1,false,''QA'')',
 'select public.bc_recibir_entrega_inventario(gen_random_uuid(),false,''QA'')',
 'select public.bc_recibir_entrega_inventario(gen_random_uuid(),''QA'')',
 'select public.bc5_cerrar_jornada(gen_random_uuid(),''QA'')',
 'select public.bc5_iniciar_jornada(gen_random_uuid(),''QA'')',
 'select public.bc7_confirmar_cambios_precio_conteo(gen_random_uuid(),''[]''::jsonb)'
 ] LOOP
   rejected:=false;
   BEGIN EXECUTE q; EXCEPTION WHEN insufficient_privilege THEN
     rejected:=SQLERRM='Usuario sin permiso vigente para operar turnos.';
   END;
   IF NOT rejected THEN RAISE EXCEPTION 'BC29 failed early denial: %',q; END IF;
 END LOOP;
 IF public.bc_puede_forzar_cierre_turno() THEN RAISE EXCEPTION 'BC29 force close denied user';END IF;
 IF has_function_privilege('authenticated','public.bc7_validar_bloque_abierto_jornada(uuid,text,uuid)','EXECUTE')
 OR has_function_privilege('anon','public.bc7_validar_bloque_abierto_jornada(uuid,text,uuid)','EXECUTE') THEN RAISE EXCEPTION 'BC29 helper reachable';END IF;
 -- With actual permission, original lookup still runs; no fake business rows are created.
 PERFORM set_config('test.perms','turnos:ver',true);
 IF NOT public.tiene_permiso('turnos','ver') THEN RAISE EXCEPTION 'QA permission fixture did not grant';END IF;
 permitted:=false;
 BEGIN PERFORM public.bc_cerrar_turno_sesion(gen_random_uuid()); EXCEPTION WHEN OTHERS THEN permitted:=SQLERRM='Sesión no encontrada.';END;
 IF NOT permitted THEN RAISE EXCEPTION 'BC29 original session check not reached'; END IF;
 RAISE NOTICE 'BC29_OPERATIONAL_ACTOR_BOUNDARY_PASS';
END $test$;
ROLLBACK;
