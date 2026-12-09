\set ON_ERROR_STOP on
REVOKE ALL ON FUNCTION public.tiene_permiso(text,text),public.permisos_usuario_actual() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.tiene_permiso(text,text),public.permisos_usuario_actual() TO authenticated,service_role;
CREATE FUNCTION public.qa_guarded_conversion() RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $$DECLARE result numeric;BEGIN
IF NOT public.tiene_permiso('turnos','ver') THEN RAISE EXCEPTION 'denied' USING ERRCODE='42501';END IF;
SELECT unidades_base INTO result FROM public.obtener_conversion_presentacion(NULL,NULL,2);
RETURN result;END$$;
REVOKE ALL ON FUNCTION public.qa_guarded_conversion() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.qa_guarded_conversion() TO authenticated;

SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000001',false);
DO $$BEGIN
 IF NOT public.tiene_permiso('turnos','editar_any') OR NOT public.tiene_permiso('productos','editar') THEN RAISE EXCEPTION 'active owner lost permissions';END IF;
 IF (SELECT count(*) FROM public.permisos_usuario_actual())<>3 THEN RAISE EXCEPTION 'owner catalog wrong';END IF;
 IF (public.bc_obtener_configuracion_turnos()).example<>'fixture-only' THEN RAISE EXCEPTION 'owner config broken';END IF;
 IF public.qa_guarded_conversion()<>12 THEN RAISE EXCEPTION 'internal conversion broken';END IF;
END$$;
SELECT set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000002',false);
DO $$BEGIN
 IF NOT public.tiene_permiso('turnos','ver') OR public.tiene_permiso('turnos','editar_any') OR public.tiene_permiso('productos','editar') THEN RAISE EXCEPTION 'staff boundary broken';END IF;
 IF (SELECT count(*) FROM public.permisos_usuario_actual())<>1 THEN RAISE EXCEPTION 'staff catalog wrong';END IF;
 IF (public.bc_obtener_configuracion_turnos()).example<>'fixture-only' OR public.qa_guarded_conversion()<>12 THEN RAISE EXCEPTION 'staff operational read broken';END IF;
END$$;
DO $$DECLARE uid text;BEGIN
 FOREACH uid IN ARRAY ARRAY['20000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000004','20000000-0000-4000-8000-000000000005','20000000-0000-4000-8000-000000000006','20000000-0000-4000-8000-000000000099',''] LOOP
 PERFORM set_config('request.jwt.claim.sub',uid,false);
 IF public.tiene_permiso('turnos','ver') OR public.tiene_permiso('turnos','editar_any') OR EXISTS(SELECT 1 FROM public.permisos_usuario_actual()) THEN RAISE EXCEPTION 'denied fixture still has permissions';END IF;
 BEGIN PERFORM public.bc_obtener_configuracion_turnos();RAISE EXCEPTION 'configuration allowed';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
 BEGIN PERFORM public.qa_guarded_conversion();RAISE EXCEPTION 'guarded caller allowed';EXCEPTION WHEN insufficient_privilege THEN NULL;END;
 END LOOP;
END$$;
RESET ROLE;
-- Test live role deactivation and reactivation with the same stale session ID.
UPDATE public.roles SET activo=false WHERE nombre='owner';
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000001',false);
DO $$BEGIN IF public.tiene_permiso('turnos','editar_any') OR EXISTS(SELECT 1 FROM public.permisos_usuario_actual()) THEN RAISE EXCEPTION 'role deactivation did not take effect';END IF;END$$;
RESET ROLE;
UPDATE public.roles SET activo=true WHERE nombre='owner';
SET ROLE authenticated;
DO $$BEGIN IF NOT public.tiene_permiso('turnos','editar_any') THEN RAISE EXCEPTION 'role reactivation failed';END IF;END$$;
RESET ROLE;
DO $$BEGIN
 IF has_function_privilege('anon','public.tiene_permiso(text,text)','EXECUTE') OR has_function_privilege('anon','public.bc_obtener_configuracion_turnos()','EXECUTE') OR NOT has_function_privilege('authenticated','public.obtener_conversion_presentacion(uuid,uuid,numeric)','EXECUTE') OR NOT has_function_privilege('service_role','public.obtener_conversion_presentacion(uuid,uuid,numeric)','EXECUTE') THEN RAISE EXCEPTION 'ACL drift';END IF;
END$$;
SELECT 'BC29_ROLE_BOUNDARY_PASS' AS verdict;
