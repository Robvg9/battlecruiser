BEGIN;
DO $test$
DECLARE v_owner uuid:='20000000-0000-0000-0000-000000000001';
 v_worker uuid:=gen_random_uuid();v_cc uuid:=gen_random_uuid();v_job uuid;v_report jsonb;v_denied boolean;v_proof text;v_restore_proof text;v_key bytea:=decode(repeat('42',32),'hex');
 v_role uuid:='30000000-0000-0000-0000-000000000002';
 v_turn uuid:=gen_random_uuid();v_prog uuid:=gen_random_uuid();v_wh uuid:=gen_random_uuid();d date:=current_date+300;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',v_owner::text,true);
 PERFORM set_config('test.bc_admin','true',true);
 INSERT INTO auth.users(id) VALUES(v_worker);
 INSERT INTO public.usuarios(id,nombre,activo,archivado,role_id) VALUES(v_worker,'QA archive',true,false,v_role);
 INSERT INTO public.bc_cuevacoin_vinculos(bc_usuario_id,cc_perfil_id,confirmado_por,confirmado_en,activo)
 VALUES(v_worker,v_cc,v_owner,now(),true);
 v_denied:=false;BEGIN UPDATE public.bc_cuevacoin_vinculos SET cc_perfil_id=gen_random_uuid() WHERE bc_usuario_id=v_worker;EXCEPTION WHEN check_violation THEN v_denied:=true;END;
 IF NOT v_denied THEN RAISE EXCEPTION 'Unilateral rebind bypassed reciprocal archive registry';END IF;
 UPDATE public.bc_cuevacoin_vinculos SET confirmado_en=now() WHERE bc_usuario_id=v_worker;

 INSERT INTO public.almacenes(id,nombre,tipo,activo) VALUES(v_wh,'QA archive isolated warehouse','VENTA',true);
 INSERT INTO public.turno_jornada_configuracion(almacen_id) VALUES(v_wh) ON CONFLICT(almacen_id) DO NOTHING;
 PERFORM public.bc8_configurar_dependienta_almacen(v_wh,v_worker,true,5,'PERMANENTE');
 INSERT INTO public.turnos(id,usuario_id,usuario_nombre,almacen_id,fecha,estado,estado_maestro,dias_turno,creado_por,created_by)
 VALUES(v_turn,v_owner,'QA',v_wh,d,'PROGRAMADO','PROGRAMADO',1,v_owner,v_owner);
 INSERT INTO public.turno_jornada_programacion(id,turno_id,almacen_id,numero_dia,fecha,fecha_fin,trabaja,responsable_id,hora_inicio_prevista,hora_fin_prevista,zona_horaria,estado,creado_por,actualizado_por,salario_porcentaje)
 VALUES(v_prog,v_turn,v_wh,1,d,d,true,v_worker,'07:00','23:00','America/Havana','PROGRAMADA',v_owner,v_owner,5);
 v_denied:=false;BEGIN UPDATE public.usuarios SET archivado=true WHERE id=v_worker;EXCEPTION WHEN check_violation THEN v_denied:=true;END;
 IF NOT v_denied THEN RAISE EXCEPTION 'Future assignment did not block archival';END IF;
 UPDATE public.turno_jornada_programacion SET estado='CANCELADA',trabaja=false WHERE id=v_prog;
 UPDATE public.usuarios SET archivado=true WHERE id=v_worker;
 v_report:=public.bc7_employee_archive_context(v_worker);v_job:=(v_report->>'archivo_id')::uuid;
 IF v_job IS NULL OR v_report->>'estado_sync'<>'PENDIENTE' OR (v_report->>'cc_perfil_id')::uuid IS DISTINCT FROM v_cc OR (SELECT activo FROM public.usuarios WHERE id=v_worker) THEN RAISE EXCEPTION 'Archive not durable or wrong link';END IF;
 v_denied:=false;BEGIN UPDATE public.turno_jornada_programacion SET trabaja=true,responsable_id=v_worker,estado='PROGRAMADA' WHERE id=v_prog;EXCEPTION WHEN check_violation THEN v_denied:=true;END;
 IF NOT v_denied THEN RAISE EXCEPTION 'Archived employee assignable';END IF;
 v_denied:=false;BEGIN PERFORM public.restaurar_usuario(v_worker);EXCEPTION WHEN check_violation THEN v_denied:=true;END;
 IF NOT v_denied THEN RAISE EXCEPTION 'Pending archive bypassed coordinated restore';END IF;
 v_denied:=false;BEGIN PERFORM private.bc7_employee_archive_confirm(v_worker,v_cc,gen_random_uuid());EXCEPTION WHEN check_violation THEN v_denied:=true;END;
 IF NOT v_denied THEN RAISE EXCEPTION 'Stale operation confirmation accepted';END IF;
 IF has_function_privilege('authenticated','private.bc7_employee_archive_confirm(uuid,uuid,uuid)','execute') OR has_function_privilege('authenticated','private.bc7_employee_restore_transition(uuid,uuid,uuid,text)','execute') THEN RAISE EXCEPTION 'F-02 internal transition exposed';END IF;
 v_proof:=encode(extensions.hmac(convert_to('bc-cc-archive-v1|ARCHIVAR|'||v_worker::text||'|'||v_cc::text||'|'||v_job::text,'UTF8'),v_key,'sha256'),'hex');
 v_restore_proof:=encode(extensions.hmac(convert_to('bc-cc-archive-v1|FINALIZAR_RESTAURACION|'||v_worker::text||'|'||v_cc::text||'|'||v_job::text,'UTF8'),v_key,'sha256'),'hex');
 v_denied:=false;BEGIN PERFORM public.bc_block_f_archive_receipt(v_worker,v_cc,v_job,'ARCHIVAR',v_proof);EXCEPTION WHEN insufficient_privilege THEN v_denied:=true;END;
 IF NOT v_denied THEN RAISE EXCEPTION 'F-02 missing configuration did not fail closed';END IF;
 INSERT INTO private.bc_archive_bridge_key(secret) VALUES(v_key);
 v_denied:=false;BEGIN PERFORM public.bc_block_f_archive_receipt(v_worker,v_cc,v_job,'ARCHIVAR',repeat('0',64));EXCEPTION WHEN insufficient_privilege THEN v_denied:=true;END;
 IF NOT v_denied THEN RAISE EXCEPTION 'F-02 forged proof accepted';END IF;
 v_denied:=false;BEGIN PERFORM public.bc_block_f_archive_receipt(v_worker,v_cc,gen_random_uuid(),'ARCHIVAR',v_proof);EXCEPTION WHEN insufficient_privilege THEN v_denied:=true;END;
 IF NOT v_denied THEN RAISE EXCEPTION 'F-02 wrong operation accepted';END IF;
 PERFORM public.bc_block_f_archive_receipt(v_worker,v_cc,v_job,'ARCHIVAR',v_proof);
 PERFORM public.bc_block_f_archive_receipt(v_worker,v_cc,v_job,'ARCHIVAR',v_proof);
 PERFORM public.bc7_employee_restore_transition(v_worker,v_cc,v_job,'INICIAR');
 v_denied:=false;BEGIN UPDATE public.usuarios SET activo=true WHERE id=v_worker;EXCEPTION WHEN check_violation THEN v_denied:=true;END;
 IF NOT v_denied THEN RAISE EXCEPTION 'Partial restoration allowed activation';END IF;
 v_denied:=false;BEGIN PERFORM public.bc7_employee_restore_transition(v_worker,v_cc,v_job,'FINALIZAR');EXCEPTION WHEN insufficient_privilege THEN v_denied:=true;END;
 IF NOT v_denied THEN RAISE EXCEPTION 'F-02 direct admin finalization accepted';END IF;
 v_denied:=false;BEGIN PERFORM public.bc_block_f_archive_receipt(v_worker,v_cc,v_job,'FINALIZAR_RESTAURACION',v_proof);EXCEPTION WHEN insufficient_privilege THEN v_denied:=true;END;
 IF NOT v_denied THEN RAISE EXCEPTION 'F-02 archive receipt accepted for restore';END IF;
 PERFORM public.bc_block_f_archive_receipt(v_worker,v_cc,v_job,'FINALIZAR_RESTAURACION',v_restore_proof);
 RAISE NOTICE 'F02_SERVER_RECEIPT_PASS';
 IF (SELECT count(*) FROM private.bc533_test_audit WHERE tipo='usuario_restauracion' AND actor=v_owner AND entidad=v_worker::text)<>1 THEN RAISE EXCEPTION 'Restoration audit missing or duplicated';END IF;
 IF EXISTS(SELECT 1 FROM public.usuarios WHERE id=v_worker AND (activo OR archivado)) THEN RAISE EXCEPTION 'Restored account not inactive';END IF;
 PERFORM set_config('request.jwt.claim.sub',v_worker::text,true);
 PERFORM set_config('test.bc_admin','false',true);
 PERFORM set_config('test.perms','turnos:ver',true);
 IF public.bc_archived_actor_allowed() THEN RAISE EXCEPTION 'Inactive actor permitted';END IF;
 v_denied:=false;BEGIN PERFORM public.bc7_employee_archive_context(v_worker);EXCEPTION WHEN insufficient_privilege THEN v_denied:=true;END;
 IF NOT v_denied OR has_function_privilege('anon','public.bc_archived_actor_allowed()','execute') THEN RAISE EXCEPTION 'Archive permissions leaked';END IF;
 PERFORM set_config('test.bc533_worker',v_worker::text,true);
 RAISE NOTICE 'BC533_ARCHIVE_STATE_PASS';
END $test$;
SET LOCAL ROLE authenticated;
DO $test$ DECLARE denied boolean:=false;BEGIN
 BEGIN PERFORM public.bc_archive_request_guard();EXCEPTION WHEN insufficient_privilege THEN denied:=true;END;
 IF NOT denied THEN RAISE EXCEPTION 'Stale inactive Data API request not rejected';END IF;
 RAISE NOTICE 'BC533_ARCHIVE_REQUEST_PASS';
END $test$;
RESET ROLE;
SET LOCAL ROLE anon;
SELECT public.bc_archive_request_guard();
RESET ROLE;
ROLLBACK;
