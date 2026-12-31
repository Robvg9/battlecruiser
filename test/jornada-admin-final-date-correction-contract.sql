\set ON_ERROR_STOP on
-- Execute only after loading operator-nine-fixture.sql in an isolated database.
CREATE ROLE service_role NOLOGIN;

ALTER TABLE public.turno_jornada_inventario_entregas ADD COLUMN id uuid DEFAULT gen_random_uuid();
CREATE TABLE public.turno_jornada_inventario_recepciones(entrega_id uuid,recibido_en timestamptz);
CREATE TABLE public.turno_jornada_entregas_diarias(turno_sesion_id uuid,almacen_id uuid,fecha date);
CREATE TABLE public.ventas(almacen_id uuid,turno_sesion_id uuid,turno_tramo_id uuid,fecha timestamptz);
CREATE TABLE public.turno_jornada_entradas_vinculadas(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),turno_sesion_id uuid,transferencia_id uuid);
CREATE TABLE public.turno_jornada_entradas_lineas_vinculadas(entrada_vinculada_id uuid REFERENCES public.turno_jornada_entradas_vinculadas(id),transferencia_linea_id uuid);
CREATE TABLE public.transferencias_lineas(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),transferencia_id uuid,producto_id uuid,cantidad numeric);
CREATE TABLE public.turno_jornada_precio_tramos(turno_sesion_id uuid,creado_en timestamptz);
CREATE TABLE public.productos_valores_historial(turno_sesion_id uuid,effective_at timestamptz);
CREATE TABLE public.turno_jornada_inventario_correcciones(turno_sesion_id uuid,creado_en timestamptz);
CREATE TABLE public.turno_jornada_valores_correcciones(turno_sesion_id uuid,creado_en timestamptz);
CREATE TABLE public.transferencias(almacen_origen_id uuid,almacen_destino_id uuid,turno_sesion_id uuid,fecha timestamptz,id uuid PRIMARY KEY DEFAULT gen_random_uuid(),creado_por uuid,estado text,recibido_por uuid);
CREATE TABLE public.vales_salida(almacen_id uuid,turno_sesion_id uuid,fecha timestamptz,creado_por uuid);
CREATE TABLE public.gastos(almacen_id uuid,turno_sesion_id uuid,creado_en timestamptz,fecha_revision timestamptz);
CREATE TABLE public.reinversiones(almacen_id uuid,turno_sesion_id uuid,fecha timestamptz,creado_en timestamptz,fecha_revision timestamptz);
CREATE TABLE public.bajas(almacen_id uuid,turno_sesion_id uuid,creado_en timestamptz,fecha_revision timestamptz,solicitud_id uuid,turno_tramo_id uuid);
CREATE TABLE public.bajas_solicitudes(almacen_id uuid,creado_en timestamptz,fecha_revision timestamptz,id uuid DEFAULT gen_random_uuid());
CREATE TABLE public.mermas(almacen_id uuid,creado_en timestamptz,fecha_revision timestamptz);
CREATE TABLE public.movimientos_caja(almacen_id uuid,turno_sesion_id uuid,creado_en timestamptz);
CREATE TABLE public.turno_jornada_cambios_precio(turno_sesion_id uuid,creado_en timestamptz,confirmado_en timestamptz);
CREATE TABLE public.test_ambiguous(turno_sesion_id uuid);
CREATE TABLE public.bc7_transfer_receipt_responses(link_id uuid PRIMARY KEY REFERENCES public.turno_jornada_entradas_vinculadas(id) ON DELETE RESTRICT, responsible_id uuid, snapshot jsonb, received jsonb, discrepancy boolean, responded_at timestamptz, reviewed_at timestamptz,reviewed_by uuid,review_note text);
CREATE TABLE public.turno_jornada_rectificaciones_inventario_post_cierre(turno_sesion_id uuid,transferencia_linea_id uuid);
ALTER TABLE public.turno_jornada_programacion ADD COLUMN hora_inicio_prevista time DEFAULT '07:00';
\ir ../supabase/migrations/20261230120000_jornada_admin_final_date_correction.sql
\ir ../supabase/migrations/20261230190000_jornada_atribucion_recepcion_lotes.sql
DO $test$
DECLARE
 a uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); wh uuid:=gen_random_uuid();
 t uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); tr uuid:=gen_random_uuid();
 nt uuid:=gen_random_uuid(); np uuid:=gen_random_uuid(); ns uuid:=gen_random_uuid(); ntr uuid:=gen_random_uuid();
 k uuid:=gen_random_uuid(); d date:='2026-12-28'; old date:='2026-12-30'; corrected date:='2026-12-29';
 day30 timestamptz:='2026-12-30 12:00:00-05'; day29 timestamptz:='2026-12-29 12:00:00-05';
 preview jsonb; result jsonb; sess jsonb; tranche jsonb; sales jsonb; stmt text;
