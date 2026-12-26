-- Disposable-only functional contract. No production payment or CuevaCoin call.
BEGIN;
DO $test$
DECLARE
 v jsonb; wh uuid:=gen_random_uuid(); owner_id uuid:='20000000-0000-0000-0000-000000000001'; worker_id uuid:=gen_random_uuid();
 ta uuid:=gen_random_uuid();tb uuid:=gen_random_uuid();tc uuid:=gen_random_uuid();td uuid:=gen_random_uuid();te uuid:=gen_random_uuid();
 sa uuid:=gen_random_uuid();sb uuid:=gen_random_uuid();sc uuid:=gen_random_uuid();sd uuid:=gen_random_uuid();se uuid:=gen_random_uuid();
 na uuid:=gen_random_uuid();nb uuid:=gen_random_uuid();nc uuid:=gen_random_uuid();nd uuid:=gen_random_uuid();ne uuid:=gen_random_uuid();
 d date:=(date_trunc('month',now() AT TIME ZONE 'America/Havana')+interval '1 month - 1 day')::date; rr record; rejected boolean; v_missing uuid:=gen_random_uuid(); v_missing_session uuid:=gen_random_uuid(); v_cut uuid; v_tx uuid:=gen_random_uuid(); v_profile uuid:=gen_random_uuid(); v_key uuid;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
 PERFORM set_config('test.bc_admin','true',true);
 v:=public.bc7_payroll_economic_plan(2500,-2000,2000,10000,0,false);
 IF v->>'estado'<>'RESUELTO' OR (v->>'descuento')::numeric<>500 OR (v->>'neto')::numeric<>9500 THEN RAISE EXCEPTION 'partial surplus plan'; END IF;
 v:=public.bc7_payroll_economic_plan(2500,-2000,3000,10000,0,false);
 IF (v->>'descuento')::numeric<>0 OR (v->>'compensacion')::numeric<>2500 THEN RAISE EXCEPTION 'carry surplus plan'; END IF;
 IF public.bc7_payroll_economic_plan(2500,0,5000,10000,0,false)->>'razon'<>'SUCESOR_SIN_SOBRANTE' THEN RAISE EXCEPTION 'missing next surplus gate'; END IF;
 IF public.bc7_payroll_economic_plan(12000,-1000,1000,10000,0,false)->>'razon'<>'FALTANTE_SUPERA_SALARIO' THEN RAISE EXCEPTION 'over salary gate'; END IF;
 IF public.bc7_payroll_economic_plan(100,-50,50,50,0,false)->>'estado'<>'REVISION' THEN RAISE EXCEPTION 'zero credit gate'; END IF;
 IF public.bc7_payroll_economic_plan(NULL,-50,50,50,0,false)->>'razon'<>'EVIDENCIA_INCOMPLETA' THEN RAISE EXCEPTION 'missing evidence gate'; END IF;
 INSERT INTO auth.users(id) VALUES(worker_id);
 INSERT INTO public.usuarios(id,activo,role_id,nombre) VALUES(worker_id,true,'30000000-0000-0000-0000-000000000002','QA worker');
 INSERT INTO public.almacenes(id,nombre,tipo) VALUES(wh,'QA economic fixture','MINORISTA');
 INSERT INTO public.almacen_dependienta_configuracion(almacen_id,usuario_id,activo,salario_porcentaje_permanente,creado_por,actualizado_por) VALUES(wh,worker_id,true,10,owner_id,owner_id);
 PERFORM public.bc7_payroll_economic_activate(wh,d,-300,'QA signed carry-forward');
 -- Already closed synthetic rows are inserted directly; no real turn is updated.
 INSERT INTO public.turnos(id,almacen_id,fecha,estado,estado_maestro,dias_turno,creado_por,created_by)
 VALUES(ta,wh,d,'CERRADO','CERRADO',1,owner_id,owner_id),(tb,wh,d+1,'CERRADO','CERRADO',1,owner_id,owner_id),
 (tc,wh,d+2,'CERRADO','CERRADO',1,owner_id,owner_id),(td,wh,d+3,'CERRADO','CERRADO',1,owner_id,owner_id),
 (te,wh,d+4,'CERRADO','CERRADO',1,owner_id,owner_id);
 FOR rr IN SELECT * FROM (VALUES(ta,sa,d),(tb,sb,d+1),(tc,sc,d+2),(td,sd,d+3),(te,se,d+4)) z(turno,sesion,fecha)
 LOOP
  INSERT INTO public.turno_jornada_programacion(id,turno_id,almacen_id,numero_dia,fecha,trabaja,responsable_id,hora_inicio_prevista,hora_fin_prevista,zona_horaria,estado,creado_por,actualizado_por)
  VALUES(rr.sesion,rr.turno,wh,1,rr.fecha,true,worker_id,'07:00','23:00','America/Havana','PROGRAMADA',owner_id,owner_id);
  INSERT INTO public.turno_sesiones(id,turno_id,almacen_id,numero_dia,bloque,fecha,estado,jornada_programacion_id)
  VALUES(rr.sesion,rr.turno,wh,1,'JORNADA',rr.fecha,'COMPLETADA',rr.sesion);
 END LOOP;
 FOR rr IN SELECT * FROM (VALUES(na,ta,sa,NULL::uuid,d,2500::numeric,10000::numeric),
 (nb,tb,sb,tc,d+1,-2000,10000),(nc,tc,sc,td,d+2,1800,10000),
 (nd,td,sd,te,d+3,0,10000),(ne,te,se,NULL::uuid,d+4,0,10000)) z(id,turno,sesion,sucesor,fecha,diff,salary)
 LOOP
 INSERT INTO public.bc_nomina_salarios(id,turno_id,almacen_id,usuario_id,fecha_inicio,fecha_fin,ventas_total,salario_bruto,descuentos_aprobados,salario_neto,snapshot,estado,sucesor_turno_id)
 VALUES(rr.id,rr.turno,wh,worker_id,rr.fecha,rr.fecha,20000,rr.salary,0,rr.salary,
 jsonb_build_object('sesiones',jsonb_build_array(jsonb_build_object('id',rr.sesion,'fecha',rr.fecha,'liquidacion',
 jsonb_build_object('calculable',true,'diferencia',rr.diff,'lineas',jsonb_build_array(jsonb_build_object('bajas_aprobadas',2,'costo_unitario_estimado',20)))))),CASE WHEN rr.sucesor IS NULL THEN 'RETENIDO' ELSE 'LISTO_PARA_PAGO' END,rr.sucesor);
 PERFORM public.bc7_payroll_economic_capture(rr.turno);
 END LOOP;
 -- Synthetic retained salary: an approved monthly row is not itself a CuevaCoin credit.
 rejected:=false;
 BEGIN PERFORM public.bc7_payroll_begin_credit(ne); EXCEPTION WHEN check_violation THEN rejected:=true; END;
 IF NOT rejected OR (SELECT estado FROM public.bc_nomina_salarios WHERE id=ne)<>'RETENIDO'
    OR (SELECT cuevacoin_transaccion_id FROM public.bc_nomina_salarios WHERE id=ne) IS NOT NULL THEN
   RAISE EXCEPTION 'retained synthetic salary must remain unpaid';
 END IF;
 -- Real predecessor gate: no accepted handover means no release.
 IF public.bc7_payroll_unlock_predecessor(tb)<>0 OR (SELECT estado FROM public.bc_nomina_salarios WHERE id=na)<>'RETENIDO' THEN
   RAISE EXCEPTION 'no handover must not release salary';
 END IF;
 INSERT INTO public.turno_jornada_inventario_cortes(turno_sesion_id,tipo,estado,creado_por,confirmado_por,observacion)
 VALUES(sa,'FINAL','CONFIRMADO',owner_id,owner_id,'QA final handover') RETURNING id INTO v_cut;
 INSERT INTO public.turno_jornada_inventario_entregas(almacen_id,turno_id,origen_sesion_id,origen_corte_id,destino_sesion_id,fecha_destino,estado,creado_por)
 VALUES(wh,ta,sa,v_cut,sb,d+1,'ACEPTADA',owner_id);
 IF public.bc7_payroll_unlock_predecessor(tb)<>1 THEN RAISE EXCEPTION 'accepted successor did not unlock';END IF;
 SELECT to_jsonb(r) INTO v FROM public.bc_payroll_economic_resolution r WHERE salario_id=na;
 IF v->>'estado'<>'RESUELTO' OR (v->>'compensacion')::numeric<>2300 OR (v->>'descuento_automatico')::numeric<>200
 OR (SELECT salario_neto FROM public.bc_nomina_salarios WHERE id=na)<>9800 THEN RAISE EXCEPTION 'actual allocation %',v;END IF;
 PERFORM public.bc7_payroll_economic_resolve(na,false,0,NULL);
 IF (SELECT sum(importe) FROM public.bc_payroll_economic_allocation WHERE salario_id=na)<>2300 OR
 (SELECT descuentos_aprobados FROM public.bc_nomina_salarios WHERE id=na)<>200 THEN RAISE EXCEPTION 'replay duplicated deduction'; END IF;
 v:=public.bc7_payroll_economic_resolve(nb,false,0,NULL);
 IF v->>'estado'<>'RESUELTO' OR (v->>'descuento')::numeric<>0 THEN RAISE EXCEPTION 'surplus turn gets full salary %',v;END IF;
 v:=public.bc7_payroll_economic_resolve(nc,false,0,NULL);
 IF v->>'razon'<>'SUCESOR_SIN_SOBRANTE' OR (SELECT estado FROM public.bc_nomina_salarios WHERE id=nc)<>'REVISION_MANUAL' THEN RAISE EXCEPTION 'no next surplus hold %',v; END IF;
 v:=public.bc7_payroll_economic_resolve(nd,false,0,NULL);
 IF v->>'razon'<>'REVISION_ANTERIOR_PENDIENTE' THEN RAISE EXCEPTION 'earlier review must stop later automatic flow %',v; END IF;
 rejected:=false;
 BEGIN PERFORM public.bc7_payroll_begin_credit(nc); EXCEPTION WHEN check_violation THEN rejected:=true;END;
 IF NOT rejected THEN RAISE EXCEPTION 'credit bypass';END IF;
 v:=public.bc7_payroll_economic_review(nc,0,'QA confirmed review');
 IF v->>'estado'<>'RESUELTO' OR (v->>'descuento')::numeric<>1800 THEN RAISE EXCEPTION 'manual resolution / no double surplus %',v;END IF;
 IF (SELECT estado FROM public.bc_nomina_salarios WHERE id=nd)<>'LISTO_PARA_PAGO' THEN RAISE EXCEPTION 'subsequent flow did not resume';END IF;
 IF has_table_privilege('authenticated','public.bc_payroll_economic_allocation','INSERT') OR
 has_function_privilege('authenticated','public.bc7_payroll_economic_resolve(uuid,boolean,numeric,text)','EXECUTE') OR
 has_function_privilege('authenticated','public.bc7_payroll_begin_credit_before_economic(uuid)','EXECUTE') OR
 has_function_privilege('anon','public.bc7_payroll_economic_month(date)','EXECUTE') THEN RAISE EXCEPTION 'ACL bypass';END IF;
 -- Only an approved net reaches the EXISTING credit bridge. Stub completion is
 -- entirely within the disposable DB; no external CuevaCoin endpoint is used.
 INSERT INTO public.bc_cuevacoin_vinculos(bc_usuario_id,cc_perfil_id,confirmado_por,activo)
 VALUES(worker_id,v_profile,owner_id,true);
 v:=public.bc7_payroll_begin_credit(na);
 v_key:=(v->>'idempotency_key')::uuid;
 IF (v->>'monto')::numeric<>9800 OR (v->>'cc_perfil_id')::uuid<>v_profile THEN RAISE EXCEPTION 'credit net mismatch %',v;END IF;
 v:=public.bc7_payroll_begin_credit(na);
 IF (v->>'idempotency_key')::uuid<>v_key OR (v->>'monto')::numeric<>9800 THEN RAISE EXCEPTION 'credit retry changed';END IF;
 -- A mapping change cannot redirect a prepared transfer, including after retry resets state.
 UPDATE public.bc_cuevacoin_vinculos SET cc_perfil_id=gen_random_uuid() WHERE bc_usuario_id=worker_id;
 rejected:=false;
 BEGIN PERFORM public.bc7_payroll_begin_credit(na); EXCEPTION WHEN check_violation THEN rejected:=true;END;
 IF NOT rejected THEN RAISE EXCEPTION 'processing retry redirected payee'; END IF;
 PERFORM public.bc7_payroll_retry_credit(na,'QA external confirmation uncertain');
 rejected:=false;
 BEGIN PERFORM public.bc7_payroll_begin_credit(na); EXCEPTION WHEN check_violation THEN rejected:=true;END;
 IF NOT rejected OR (SELECT cuevacoin_perfil_id FROM public.bc_nomina_salarios WHERE id=na) IS DISTINCT FROM v_profile THEN
   RAISE EXCEPTION 'ready retry redirected frozen payee'; END IF;
 UPDATE public.bc_cuevacoin_vinculos SET cc_perfil_id=v_profile,activo=false WHERE bc_usuario_id=worker_id;
 rejected:=false;
 BEGIN PERFORM public.bc7_payroll_begin_credit(na); EXCEPTION WHEN check_violation THEN rejected:=true;END;
 IF NOT rejected THEN RAISE EXCEPTION 'retry accepted inactive link'; END IF;
 UPDATE public.bc_cuevacoin_vinculos SET activo=true WHERE bc_usuario_id=worker_id;
 v:=public.bc7_payroll_begin_credit(na);
 IF (v->>'cc_perfil_id')::uuid<>v_profile OR (v->>'idempotency_key')::uuid<>v_key OR (v->>'monto')::numeric<>9800 THEN
   RAISE EXCEPTION 'restored original retry changed transaction identity'; END IF;
 PERFORM public.bc7_payroll_finish_credit(na,v_tx);
 v:=public.bc7_payroll_begin_credit(na);
 IF v->>'ya_pagado'<>'true' OR (v->>'transaccion_id')::uuid<>v_tx THEN RAISE EXCEPTION 'paid retry not idempotent';END IF;
 v:=public.bc7_payroll_economic_month(d);
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v->'filas') x WHERE x->>'salario_id'=na::text AND (x->>'descuento_automatico')::numeric=200 AND x->>'ganancia_limpia' IS NULL) THEN RAISE EXCEPTION 'monthly audit row %',v;END IF;
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v->'almacenes') x WHERE x->>'almacen_id'=wh::text AND (x->>'saldo_cierre')::numeric=2000) THEN RAISE EXCEPTION 'month A balance %',v;END IF;
 v:=public.bc7_payroll_economic_month(d+1);
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v->'almacenes') x WHERE x->>'almacen_id'=wh::text AND (x->>'saldo_apertura')::numeric=2000 AND (x->>'saldo_cierre')::numeric=0 AND (x->>'sobrante_disponible')::numeric=0) THEN RAISE EXCEPTION 'month B carry %',v;END IF;
 INSERT INTO public.turnos(id,almacen_id,fecha,estado,estado_maestro,dias_turno,creado_por,created_by)
 VALUES(v_missing,wh,d+5,'CERRADO','CERRADO',1,owner_id,owner_id);
 INSERT INTO public.turno_jornada_programacion(id,turno_id,almacen_id,numero_dia,fecha,trabaja,responsable_id,hora_inicio_prevista,hora_fin_prevista,zona_horaria,estado,creado_por,actualizado_por)
 VALUES(v_missing_session,v_missing,wh,1,d+5,true,worker_id,'07:00','23:00','America/Havana','PROGRAMADA',owner_id,owner_id);
 INSERT INTO public.turno_sesiones(id,turno_id,almacen_id,numero_dia,bloque,fecha,estado,jornada_programacion_id)
 VALUES(v_missing_session,v_missing,wh,1,'JORNADA',d+5,'COMPLETADA',v_missing_session);
 IF NOT public.bc7_payroll_economic_has_gap(wh,d,d+6) THEN RAISE EXCEPTION 'missing closed wage not detected'; END IF;
 v:=public.bc7_payroll_economic_month(d+1);
 IF (v->'cobertura'->>'turnos_sin_nomina')::int<1 OR NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v->'almacenes') x WHERE x->>'almacen_id'=wh::text AND x->>'saldo_cierre' IS NULL) THEN RAISE EXCEPTION 'coverage gap not exposed %',v; END IF;
 RAISE NOTICE 'PASS economic policy: partial and accumulated surplus, replay, blocked next turn, manual review, credit guard, monthly read and ACLs';
END $test$;
ROLLBACK;
