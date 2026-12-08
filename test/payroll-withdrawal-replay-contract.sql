-- Actual Jornada RPCs against disposable PostgreSQL only; no CuevaCoin requests.
BEGIN;
DO $test$
DECLARE
 w uuid:=gen_random_uuid(); wh uuid:=gen_random_uuid(); t uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); s uuid:=gen_random_uuid();
 k uuid:=gen_random_uuid(); k2 uuid:=gen_random_uuid(); v_id uuid; v_legacy uuid; v_profile uuid:=gen_random_uuid(); other_profile uuid:=gen_random_uuid();
 d date:=(now() AT TIME ZONE 'America/Havana')::date; before jsonb; v jsonb; rejected boolean;
BEGIN
 INSERT INTO auth.users(id) VALUES(w);
 INSERT INTO public.usuarios(id,activo,role_id,nombre) VALUES(w,true,'30000000-0000-0000-0000-000000000002','QA expense worker');
 PERFORM set_config('request.jwt.claim.sub',w::text,true);
 PERFORM set_config('test.bc_admin','true',true);
 PERFORM set_config('test.perms','turnos:ver,gastos:crear,gastos:ver',true);
 INSERT INTO public.almacenes(id,nombre,tipo,activo) VALUES(wh,'QA withdrawal','MINORISTA',true);
 INSERT INTO public.almacen_dependienta_configuracion(almacen_id,usuario_id,activo,salario_porcentaje_permanente,creado_por,actualizado_por) VALUES(wh,w,true,10,w,w);
 INSERT INTO public.turnos(id,usuario_id,usuario_nombre,almacen_id,fecha,estado,creado_por,created_by,estado_maestro,dias_turno)
 VALUES(t,w,'QA',wh,d,'ABIERTO',w,w,'EN_CURSO',1);
 INSERT INTO public.turno_jornada_programacion(id,turno_id,almacen_id,numero_dia,fecha,fecha_fin,trabaja,responsable_id,hora_inicio_prevista,hora_fin_prevista,zona_horaria,estado,creado_por,actualizado_por)
 VALUES(p,t,wh,1,d,d,true,w,'07:00','23:00','America/Havana','PROGRAMADA',w,w);
 INSERT INTO public.turno_sesiones(id,turno_id,almacen_id,numero_dia,bloque,fecha,estado,jornada_programacion_id)
 VALUES(s,t,wh,1,'JORNADA',d,'EN_CURSO',p);
 INSERT INTO public.turno_asignaciones(turno_sesion_id,turno_id,usuario_id,asignado_por) VALUES(s,t,w,w);
 INSERT INTO public.turno_tramos(turno_sesion_id,turno_id,usuario_id,tipo,estado) VALUES(s,t,w,'NORMAL','ACTIVO');
 INSERT INTO public.bc_cuevacoin_vinculos(bc_usuario_id,cc_perfil_id,confirmado_por,activo) VALUES(w,v_profile,w,true);
 v_id:=public.bc7_payroll_registrar_gasto_jornada(s,'SALARIOS',w,'QA retiro',125.50,'QA detalle',k);
 v:=public.bc7_payroll_begin_withdrawal(v_id);
 IF v->>'cc_perfil_id'<>v_profile::text OR (v->>'monto')::numeric<>125.50 THEN RAISE EXCEPTION 'withdrawal request mismatch'; END IF;
 SELECT to_jsonb(g) INTO before FROM public.gastos g WHERE id=v_id;
 UPDATE public.bc_cuevacoin_vinculos SET cc_perfil_id=other_profile WHERE bc_usuario_id=w;
 IF public.bc7_payroll_registrar_gasto_jornada(s,'SALARIOS',w,'QA retiro',125.50,'QA detalle',k)<>v_id
    OR (SELECT to_jsonb(g) FROM public.gastos g WHERE id=v_id) IS DISTINCT FROM before THEN
    RAISE EXCEPTION 'processing replay changed original record'; END IF;
 PERFORM public.bc7_payroll_retry_withdrawal(v_id,'QA ambiguous response');
 SELECT to_jsonb(g) INTO before FROM public.gastos g WHERE id=v_id;
 UPDATE public.bc_cuevacoin_vinculos SET activo=false WHERE bc_usuario_id=w;
 IF public.bc7_payroll_registrar_gasto_jornada(s,'SALARIOS',w,'QA retiro',125.50,'QA detalle',k)<>v_id
    OR (SELECT to_jsonb(g) FROM public.gastos g WHERE id=v_id) IS DISTINCT FROM before THEN
    RAISE EXCEPTION 'retry replay changed original record'; END IF;
 rejected:=false;BEGIN
   PERFORM public.bc7_payroll_registrar_gasto_jornada(s,'SALARIOS',w,'QA retiro',126,'QA detalle',k);
 EXCEPTION WHEN unique_violation THEN rejected:=true;END;
 IF NOT rejected THEN RAISE EXCEPTION 'amount substitution accepted';END IF;
 rejected:=false;BEGIN
   PERFORM public.bc7_payroll_registrar_gasto_jornada(s,'OTROS',NULL,'QA retiro',125.50,'QA detalle',k);
 EXCEPTION WHEN unique_violation THEN rejected:=true;END;
 IF NOT rejected THEN RAISE EXCEPTION 'category substitution accepted';END IF;
 v_legacy:=public.bc7_registrar_gasto_jornada(s,'QA legacy',15,NULL,k2);
 rejected:=false;BEGIN
   PERFORM public.bc7_payroll_registrar_gasto_jornada(s,'SALARIOS',w,'QA legacy',15,NULL,k2);
 EXCEPTION WHEN unique_violation THEN rejected:=true;END;
 IF NOT rejected OR (SELECT categoria_nomina FROM public.gastos WHERE id=v_legacy)<>'LEGACY' THEN RAISE EXCEPTION 'legacy expense silently reclassified'; END IF;
 IF (SELECT count(*) FROM public.gastos WHERE idempotency_key=k AND creado_por=w)<>1 THEN RAISE EXCEPTION 'duplicate withdrawal';END IF;
 RAISE NOTICE 'PASS withdrawal replay: original payee, amount, state, metadata and legacy expense preserved';
END $test$;
ROLLBACK;
