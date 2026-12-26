\set ON_ERROR_STOP on
DO $test$
DECLARE owner_id uuid:=gen_random_uuid(); worker uuid:=gen_random_uuid(); warehouse uuid:=gen_random_uuid();
 beer uuid:=gen_random_uuid(); malt uuid:=gen_random_uuid(); smoke uuid:=gen_random_uuid(); box_id uuid; blister uuid; bulk uuid;
 key uuid:=gen_random_uuid(); buy uuid; retry uuid; restore_key uuid; restored_purchase uuid; restored_retry uuid; family_id uuid:=gen_random_uuid(); variant_id uuid:=gen_random_uuid(); variant_package uuid; d date:=current_date; session_id uuid:=gen_random_uuid(); turn_id uuid:=gen_random_uuid(); program_id uuid:=gen_random_uuid(); j jsonb; refused boolean;
BEGIN
 PERFORM set_config('test.uid',owner_id::text,false);PERFORM set_config('test.admin','yes',false);
 INSERT INTO usuarios VALUES(owner_id,'Owner'),(worker,'Worker');
 INSERT INTO almacenes VALUES(warehouse,'Warehouse','minorista');
 INSERT INTO productos(id,nombre,activo) VALUES(beer,'Cerveza',true),(malt,'Malta',true),(smoke,'Cigarros',true);
 box_id:=bc_purchase_presentations_save(beer,'Caja',24,true);
 blister:=bc_purchase_presentations_save(malt,'Blíster',6,true);
 bulk:=bc_purchase_presentations_save(smoke,'Gruesa',10,true);
 IF (SELECT count(*) FROM bc_purchase_presentations_list(beer))<>1 OR (SELECT factor FROM bc_purchase_presentations_list(beer))<>24 THEN RAISE EXCEPTION 'Catalog isolation or factor failed';END IF;
 j:=jsonb_build_array(jsonb_build_object('producto_id',beer,'cantidad',1,'costo_unitario',240,'catalogo_id',box_id,'factor_esperado',24,'nombre_esperado','Caja'),jsonb_build_object('producto_id',malt,'cantidad',2,'costo_unitario',60,'catalogo_id',blister,'factor_esperado',6,'nombre_esperado','Blíster'),jsonb_build_object('producto_id',smoke,'cantidad',1,'costo_unitario',100,'catalogo_id',bulk,'factor_esperado',10,'nombre_esperado','Gruesa'));
 buy:=bc_registrar_compra_catalogo(warehouse,NULL,d::timestamptz,j,key);
 IF (SELECT total FROM compras WHERE id=buy)<>460 OR (SELECT cantidad FROM stock WHERE producto_id=beer)<>24 OR (SELECT cantidad FROM stock WHERE producto_id=malt)<>12 OR (SELECT cantidad FROM stock WHERE producto_id=smoke)<>10 OR (SELECT costo_unitario FROM lotes_compra WHERE producto_id=beer AND compra_id=buy)<>10 THEN RAISE EXCEPTION 'Incorrect stock or cost';END IF;
 PERFORM bc_purchase_presentations_save(beer,'Caja',12,true,box_id);
 retry:=bc_registrar_compra_catalogo(warehouse,NULL,d::timestamptz,j,key);
 IF retry<>buy OR (SELECT count(*) FROM compras)<>1 OR (SELECT compra_factor FROM lotes_compra WHERE producto_id=beer AND compra_id=buy)<>24 THEN RAISE EXCEPTION 'Retry or frozen purchase evidence failed';END IF;
 refused:=false;BEGIN PERFORM bc_registrar_compra_catalogo(warehouse,NULL,d::timestamptz,j,gen_random_uuid());EXCEPTION WHEN OTHERS THEN refused:=true;END;
 IF NOT refused OR (SELECT count(*) FROM compras)<>1 THEN RAISE EXCEPTION 'Stale catalog accepted';END IF;
 refused:=false;BEGIN PERFORM bc_registrar_compra_catalogo(warehouse,NULL,d::timestamptz,jsonb_build_array(jsonb_build_object('producto_id',malt,'cantidad',1,'costo_unitario',240,'catalogo_id',box_id,'factor_esperado',12,'nombre_esperado','Caja')),gen_random_uuid());EXCEPTION WHEN OTHERS THEN refused:=true;END;
 IF NOT refused THEN RAISE EXCEPTION 'Cross-product catalog allowed';END IF;
 UPDATE productos SET activo=false,archivado_at=now(),motivo_archivo='test' WHERE id=beer;
 INSERT INTO productos_archivo_historial(producto_id,accion,motivo,actor_id) VALUES(beer,'ARCHIVADO','test archive',owner_id);
 j:=bc_inventory_archived_products();
 IF jsonb_array_length(j)<>1 OR (j->0->'ultima_compra'->>'costo_unitario')::numeric<>10 OR (j->0->'historial'->0->>'accion')<>'ARCHIVADO' THEN RAISE EXCEPTION 'Archive history failed';END IF;
 -- A stale package must fail atomically without restoring the archived product or writing stock, lot, or purchase rows.
 refused:=false;
 BEGIN
  PERFORM bc_registrar_compra_catalogo(warehouse,NULL,d::timestamptz,
   jsonb_build_array(jsonb_build_object('producto_id',beer,'cantidad',1,'costo_unitario',120,'catalogo_id',box_id,'factor_esperado',11,'nombre_esperado','Caja')),
   gen_random_uuid());
 EXCEPTION WHEN OTHERS THEN refused:=true;
 END;
 IF NOT refused OR (SELECT activo FROM productos WHERE id=beer) IS DISTINCT FROM false
   OR (SELECT archivado_at FROM productos WHERE id=beer) IS NULL
   OR (SELECT count(*) FROM compras)<>1 OR (SELECT cantidad FROM stock WHERE producto_id=beer AND almacen_id=warehouse)<>24
   OR (SELECT count(*) FROM productos_archivo_historial WHERE producto_id=beer AND accion='RESTAURADO')<>0
 THEN RAISE EXCEPTION 'Failed stale package partially restored or changed inventory';END IF;
 -- A confirmed synthetic supplier purchase restores the same archived item, preserves its archive history, converts package units, and remains idempotent.
 restore_key:=gen_random_uuid();
 j:=jsonb_build_array(jsonb_build_object('producto_id',beer,'cantidad',1,'costo_unitario',120,'catalogo_id',box_id,'factor_esperado',12,'nombre_esperado','Caja'));
 restored_purchase:=bc_registrar_compra_catalogo(warehouse,NULL,d::timestamptz,j,restore_key);
 restored_retry:=bc_registrar_compra_catalogo(warehouse,NULL,d::timestamptz,j,restore_key);
 IF restored_purchase IS DISTINCT FROM restored_retry OR (SELECT count(*) FROM compras)<>2 THEN RAISE EXCEPTION 'Restored purchase retry duplicated or returned a different document';END IF;
 IF (SELECT count(*) FROM productos WHERE id=beer)<>1 OR (SELECT activo FROM productos WHERE id=beer) IS DISTINCT FROM true OR (SELECT archivado_at FROM productos WHERE id=beer) IS NOT NULL THEN RAISE EXCEPTION 'Purchase did not restore the original product';END IF;
 IF (SELECT count(*) FROM productos_archivo_historial WHERE producto_id=beer AND accion='ARCHIVADO')<>1 OR (SELECT count(*) FROM productos_archivo_historial WHERE producto_id=beer AND accion='RESTAURADO')<>1 THEN RAISE EXCEPTION 'Purchase did not preserve one archive and one restore history entry';END IF;
 IF (SELECT cantidad FROM stock WHERE producto_id=beer AND almacen_id=warehouse)<>36 THEN RAISE EXCEPTION 'Restored package purchase did not add exactly twelve base units';END IF;
 IF (SELECT total FROM compras WHERE id=restored_purchase)<>120 OR NOT EXISTS(SELECT 1 FROM lotes_compra WHERE producto_id=beer AND compra_id=restored_purchase AND cantidad_inicial=12 AND compra_factor=12 AND costo_unitario=10) THEN RAISE EXCEPTION 'Restored purchase package evidence or base cost is wrong';END IF;
 IF jsonb_array_length(bc_inventory_archived_products())<>0 THEN RAISE EXCEPTION 'Restored product still appears in the archived view';END IF;
 -- A variant purchase remains blocked when its parent family is archived.
 INSERT INTO productos(id,nombre,activo,inventario_mixto,producto_padre_id)
 VALUES(family_id,'Familia sintética',true,true,NULL),(variant_id,'Variante sintética',true,false,family_id);
 variant_package:=bc_purchase_presentations_save(variant_id,'Paquete',4,true);
 -- Set the canonical archived-family state directly in the isolated fixture; this contract targets purchase gating, not the archive RPC's jornada preconditions.
 UPDATE productos SET activo=false,archivado_at=now(),motivo_archivo='synthetic family archive' WHERE id=family_id;
 INSERT INTO productos_archivo_historial(producto_id,accion,motivo,actor_id) VALUES(family_id,'ARCHIVADO','synthetic family archive',owner_id);
 refused:=false;
 BEGIN
  PERFORM bc_registrar_compra_catalogo(warehouse,NULL,d::timestamptz,
   jsonb_build_array(jsonb_build_object('producto_id',variant_id,'cantidad',1,'costo_unitario',40,'catalogo_id',variant_package,'factor_esperado',4,'nombre_esperado','Paquete')),
   gen_random_uuid());
 EXCEPTION WHEN OTHERS THEN refused:=true;
 END;
 IF NOT refused OR (SELECT activo FROM productos WHERE id=family_id) IS DISTINCT FROM false
   OR (SELECT archivado_at FROM productos WHERE id=family_id) IS NULL
   OR EXISTS(SELECT 1 FROM stock WHERE producto_id=variant_id)
   OR EXISTS(SELECT 1 FROM lotes_compra WHERE producto_id=variant_id)
   OR (SELECT count(*) FROM compras)<>2
 THEN RAISE EXCEPTION 'Purchase bypassed an archived product-family gate';END IF;
 INSERT INTO turnos VALUES(turn_id,'CERRADO','CERRADO',d-2,now(),3,now());
 INSERT INTO turno_jornada_programacion VALUES(program_id,turn_id,warehouse,1,d-2,d,true,worker,time '23:00','America/Havana','PROGRAMADA',now(),owner_id);
 INSERT INTO turno_sesiones(id,turno_id,almacen_id,numero_dia,bloque,fecha,estado,jornada_programacion_id) VALUES(session_id,turn_id,warehouse,1,'JORNADA',d-2,'COMPLETADA',program_id);
 INSERT INTO turno_jornada_entregas_diarias VALUES(session_id,warehouse,d-2,100,'APROBADA'),(session_id,warehouse,d-1,200,'APROBADA'),(session_id,warehouse,d,999,'PENDIENTE');
 j:=bc_reportes_jornadas_v2(d-2,d,warehouse);
 IF jsonb_array_length(j->'dias')<>2 OR (j->'dias'->0->>'efectivo_aprobado')::numeric<>100 OR (j->'dias'->1->>'efectivo_aprobado')::numeric<>200 OR (j->>'jornadas_con_datos')::int<>0 THEN RAISE EXCEPTION 'Daily reporting fabricated or failed';END IF;
 PERFORM set_config('test.uid',worker::text,false);PERFORM set_config('test.admin','no',false);
 refused:=false;BEGIN PERFORM bc_purchase_presentations_save(beer,'No',1,true);EXCEPTION WHEN insufficient_privilege THEN refused:=true;END;
 IF NOT refused THEN RAISE EXCEPTION 'Worker edited catalog';END IF;
 refused:=false;BEGIN PERFORM bc_inventory_archived_products();EXCEPTION WHEN insufficient_privilege THEN refused:=true;END;
 IF NOT refused THEN RAISE EXCEPTION 'Worker read archive';END IF;
 IF has_function_privilege('anon','public.bc_purchase_presentations_list(uuid)','EXECUTE') OR has_function_privilege('anon','public.bc_registrar_compra_catalogo(uuid,text,timestamptz,jsonb,uuid)','EXECUTE') THEN RAISE EXCEPTION 'Anonymous RPC grant';END IF;
 RAISE NOTICE 'FOLLOWUP_SQL_PASS: configured package conversions, immutable evidence, idempotent retry, stale and foreign format denial, archived history, daily approved cash, authorization';
END;$test$;
