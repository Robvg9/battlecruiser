BEGIN;
DO $test$
DECLARE owner_id uuid:='20000000-0000-0000-0000-000000000001'; worker uuid:='95000000-0000-0000-0000-000000000003';
 p uuid:='31000000-0000-0000-0000-000000000001'; wh uuid:='10000000-0000-0000-0000-000000000004'; r jsonb; row_data jsonb; denied boolean;
BEGIN
 PERFORM set_config('request.jwt.claim.sub',owner_id::text,true);
 PERFORM set_config('test.bc_admin','true',true);
 PERFORM set_config('test.perms','turnos:ver,turnos:editar_any',true);
 UPDATE public.productos SET precio_normal=125,costo_unitario_referencia=80 WHERE id=p;
 INSERT INTO public.lotes_compra(producto_id,almacen_id,cantidad_inicial,cantidad_restante,costo_unitario,fecha_compra,origen,usuario_id)
 VALUES(p,wh,1,1,90,now()+interval '1 day','compra',owner_id),
 (p,wh,1,1,100,now()+interval '2 days','reinversion',owner_id),
 (p,wh,1,1,999,now()+interval '3 days','transferencia',owner_id);
 r:=public.bc_admin_markup_review();
 SELECT value INTO row_data FROM jsonb_array_elements(r->'productos') WHERE value->>'producto_id'=p::text;
 IF (r->>'objetivo')::numeric IS DISTINCT FROM 30 OR (row_data->>'costo')::numeric IS DISTINCT FROM 100 OR (row_data->>'sugerido')::numeric IS DISTINCT FROM 130 OR (row_data->>'recargo')::numeric IS DISTINCT FROM 25 OR row_data->>'fuente' IS DISTINCT FROM 'REINVERSION' THEN
 RAISE EXCEPTION 'Markup cost basis/30 percent failed: %',r;END IF;
 PERFORM public.bc_admin_markup_set(20);
 r:=public.bc_admin_markup_review();
 IF (r->>'objetivo')::numeric IS DISTINCT FROM 20 OR EXISTS(SELECT 1 FROM jsonb_array_elements(r->'productos') WHERE value->>'producto_id'=p::text) THEN RAISE EXCEPTION 'Target 20 percent not persisted';END IF;
 IF (SELECT precio_normal FROM public.productos WHERE id=p) IS DISTINCT FROM 125 THEN RAISE EXCEPTION 'Review changed sale price'; END IF;
 PERFORM set_config('request.jwt.claim.sub',worker::text,true);
 PERFORM set_config('test.bc_admin','false',true);PERFORM set_config('test.perms','turnos:ver',true);
 denied:=false;BEGIN PERFORM public.bc_admin_markup_review();EXCEPTION WHEN insufficient_privilege THEN denied:=true;END;
 IF NOT denied THEN RAISE EXCEPTION 'Worker can read costs';END IF;
 denied:=false;BEGIN PERFORM public.bc_admin_markup_set(40);EXCEPTION WHEN insufficient_privilege THEN denied:=true;END;
 IF NOT denied THEN RAISE EXCEPTION 'Worker can change markup target';END IF;
 IF has_function_privilege('anon','public.bc_admin_markup_review()','execute') OR has_function_privilege('anon','public.bc_admin_markup_set(numeric)','execute') OR has_table_privilege('authenticated','private.bc_admin_markup_settings','select') THEN RAISE EXCEPTION 'Markup ACL leak';END IF;
 RAISE NOTICE 'BC_ADMIN_MARKUP_PASS';
END $test$;
ROLLBACK;