BEGIN
 PERFORM set_config('test.uid',a::text,false); PERFORM set_config('test.admin','yes',false);
 INSERT INTO public.usuarios VALUES(a,'Synthetic admin'),(w,'Synthetic worker');
 INSERT INTO public.almacenes VALUES(wh,'Synthetic warehouse','minorista');
 INSERT INTO public.turnos(id,estado,estado_maestro,fecha,dias_turno) VALUES(t,'ABIERTO','EN_CURSO',d,3),(nt,'ABIERTO','EN_CURSO',old,1);
 INSERT INTO public.turno_jornada_programacion(id,turno_id,almacen_id,numero_dia,fecha,fecha_fin,trabaja,responsable_id,hora_fin_prevista,zona_horaria,estado)
 VALUES(p,t,wh,1,d,old,true,w,'23:00','America/Havana','PROGRAMADA');
 -- Synthetic historical data: only the fixture creates the legacy overlap.
 ALTER TABLE public.turno_jornada_programacion DISABLE TRIGGER no_overlap;
 INSERT INTO public.turno_jornada_programacion(id,turno_id,almacen_id,numero_dia,fecha,fecha_fin,trabaja,responsable_id,hora_fin_prevista,zona_horaria,estado)
 VALUES(np,nt,wh,1,old,old,true,w,'23:00','America/Havana','PROGRAMADA');
 ALTER TABLE public.turno_jornada_programacion ENABLE TRIGGER no_overlap;
 INSERT INTO public.turno_sesiones(id,turno_id,almacen_id,numero_dia,bloque,fecha,estado,jornada_programacion_id)
 VALUES(s,t,wh,1,'JORNADA',d,'EN_CURSO',p),(ns,nt,wh,1,'JORNADA',old,'EN_CURSO',np);
 INSERT INTO public.turno_tramos(id,turno_sesion_id,turno_id,usuario_id,estado) VALUES(tr,s,t,w,'ACTIVO'),(ntr,ns,nt,w,'ACTIVO');
 INSERT INTO public.turno_jornada_inventario_cortes VALUES(s,'INICIAL','CONFIRMADO');
 INSERT INTO public.ventas VALUES(wh,s,tr,day29),(wh,ns,ntr,day30);
 INSERT INTO public.turno_jornada_inventario_correcciones VALUES(ns,day30);
 INSERT INTO public.movimientos_caja VALUES(wh,ns,day30);
 UPDATE public.turno_tramos SET inicio_at=day29-interval '1 day',fin_at=day30-interval '6 hours' WHERE id=tr;
 UPDATE public.turno_tramos SET inicio_at=day30-interval '4 hours' WHERE id=ntr;
 INSERT INTO public.compras(almacen_id,usuario_id,fecha) VALUES(wh,w,day30);
 INSERT INTO public.turno_jornada_confirmaciones VALUES(s,true,false,false);
 SELECT to_jsonb(z) INTO sess FROM public.turno_sesiones z WHERE id=s;
 SELECT to_jsonb(z) INTO tranche FROM public.turno_tramos z WHERE id=tr;
 SELECT jsonb_agg(to_jsonb(z) ORDER BY fecha) INTO sales FROM public.ventas z;
 preview:=public.bc7_admin_previsualizar_fecha_final_jornada(s,old,corrected);
 IF preview->>'permitido'<>'true' THEN RAISE EXCEPTION 'Successor must not block: %',preview; END IF;
 IF (SELECT fecha_fin FROM public.turno_jornada_programacion WHERE id=p)<>old OR EXISTS(SELECT 1 FROM public.turno_jornada_eventos) THEN RAISE EXCEPTION 'Preview wrote data'; END IF;
 -- Reproduce anonymized production case: operation on 29, administrative approval on 30.
 WITH solicitud AS (INSERT INTO public.bajas_solicitudes(almacen_id,creado_en,fecha_revision) VALUES(wh,day29,day30) RETURNING id)
 INSERT INTO public.bajas(almacen_id,turno_sesion_id,creado_en,fecha_revision,solicitud_id,turno_tramo_id)
 SELECT wh,s,day29,day30,id,tr FROM solicitud;
 preview:=public.bc7_admin_previsualizar_fecha_final_jornada(s,old,corrected);
 IF preview->>'permitido'<>'true' THEN RAISE EXCEPTION 'Retained operation with later review must pass: %',preview; END IF;
 DELETE FROM public.bajas WHERE turno_sesion_id=s AND creado_en=day29;
 DELETE FROM public.bajas_solicitudes WHERE almacen_id=wh AND creado_en=day29;
 RAISE NOTICE 'PASS retained operation day 29 reviewed day 30';
 FOREACH stmt IN ARRAY ARRAY[
 'INSERT INTO public.ventas VALUES($1,$2,$3,$4)',
 'INSERT INTO public.ventas VALUES($1,NULL,NULL,$4)',
 'INSERT INTO public.ventas VALUES($1,gen_random_uuid(),NULL,$4)',
 'INSERT INTO public.ventas VALUES($1,$5,$3,$4)',
 'INSERT INTO public.turno_jornada_inventario_correcciones VALUES($2,$4)',
 'INSERT INTO public.movimientos_caja VALUES($1,$2,$4)',
 'INSERT INTO public.gastos(almacen_id,turno_sesion_id,creado_en) VALUES($1,$2,$4)',
 'INSERT INTO public.reinversiones(almacen_id,turno_sesion_id,fecha) VALUES($1,$2,$4)',
 'INSERT INTO public.bajas(almacen_id,turno_sesion_id,creado_en) VALUES($1,$2,$4)',
 'INSERT INTO public.mermas(almacen_id,creado_en) VALUES($1,$4)',
 'INSERT INTO public.bajas_solicitudes(almacen_id,creado_en) VALUES($1,$4)',
 'INSERT INTO public.transferencias(almacen_origen_id,turno_sesion_id,fecha) VALUES($1,$2,$4)',
 'INSERT INTO public.vales_salida(almacen_id,turno_sesion_id,fecha) VALUES($1,$2,$4)',
 'INSERT INTO public.compras(almacen_id,fecha) VALUES($1,$4)',
 'INSERT INTO public.turno_jornada_cambios_precio(turno_sesion_id,creado_en) VALUES($2,$4)',
 'INSERT INTO public.turno_jornada_entregas_diarias VALUES($2,$1,$4::date)',
 'INSERT INTO public.test_ambiguous VALUES($2)',
 'INSERT INTO public.turno_jornada_inventario_cortes VALUES($2,''FINAL'',''CONFIRMADO'')',
 'INSERT INTO public.turno_jornada_conteos_caja VALUES($2)',
 'INSERT INTO public.turno_declaraciones VALUES($2)',
 'INSERT INTO public.bc_nomina_salarios VALUES($6,''{}''::jsonb)'
 ] LOOP
  BEGIN
   EXECUTE stmt USING wh,s,tr,day30,ns,t;
   preview:=public.bc7_admin_previsualizar_fecha_final_jornada(s,old,corrected);
   IF preview->>'permitido'<>'false' THEN RAISE EXCEPTION 'Missed blocking case %: %',stmt,preview; END IF;
   BEGIN
    PERFORM public.bc7_admin_corregir_fecha_final_jornada(s,old,corrected,'Must fail',gen_random_uuid());
    RAISE EXCEPTION 'Write accepted blocked case %',stmt;
   EXCEPTION WHEN check_violation THEN NULL; END;
   IF (SELECT fecha_fin FROM public.turno_jornada_programacion WHERE id=p)<>old OR EXISTS(SELECT 1 FROM public.turno_jornada_eventos) THEN RAISE EXCEPTION 'Blocked update wrote data'; END IF;
   RAISE EXCEPTION 'rollback synthetic case' USING ERRCODE='ZX001';
  EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
 END LOOP;
 PERFORM set_config('test.admin','no',false);
 BEGIN
  PERFORM public.bc7_admin_previsualizar_fecha_final_jornada(s,old,corrected);
  RAISE EXCEPTION 'Nonadmin accepted';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 PERFORM set_config('test.admin','yes',false);
 result:=public.bc7_admin_corregir_fecha_final_jornada(s,old,corrected,'Correct attribution only',k);
 IF result IS DISTINCT FROM public.bc7_admin_corregir_fecha_final_jornada(s,old,corrected,'Correct attribution only',k)
 OR (SELECT fecha_fin FROM public.turno_jornada_programacion WHERE id=p)<>corrected
 OR (SELECT dias_turno FROM public.turnos WHERE id=t)<>2
 OR (SELECT to_jsonb(z) FROM public.turno_sesiones z WHERE id=s) IS DISTINCT FROM sess
 OR (SELECT to_jsonb(z) FROM public.turno_tramos z WHERE id=tr) IS DISTINCT FROM tranche
 OR (SELECT jsonb_agg(to_jsonb(z) ORDER BY fecha) FROM public.ventas z) IS DISTINCT FROM sales
 OR (SELECT fecha_fin FROM public.turno_jornada_programacion WHERE id=np)<>old
 OR NOT EXISTS(SELECT 1 FROM public.turno_jornada_confirmaciones c WHERE c.turno_sesion_id=s AND c.gastos_completado)
 OR (SELECT count(*) FROM public.turno_jornada_eventos)<>1 THEN RAISE EXCEPTION 'Preservation or idempotency failed'; END IF;
 BEGIN
   PERFORM public.bc7_admin_corregir_fecha_final_jornada(s,old,corrected,'Different payload',k);
   RAISE EXCEPTION 'Reused key accepted';
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM <> 'Identificador reutilizado con otros datos' THEN RAISE; END IF;
 END;
 IF has_function_privilege('anon','public.bc7_admin_corregir_fecha_final_jornada(uuid,date,date,text,uuid,uuid[])','EXECUTE') OR
    has_function_privilege('authenticated','private.bc7_admin_fecha_final_preflight(uuid,date,date,boolean,uuid[])','EXECUTE') THEN
   RAISE EXCEPTION 'Unexpected direct RPC access';
 END IF;
