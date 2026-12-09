-- Disposable PostgreSQL only. No external payments or production fixtures.
BEGIN;
-- The old disposable cash-handover fixture omits fields already present in LIVE.
-- Extend only this rolled-back test schema to exercise the real payroll producer.
ALTER TABLE public.turno_descuentos ADD COLUMN IF NOT EXISTS usuario_id uuid,
 ADD COLUMN IF NOT EXISTS moneda text NOT NULL DEFAULT 'CUP',
 ADD COLUMN IF NOT EXISTS motivo text,
 ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
DO $test$
DECLARE owner_id uuid:='20000000-0000-0000-0000-000000000001';
 worker_id uuid:='20000000-0000-0000-0000-000000000003';
 prod uuid:='31000000-0000-0000-0000-000000000001';
 wh uuid:=gen_random_uuid(); t uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); s uuid:=gen_random_uuid();
 tr uuid:=gen_random_uuid(); ic uuid:=gen_random_uuid(); fc uuid:=gen_random_uuid(); b1 uuid; b2 uuid;
 d date:=(now() AT TIME ZONE 'America/Havana')::date;
 start_at timestamptz:=now()-interval '1 hour'; end_at timestamptz:=now()+interval '1 hour';
 j jsonb; r jsonb; rep jsonb; k uuid:=gen_random_uuid(); rejected boolean; e jsonb; frozen jsonb;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
 PERFORM set_config('test.bc_admin','true',true);
 INSERT INTO auth.users(id) VALUES(worker_id) ON CONFLICT(id) DO NOTHING;
 INSERT INTO public.usuarios(id,activo,role_id,nombre) VALUES(worker_id,true,'30000000-0000-0000-0000-000000000002','QA worker') ON CONFLICT(id) DO NOTHING;
 INSERT INTO public.almacenes(id,nombre,tipo,activo) VALUES(wh,'QA BC25 synthetic','minorista',true);
 INSERT INTO public.almacen_dependienta_configuracion(almacen_id,usuario_id,activo,salario_porcentaje_permanente,creado_por,actualizado_por) VALUES(wh,worker_id,true,5,owner_id,owner_id);
 PERFORM public.bc7_payroll_economic_activate(wh,d,99,'QA opening shortage only');
 INSERT INTO public.turnos(id,usuario_id,usuario_nombre,almacen_id,fecha,estado,estado_maestro,dias_turno,creado_por,created_by,apertura_real)
 VALUES(t,owner_id,'QA',wh,d,'ABIERTO','EN_CURSO',1,owner_id,owner_id,start_at);
 INSERT INTO public.turno_jornada_programacion(id,turno_id,almacen_id,numero_dia,fecha,fecha_fin,trabaja,responsable_id,hora_inicio_prevista,hora_fin_prevista,zona_horaria,estado,creado_por,actualizado_por,salario_porcentaje)
 VALUES(p,t,wh,1,d,d,true,worker_id,'07:00','23:00','America/Havana','PROGRAMADA',owner_id,owner_id,5);
 INSERT INTO public.turno_sesiones(id,turno_id,almacen_id,numero_dia,bloque,fecha,estado,jornada_programacion_id)
 VALUES(s,t,wh,1,'JORNADA',d,'EN_CURSO',p);
 INSERT INTO public.turno_asignaciones(turno_sesion_id,turno_id,usuario_id,asignado_por) VALUES(s,t,worker_id,owner_id);
 INSERT INTO public.turno_tramos(id,turno_id,turno_sesion_id,usuario_id,tipo,estado,inicio_at)
 VALUES(tr,t,s,worker_id,'NORMAL','ACTIVO',start_at);
 UPDATE public.productos SET precio_normal=10,costo_unitario_referencia=4 WHERE id=prod;
 IF NOT FOUND THEN RAISE EXCEPTION 'missing synthetic product'; END IF;
 INSERT INTO public.turno_jornada_inventario_cortes(id,turno_sesion_id,tipo,estado,creado_por,confirmado_por,creado_en,confirmado_en,observacion)
 VALUES(ic,s,'INICIAL','CONFIRMADO',worker_id,worker_id,start_at,start_at,'QA');
 INSERT INTO public.turno_jornada_inventario_lineas(corte_id,producto_id,cantidad_contada,stock_sistema) VALUES(ic,prod,10,10);
 INSERT INTO public.bajas(almacen_id,producto_id,cantidad,motivo,estado,creado_por,turno_sesion_id,turno_tramo_id,fecha_revision)
 VALUES(wh,prod,1,'QA first price','APROBADA',worker_id,s,tr,now()) RETURNING id INTO b1;
 UPDATE public.productos SET precio_normal=20 WHERE id=prod;
 INSERT INTO public.bajas(almacen_id,producto_id,cantidad,motivo,estado,creado_por,turno_sesion_id,turno_tramo_id,fecha_revision)
 VALUES(wh,prod,2,'QA second price','APROBADA',worker_id,s,tr,now()) RETURNING id INTO b2;
 IF (SELECT bc_precio_venta_registro FROM public.bajas WHERE id=b1) IS DISTINCT FROM 10
 OR (SELECT bc_precio_venta_registro FROM public.bajas WHERE id=b2) IS DISTINCT FROM 20 THEN RAISE EXCEPTION 'BC25 prices not captured independently'; END IF;
 rejected:=false;
 BEGIN UPDATE public.bajas SET bc_precio_venta_registro=99 WHERE id=b1; EXCEPTION WHEN insufficient_privilege THEN rejected:=true; END;
 IF NOT rejected THEN RAISE EXCEPTION 'BC25 captured evidence mutable';END IF;
 -- Only the test DB fabricates already-confirmed withdrawal evidence.
 PERFORM set_config('bc.payroll_internal_write','1',true);
 INSERT INTO public.gastos(almacen_id,concepto,monto,estado,creado_por,turno_sesion_id,turno_tramo_id,categoria_nomina)
 VALUES(wh,'QA ordinary',5,'APROBADO',worker_id,s,tr,'OTROS');
 INSERT INTO public.gastos(almacen_id,concepto,monto,estado,creado_por,turno_sesion_id,turno_tramo_id,categoria_nomina,beneficiario_usuario_id,cuevacoin_perfil_id,cuevacoin_transaccion_id,cuevacoin_pago_estado)
 VALUES(wh,'QA salary withdrawal',10,'APROBADO',worker_id,s,tr,'SALARIOS',worker_id,gen_random_uuid(),gen_random_uuid(),'APLICADO');
 PERFORM set_config('bc.payroll_internal_write','0',true);
 INSERT INTO public.turno_jornada_entregas_diarias(turno_sesion_id,turno_tramo_id,almacen_id,fecha,monto_declarado,monto_aprobado,estado,creado_por,revisado_por,fecha_revision,idempotency_key)
 VALUES(s,tr,wh,d,45,45,'APROBADA',worker_id,owner_id,now(),gen_random_uuid());
 INSERT INTO public.turno_jornada_inventario_cortes(id,turno_sesion_id,tipo,estado,creado_por,confirmado_por,creado_en,confirmado_en,observacion)
 VALUES(fc,s,'FINAL','CONFIRMADO',worker_id,worker_id,end_at,end_at,'QA');
 INSERT INTO public.turno_jornada_inventario_lineas(corte_id,producto_id,cantidad_contada,stock_sistema) VALUES(fc,prod,3,3);
 INSERT INTO public.turno_jornada_valores_correcciones(turno_sesion_id,producto_id,costo_unitario,comentario,creado_por)
 VALUES(s,prod,4,'QA certified historical cost',owner_id);
 INSERT INTO public.turno_jornada_precio_tramos(turno_sesion_id,producto_id,cantidad,precio_unitario,comentario,creado_por)
 VALUES(s,prod,2,10,'QA sales tranche A',owner_id),(s,prod,2,20,'QA sales tranche B',owner_id);
 rep:=public.bc7_obtener_revision_jornada(t);
 j:=rep->'sesiones'->0->'liquidacion';
 IF j->>'ganancia_limpia_estado' IS DISTINCT FROM 'COMPLETA'
 OR (j->>'ventas_estimadas')::numeric IS DISTINCT FROM 60
 OR (j->>'ganancia_bruta_parcial')::numeric IS DISTINCT FROM 44
 OR (j->>'bajas_venta')::numeric IS DISTINCT FROM 50
 OR (j->>'salario_devengado_ganancia')::numeric IS DISTINCT FROM 3
 OR (j->>'gastos_operativos_aprobados')::numeric IS DISTINCT FROM 5
 OR (j->>'retiros_salarios_aprobados')::numeric IS DISTINCT FROM 10
 OR (j->>'ganancia_limpia')::numeric IS DISTINCT FROM -14
 OR (j->>'diferencia')::numeric IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'BC25 integrated calculation %',j; END IF;
 -- An explicit owner correction may supersede the captured evidence, but cannot mutate it.
 PERFORM set_config('request.jwt.claim.sub',worker_id::text,true);
 PERFORM set_config('test.bc_admin','false',true);
 rejected:=false;
 BEGIN PERFORM public.bc25_certificar_precio_baja(s,b1,12,'QA not authorized',k); EXCEPTION WHEN insufficient_privilege THEN rejected:=true;END;
 IF NOT rejected THEN RAISE EXCEPTION 'BC25 worker could certify';END IF;
 PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
 PERFORM set_config('test.bc_admin','true',true);
 r:=public.bc25_certificar_precio_baja(s,b1,12,'QA source verified',k);
 IF (public.bc25_certificar_precio_baja(s,b1,12,'QA source verified',k)->>'id') IS DISTINCT FROM r->>'id' THEN RAISE EXCEPTION 'BC25 cert replay'; END IF;
 j:=public.bc7_obtener_revision_jornada_rectificada(t)->'sesiones'->0->'liquidacion';
 IF (j->>'bajas_venta')::numeric IS DISTINCT FROM 52 OR (j->>'ganancia_limpia')::numeric IS DISTINCT FROM -16 THEN RAISE EXCEPTION 'BC25 rectified report %',j;END IF;
 -- Freeze through the actual approval trigger; later reports read the frozen evidence.
 UPDATE public.turno_tramos SET estado='COMPLETADO',fin_at=now() WHERE id=tr;
 UPDATE public.turno_sesiones SET estado='COMPLETADA' WHERE id=s;
 UPDATE public.turnos SET estado='CERRADO',estado_maestro='CERRADO' WHERE id=t;
 SELECT snapshot INTO frozen FROM public.bc_nomina_salarios WHERE turno_id=t AND usuario_id=worker_id;
 IF (frozen->'sesiones'->0->'liquidacion'->>'ganancia_limpia')::numeric IS DISTINCT FROM -16 THEN RAISE EXCEPTION 'BC25 frozen producer %',frozen; END IF;
 r:=public.bc7_payroll_economic_month(d);
 IF NOT EXISTS(SELECT 1 FROM jsonb_array_elements(r->'filas') x WHERE x->>'turno_id'=t::text AND (x->>'ganancia_limpia')::numeric=-16 AND (x->>'bajas_venta')::numeric=52) THEN RAISE EXCEPTION 'BC25 monthly snapshot missing %',r; END IF;
 rejected:=false;
 BEGIN PERFORM public.bc25_certificar_precio_baja(s,b2,40,'QA closed rejection',gen_random_uuid()); EXCEPTION WHEN check_violation THEN rejected:=true;END;
 IF NOT rejected THEN RAISE EXCEPTION 'BC25 post-close certification allowed';END IF;
 IF has_function_privilege('anon','public.bc25_certificar_precio_baja(uuid,uuid,numeric,text,uuid)','EXECUTE') OR
 has_table_privilege('authenticated','private.bc25_baja_precio_certificaciones','INSERT') THEN RAISE EXCEPTION 'BC25 certification ACL'; END IF;
 RAISE NOTICE 'BC25_PRICE_EVIDENCE_AND_FREEZE_PASS';
END $test$;
ROLLBACK;
