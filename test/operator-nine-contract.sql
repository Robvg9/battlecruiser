\set ON_ERROR_STOP on
DO $test$
DECLARE
 admin uuid:=gen_random_uuid(); worker uuid:=gen_random_uuid(); warehouse uuid:=gen_random_uuid(); product uuid:=gen_random_uuid(); archived uuid:=gen_random_uuid(); manual uuid:=gen_random_uuid();
 tid uuid:=gen_random_uuid(); sid uuid:=gen_random_uuid(); pid uuid:=gen_random_uuid(); tid2 uuid:=gen_random_uuid(); sid2 uuid:=gen_random_uuid(); pid2 uuid:=gen_random_uuid(); trid uuid:=gen_random_uuid(); key uuid:=gen_random_uuid(); result jsonb; purchase uuid; retry uuid;
 base date:=(now() AT TIME ZONE 'America/Havana')::date-3; old_end date:=base+2; new_end date:=base+4; cutoff timestamptz:=(old_end+time '23:00') AT TIME ZONE 'America/Havana'; payload jsonb; refused boolean;
BEGIN
 PERFORM set_config('test.uid',admin::text,false);
 PERFORM set_config('test.admin','yes',false);
 INSERT INTO usuarios VALUES(admin,'Synthetic admin'),(worker,'Synthetic worker');
 INSERT INTO almacenes VALUES(warehouse,'Synthetic warehouse','minorista');
 INSERT INTO productos(id,nombre,activo,archivado_at) VALUES(product,'Beer',true,NULL),(archived,'Archived beer',false,now()),(manual,'Disabled',false,NULL);
 payload:=jsonb_build_array(jsonb_build_object('producto_id',product,'cantidad',1,'costo_unitario',240,'factor_compra',24,'nombre_embalaje','Caja'));
 purchase:=public.bc_registrar_compra_embalajes(warehouse,NULL,cutoff,payload,key);
 retry:=public.bc_registrar_compra_embalajes(warehouse,NULL,cutoff,payload,key);
 IF purchase<>retry OR (SELECT total FROM compras WHERE id=purchase)<>240 OR (SELECT cantidad FROM stock WHERE producto_id=product)<>24
 OR (SELECT costo_unitario FROM lotes_compra WHERE compra_id=purchase)<>10 OR (SELECT compra_factor FROM lotes_compra WHERE compra_id=purchase)<>24 OR (SELECT compra_embalaje FROM lotes_compra WHERE compra_id=purchase)<>'Caja' OR (SELECT compra_costo_documento FROM lotes_compra WHERE compra_id=purchase)<>240 OR (SELECT count(*) FROM lotes_compra WHERE compra_id=purchase)<>1 THEN RAISE EXCEPTION 'Package conversion or retry failed'; END IF;
 purchase:=public.bc_registrar_compra_embalajes(warehouse,NULL,cutoff,jsonb_build_array(jsonb_build_object('producto_id',archived,'cantidad',2,'costo_unitario',240,'factor_compra',24,'nombre_embalaje','Caja')),gen_random_uuid());
 IF (SELECT activo FROM productos WHERE id=archived) IS DISTINCT FROM true OR (SELECT cantidad FROM stock WHERE producto_id=archived)<>48 OR (SELECT total FROM compras WHERE id=purchase)<>480 OR (SELECT count(*) FROM productos_archivo_historial WHERE producto_id=archived AND accion='RESTAURADO')<>1 THEN RAISE EXCEPTION 'Archive restoration failed'; END IF;
 refused:=false;
 BEGIN
  PERFORM public.bc_registrar_compra_embalajes(warehouse,NULL,cutoff,jsonb_build_array(jsonb_build_object('producto_id',manual,'cantidad',1,'costo_unitario',1)),gen_random_uuid());
 EXCEPTION WHEN OTHERS THEN refused:=true;
 END;
 IF NOT refused OR (SELECT activo FROM productos WHERE id=manual) THEN RAISE EXCEPTION 'Manual disabled product revived'; END IF;
 refused:=false;
 BEGIN
  PERFORM public.bc_registrar_compra_embalajes(warehouse,NULL,cutoff,jsonb_build_array(jsonb_build_object('producto_id',product,'cantidad',1,'costo_unitario',240,'factor_compra',0,'nombre_embalaje','Caja')),gen_random_uuid());
 EXCEPTION WHEN OTHERS THEN refused:=true;
 END;
 IF NOT refused OR (SELECT cantidad FROM stock WHERE producto_id=product)<>24 THEN RAISE EXCEPTION 'Invalid factor accepted'; END IF;
 INSERT INTO turnos VALUES(tid,'ABIERTO','EN_CURSO',base,NULL,3,now());
 INSERT INTO turno_jornada_programacion VALUES(pid,tid,warehouse,1,base,old_end,true,worker,time '23:00','America/Havana','PROGRAMADA',now(),admin);
 INSERT INTO turno_sesiones(id,turno_id,almacen_id,numero_dia,bloque,fecha,estado,jornada_programacion_id,cierre_operativo_at,corte_operativo_at,cierre_operativo_origen)
 VALUES(sid,tid,warehouse,1,'JORNADA',base,'CERRADA_OPERATIVAMENTE',pid,cutoff,cutoff,'AUTO_HORA_FIN');
 INSERT INTO turno_asignaciones VALUES(sid,worker,NULL);
 INSERT INTO turno_tramos VALUES(trid,sid,tid,worker,'COMPLETADO',base::timestamptz,cutoff);
 INSERT INTO turno_jornada_inventario_cortes VALUES(sid,'INICIAL','CONFIRMADO');
 key:=gen_random_uuid();
 result:=public.bc7_admin_ampliar_jornada(sid,old_end,new_end,'Synthetic extension',key);
 IF public.bc7_admin_ampliar_jornada(sid,old_end,new_end,'Synthetic extension',key)<>result
 OR (SELECT dias_turno FROM turnos WHERE id=tid)<>5 OR (SELECT fecha_fin FROM turno_jornada_programacion WHERE id=pid)<>new_end
 OR (SELECT estado FROM turno_sesiones WHERE id=sid)<>'EN_CURSO' OR (SELECT estado FROM turno_tramos WHERE id=trid)<>'ACTIVO'
 OR (SELECT count(*) FROM turno_jornada_eventos WHERE programacion_id=pid AND tipo='JORNADA_FIN_AMPLIADO')<>1 THEN RAISE EXCEPTION 'Extension or retry failed'; END IF;
 INSERT INTO turno_jornada_inventario_cortes VALUES(sid,'FINAL','CONFIRMADO');
 refused:=false;
 BEGIN PERFORM public.bc7_admin_ampliar_jornada(sid,new_end,new_end+1,'Synthetic denied',gen_random_uuid()); EXCEPTION WHEN OTHERS THEN refused:=true; END;
 IF NOT refused THEN RAISE EXCEPTION 'Final cut extension was allowed'; END IF;
 IF public.bc_get_ventas_visible() IS DISTINCT FROM false THEN RAISE EXCEPTION 'Sales default not hidden'; END IF;
 PERFORM public.bc_set_ventas_visible(true);
 IF public.bc_get_ventas_visible() IS DISTINCT FROM true THEN RAISE EXCEPTION 'Sales toggle failed'; END IF;
 PERFORM public.bc_set_ventas_visible(false);
 -- A synthetic finalized, frozen session with one product and a separate uncovered session.
 UPDATE turnos SET estado='CERRADO',estado_maestro='CERRADO' WHERE id=tid;
 UPDATE turno_sesiones SET estado='COMPLETADA' WHERE id=sid;
 INSERT INTO bc_nomina_salarios VALUES(tid,jsonb_build_object('sesiones',jsonb_build_array(jsonb_build_object('id',sid,'liquidacion',jsonb_build_object('calculable',true,'ventas_estimadas',100,'unidades_vendidas',10,'lineas',jsonb_build_array(jsonb_build_object('producto_id',product,'nombre','Beer','unidades_vendidas',10,'importe_estimado',100,'precio_unitario',10,'bajas_aprobadas',2,'mermas_aprobadas',1,'ganancia_bruta_estimada',50,'costo_unitario_estimado',5)))))));
 INSERT INTO turnos VALUES(tid2,'CERRADO','CERRADO',base-1,now(),1,now());
 INSERT INTO turno_jornada_programacion VALUES(pid2,tid2,warehouse,1,base-1,base-1,true,worker,time '23:00','America/Havana','PROGRAMADA',now(),admin);
 INSERT INTO turno_sesiones(id,turno_id,almacen_id,numero_dia,bloque,fecha,estado,jornada_programacion_id) VALUES(sid2,tid2,warehouse,1,'JORNADA',base-1,'COMPLETADA',pid2);
 result:=public.bc_reportes_jornadas_cerradas(base-1,new_end,warehouse);
 IF (result->>'jornadas_sin_datos')::int<>1 OR (result->>'jornadas_con_datos')::int<>1 OR (result->>'ingresos')::numeric<>100 OR (result->'productos'->0->>'margen_tras_bajas_estimado')::numeric<>35 THEN RAISE EXCEPTION 'Jornada report mismatch: %',result; END IF;
 PERFORM set_config('test.uid',worker::text,false); PERFORM set_config('test.admin','no',false);
 refused:=false;BEGIN PERFORM public.bc_set_ventas_visible(true);EXCEPTION WHEN insufficient_privilege THEN refused:=true;END;
 IF NOT refused THEN RAISE EXCEPTION 'Worker could change menu'; END IF;
 refused:=false;BEGIN PERFORM public.bc7_admin_ampliar_jornada(sid,new_end,new_end+1,'Denied worker',gen_random_uuid());EXCEPTION WHEN insufficient_privilege THEN refused:=true;END;
 IF NOT refused THEN RAISE EXCEPTION 'Worker could extend Jornada'; END IF;
 refused:=false;BEGIN PERFORM public.bc_reportes_jornadas_cerradas(base,new_end,warehouse);EXCEPTION WHEN insufficient_privilege THEN refused:=true;END;
 IF NOT refused THEN RAISE EXCEPTION 'Worker could see global reports'; END IF;
 IF has_function_privilege('anon','public.bc_registrar_compra_embalajes(uuid,text,timestamptz,jsonb,uuid)','EXECUTE') OR has_function_privilege('anon','public.bc7_admin_ampliar_jornada(uuid,date,date,text,uuid)','EXECUTE') THEN RAISE EXCEPTION 'Anonymous RPC grant'; END IF;
 RAISE NOTICE 'OPERATOR_SQL_PASS: packages, restore, retry, admin-only extension, history, menu and frozen reporting';
END;
$test$;