END
$test$;
SELECT 'PASS: successor preserved, 21 blocked cases and retained review, admin-only, read-only preview, atomic update, idempotency and RPC access' AS contract_result;

DO $transfer_test$
DECLARE
 a uuid:=gen_random_uuid(); w uuid:=gen_random_uuid(); wh uuid:=gen_random_uuid(); origin uuid:=gen_random_uuid();
 t uuid:=gen_random_uuid(); p uuid:=gen_random_uuid(); s uuid:=gen_random_uuid(); tr uuid:=gen_random_uuid();
 nt uuid:=gen_random_uuid(); np uuid:=gen_random_uuid(); ns uuid:=gen_random_uuid(); x uuid:=gen_random_uuid();
 link uuid:=gen_random_uuid(); l1 uuid:=gen_random_uuid(); l2 uuid:=gen_random_uuid(); k uuid:=gen_random_uuid();
 d date:='2026-12-28'; old date:='2026-12-30'; corrected date:='2026-12-29'; day30 timestamptz:='2026-12-30 09:00:00-05';
 res jsonb; before_transfer jsonb; before_lines jsonb; sqlcase text; x2 uuid:=gen_random_uuid(); link2 uuid:=gen_random_uuid(); l3 uuid:=gen_random_uuid(); prod1 uuid:=gen_random_uuid(); prod2 uuid:=gen_random_uuid(); before_receipt jsonb; before_lots jsonb;
