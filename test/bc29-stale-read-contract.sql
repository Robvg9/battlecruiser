\set ON_ERROR_STOP on
BEGIN;
SET ROLE authenticated;
DO $test$
DECLARE uid text; conv uuid:='60000000-0000-4000-8000-000000000001'; rejected boolean;
BEGIN
 FOREACH uid IN ARRAY ARRAY['20000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000002'] LOOP
  PERFORM set_config('request.jwt.claim.sub',uid,true);
  IF (SELECT count(*) FROM public.listar_mensajes_conversacion(conv,100,0))<>1
  OR public.turno_actual_usuario() IS NULL OR jsonb_array_length(public.bc7_mis_cambios_precio_pendientes())<>1 THEN
    RAISE EXCEPTION 'BC29 authorized operational/private read failed %',uid;
  END IF;
  PERFORM public.marcar_conversacion_leida(conv);
  rejected:=false;
  BEGIN PERFORM public.listar_mensajes_conversacion('60000000-0000-4000-8000-000000000003',100,0); EXCEPTION WHEN insufficient_privilege THEN rejected:=true;END;
  IF NOT rejected THEN RAISE EXCEPTION 'BC29 unassigned private conversation allowed';END IF;
 END LOOP;
 FOREACH uid IN ARRAY ARRAY['20000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000004','20000000-0000-4000-8000-000000000005','20000000-0000-4000-8000-000000000006','20000000-0000-4000-8000-000000000099'] LOOP
  PERFORM set_config('request.jwt.claim.sub',uid,true);
  IF public.turno_actual_usuario() IS NOT NULL OR jsonb_array_length(public.bc7_mis_cambios_precio_pendientes())<>0 THEN RAISE EXCEPTION 'BC29 stale operational read %',uid;END IF;
  rejected:=false;
  BEGIN PERFORM public.listar_mensajes_conversacion(conv,100,0); EXCEPTION WHEN insufficient_privilege THEN rejected:=true;END;
  IF NOT rejected THEN RAISE EXCEPTION 'BC29 stale private read %',uid;END IF;
  rejected:=false;
  BEGIN PERFORM public.marcar_conversacion_leida(conv); EXCEPTION WHEN insufficient_privilege THEN rejected:=true;END;
  IF NOT rejected THEN RAISE EXCEPTION 'BC29 stale private read receipt %',uid;END IF;
 END LOOP;
END $test$;
RESET ROLE;
DO $$BEGIN
 IF has_function_privilege('anon','public._es_participante(uuid,uuid)','EXECUTE') OR has_function_privilege('authenticated','public._es_participante(uuid,uuid)','EXECUTE') THEN RAISE EXCEPTION 'BC29 internal membership helper exposed';END IF;
 IF EXISTS(SELECT 1 FROM public.participantes_conversacion WHERE usuario_id NOT IN ('20000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000002') AND ultimo_leido_en IS NOT NULL) THEN RAISE EXCEPTION 'BC29 stale receipt persisted'; END IF;
END$$;
ROLLBACK;
SELECT 'BC29_STALE_READ_BOUNDARY_PASS' AS verdict;