BEGIN
 PERFORM set_config('test.uid',a::text,false); PERFORM set_config('test.admin','yes',false);
 INSERT INTO public.usuarios VALUES(a,'Synthetic admin2'),(w,'Synthetic worker2');
 INSERT INTO public.almacenes VALUES(wh,'Synthetic destination','minorista'),(origin,'Synthetic origin','mayorista');
 INSERT INTO public.turnos(id,estado,estado_maestro,fecha,dias_turno) VALUES(t,'ABIERTO','EN_CURSO',d,3);
 INSERT INTO public.turno_jornada_programacion(id,turno_id,almacen_id,numero_dia,fecha,fecha_fin,trabaja,responsable_id,hora_fin_prevista,zona_horaria,estado)
 VALUES(p,t,wh,1,d,old,true,w,'23:00','America/Havana','PROGRAMADA');
 INSERT INTO public.turno_sesiones(id,turno_id,almacen_id,numero_dia,bloque,fecha,estado,jornada_programacion_id)
 VALUES(s,t,wh,1,'JORNADA',d,'EN_CURSO',p);
 INSERT INTO public.turno_tramos(id,turno_sesion_id,turno_id,usuario_id,estado) VALUES(tr,s,t,w,'ACTIVO');
 INSERT INTO public.turno_jornada_inventario_cortes VALUES(s,'INICIAL','CONFIRMADO');
 INSERT INTO public.transferencias(id,almacen_origen_id,almacen_destino_id,fecha,estado,creado_por) VALUES(x,origin,wh,day30,'completada',a);
 INSERT INTO public.transferencias_lineas(id,transferencia_id,cantidad) VALUES(l1,x,12),(l2,x,5);
 INSERT INTO public.turno_jornada_entradas_vinculadas(id,turno_sesion_id,transferencia_id) VALUES(link,s,x);
 SELECT to_jsonb(z) INTO before_transfer FROM public.transferencias z WHERE id=x;
 SELECT jsonb_agg(to_jsonb(z) ORDER BY id) INTO before_lines FROM public.transferencias_lineas z WHERE transferencia_id=x;
 res:=public.bc7_admin_previsualizar_fecha_final_jornada(s,old,corrected);
 IF res->>'permitido'<>'false' OR jsonb_array_length(res->'exclusiones_disponibles')<>1 THEN RAISE EXCEPTION 'Wrong link must be offered but not silently dropped: %',res; END IF;
 res:=public.bc7_admin_previsualizar_fecha_final_jornada(s,old,corrected,ARRAY[x]);
 IF res->>'permitido'<>'true' THEN RAISE EXCEPTION 'Explicit safe exclusion not accepted: %',res; END IF;
 IF (SELECT count(*) FROM public.turno_jornada_entradas_vinculadas WHERE id=link)<>1 OR EXISTS(SELECT 1 FROM private.bc7_jornada_transfer_exclusions WHERE transferencia_id=x) THEN RAISE EXCEPTION 'Preview mutated link'; END IF;
 res:=public.bc7_admin_previsualizar_fecha_final_jornada(s,old,corrected,ARRAY[gen_random_uuid()]);
 IF res->>'permitido'<>'false' THEN RAISE EXCEPTION 'Unknown exclusion accepted'; END IF;
 FOREACH sqlcase IN ARRAY ARRAY[
  'INSERT INTO public.bc7_transfer_receipt_responses VALUES($1)',
  'INSERT INTO public.turno_jornada_entradas_lineas_vinculadas VALUES($1,$2)',
  'INSERT INTO public.turno_jornada_rectificaciones_inventario_post_cierre VALUES($3,$2)'
 ] LOOP
  BEGIN
   EXECUTE sqlcase USING link,l1,s;
   res:=public.bc7_admin_previsualizar_fecha_final_jornada(s,old,corrected,ARRAY[x]);
   IF res->>'permitido'<>'false' THEN RAISE EXCEPTION 'Dependent transfer wrongly permitted: %',sqlcase; END IF;
   BEGIN
    PERFORM public.bc7_admin_corregir_fecha_final_jornada(s,old,corrected,'Synthetic explicit transfer correction',gen_random_uuid(),ARRAY[x]);
    RAISE EXCEPTION 'Mutation bypassed dependency';
   EXCEPTION WHEN check_violation THEN NULL; END;
   RAISE EXCEPTION 'rollback synthetic dependency' USING ERRCODE='ZX001';
  EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
 END LOOP;
 -- Reproduce two real incoming transfers with exact products, quantities,
 -- origin timestamps and one already confirmed, non-discrepant receipt.
 INSERT INTO public.productos(id,nombre,activo) VALUES(prod1,'Producto prueba uno',true),(prod2,'Producto prueba dos',true);
 UPDATE public.transferencias_lineas SET producto_id=CASE WHEN id=l1 THEN prod1 ELSE prod2 END WHERE transferencia_id=x;
 INSERT INTO public.lotes_compra(producto_id,almacen_id,cantidad_inicial,cantidad_restante,fecha_compra,origen,usuario_id)
 VALUES(prod1,wh,7,7,day30,'transferencia',a),(prod1,wh,5,5,day30,'transferencia',a),(prod2,wh,5,5,day30,'transferencia',a);
 INSERT INTO public.bc7_transfer_receipt_responses(link_id,responsible_id,snapshot,received,discrepancy,responded_at)
 VALUES(link,w,jsonb_build_object('link_id',link,'session_id',s,'transfer_id',x),jsonb_build_array(jsonb_build_object('id',l1,'actual',12,'expected',12),jsonb_build_object('id',l2,'actual',5,'expected',5)),false,day30);
 INSERT INTO public.transferencias(id,almacen_origen_id,almacen_destino_id,fecha,estado,creado_por) VALUES(x2,origin,wh,day30+interval '3 hours','completada',a);
 INSERT INTO public.transferencias_lineas(id,transferencia_id,cantidad,producto_id) VALUES(l3,x2,6,prod2);
 INSERT INTO public.turno_jornada_entradas_vinculadas(id,turno_sesion_id,transferencia_id) VALUES(link2,s,x2);
 INSERT INTO public.lotes_compra(producto_id,almacen_id,cantidad_inicial,cantidad_restante,fecha_compra,origen,usuario_id)
 VALUES(prod2,wh,6,6,day30+interval '3 hours','transferencia',a);
 SELECT to_jsonb(rr) INTO before_receipt FROM public.bc7_transfer_receipt_responses rr WHERE link_id=link;
 SELECT jsonb_agg(to_jsonb(b) ORDER BY b.id) INTO before_lots FROM public.lotes_compra b WHERE almacen_id=wh;
 SELECT jsonb_agg(to_jsonb(z) ORDER BY id) INTO before_lines FROM public.transferencias_lineas z WHERE transferencia_id=x;
 res:=public.bc7_admin_previsualizar_fecha_final_jornada(s,old,corrected,ARRAY[x]);
 IF res->>'permitido'<>'false' THEN RAISE EXCEPTION 'Unselected second transfer wrongly permitted'; END IF;
 res:=public.bc7_admin_previsualizar_fecha_final_jornada(s,old,corrected,ARRAY[x,x2]);
 IF res->>'permitido'<>'true' THEN RAISE EXCEPTION 'Both exact transfers should pass: %',res; END IF;
 BEGIN
  UPDATE public.lotes_compra SET cantidad_inicial=cantidad_inicial+1 WHERE almacen_id=wh AND fecha_compra=day30 AND producto_id=prod2;
  res:=public.bc7_admin_previsualizar_fecha_final_jornada(s,old,corrected,ARRAY[x,x2]);
  IF res->>'permitido'<>'false' THEN RAISE EXCEPTION 'Incorrect provenance wrongly allowed'; END IF;
  RAISE EXCEPTION 'rollback mismatch' USING ERRCODE='ZX001';
 EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL; END;
 res:=public.bc7_admin_corregir_fecha_final_jornada(s,old,corrected,'Synthetic explicit transfer correction',k,ARRAY[x,x2]);
 IF jsonb_array_length(res->'transferencias_pendientes')<>2 OR
    (SELECT fecha_fin FROM public.turno_jornada_programacion WHERE id=p)<>corrected OR
    (SELECT to_jsonb(z) FROM public.transferencias z WHERE id=x) IS DISTINCT FROM before_transfer OR
    (SELECT jsonb_agg(to_jsonb(z) ORDER BY id) FROM public.transferencias_lineas z WHERE transferencia_id=x) IS DISTINCT FROM before_lines OR
    EXISTS(SELECT 1 FROM public.turno_jornada_entradas_vinculadas WHERE id=link) OR
    (SELECT count(*) FROM private.bc7_jornada_transfer_exclusions WHERE transferencia_id=x AND sesion_anterior_id=s AND lineas_total=2)<>1 THEN
    RAISE EXCEPTION 'Transfer correction changed protected data or did not archive';
 END IF;
 IF (SELECT recepcion_anterior FROM private.bc7_jornada_transfer_exclusions WHERE transferencia_id=x AND sesion_anterior_id=s) IS DISTINCT FROM before_receipt
 OR (SELECT jsonb_agg(to_jsonb(b) ORDER BY b.id) FROM public.lotes_compra b WHERE almacen_id=wh) IS DISTINCT FROM before_lots
 OR EXISTS(SELECT 1 FROM public.turno_jornada_entradas_vinculadas WHERE id IN(link,link2))
 THEN RAISE EXCEPTION 'Receipt evidence or inventory lost'; END IF;
 RAISE NOTICE 'PASS two selected transfers, exact lots, preserved complete receipt, mismatch blocked';
 IF public.bc7_admin_corregir_fecha_final_jornada(s,old,corrected,'Synthetic explicit transfer correction',k,ARRAY[x,x2]) IS DISTINCT FROM res THEN RAISE EXCEPTION 'Repeat not idempotent'; END IF;
 BEGIN
  INSERT INTO public.turno_jornada_entradas_vinculadas(id,turno_sesion_id,transferencia_id) VALUES(gen_random_uuid(),s,x);
  RAISE EXCEPTION 'Wrong old session allowed again';
 EXCEPTION WHEN check_violation THEN NULL; END;
 -- The next Jornada can be created AFTER the corrective transaction.
 INSERT INTO public.turnos(id,estado,estado_maestro,fecha,dias_turno) VALUES(nt,'ABIERTO','EN_CURSO',old,1);
 INSERT INTO public.turno_jornada_programacion(id,turno_id,almacen_id,numero_dia,fecha,fecha_fin,trabaja,responsable_id,hora_fin_prevista,zona_horaria,estado)
 VALUES(np,nt,wh,1,old,old,true,w,'23:00','America/Havana','PROGRAMADA');
 INSERT INTO public.turno_sesiones(id,turno_id,almacen_id,numero_dia,bloque,fecha,estado,jornada_programacion_id) VALUES(ns,nt,wh,1,'JORNADA',old,'EN_CURSO',np);
 IF jsonb_array_length(public.bc7_admin_entradas_reclasificadas_pendientes(ns))<>2 THEN RAISE EXCEPTION 'Future pending transfer not visible'; END IF;
 IF jsonb_array_length(public.bc7_admin_entradas_reclasificadas_pendientes(s))<>0 THEN RAISE EXCEPTION 'Old session still shows pending transfer'; END IF;
END $transfer_test$;
SELECT 'PASS: audited explicit unlink without successor, 2 lines unchanged, dependencies block, repeat safe, re-link guard, future pending list' AS transfer_contract_result;