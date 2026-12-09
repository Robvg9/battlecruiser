\set ON_ERROR_STOP on
-- Uses the existing isolated auth database, never production.
CREATE TABLE public.almacenes(id uuid PRIMARY KEY, nombre text NOT NULL, tipo text NOT NULL);
INSERT INTO public.almacenes VALUES ('30000000-0000-4000-8000-000000000001','fixture','minorista');
INSERT INTO public.permisos SELECT id,'almacenes','editar',nombre='owner' FROM public.roles;

CREATE FUNCTION public.editar_almacen(p_almacen_id uuid,p_nombre text,p_tipo text,p_idempotency_key uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $fn$ BEGIN
 IF NOT public.tiene_permiso('almacenes','editar') THEN RAISE EXCEPTION 'denied' USING ERRCODE='42501'; END IF;
 IF p_idempotency_key IS NULL THEN RAISE EXCEPTION 'idempotency required'; END IF;
 UPDATE public.almacenes SET nombre=p_nombre,tipo=p_tipo WHERE id=p_almacen_id;
 RETURN p_almacen_id;
END $fn$;
CREATE FUNCTION public.editar_almacen(p_almacen_id uuid,p_idempotency_key uuid,p_tipo text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $fn$ DECLARE v_nombre text; BEGIN
 SELECT nombre INTO v_nombre FROM public.almacenes WHERE id=p_almacen_id;
 IF v_nombre IS NULL THEN RAISE EXCEPTION 'missing'; END IF;
 RETURN public.editar_almacen(p_almacen_id,v_nombre,p_tipo,p_idempotency_key);
END $fn$;
CREATE FUNCTION public.registrar_venta(uuid,text,jsonb,text,numeric,text)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $fn$ SELECT '{"validado":true}'::jsonb $fn$;
REVOKE ALL ON FUNCTION public.editar_almacen(uuid,uuid,text),public.editar_almacen(uuid,text,text,uuid),public.registrar_venta(uuid,text,jsonb,text,numeric,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.editar_almacen(uuid,uuid,text),public.editar_almacen(uuid,text,text,uuid),public.registrar_venta(uuid,text,jsonb,text,numeric,text) TO authenticated,service_role;
\ir ../supabase/migrations/20261209151000_bc29_legacy_rpc_boundaries.sql
DO $fn$ BEGIN
 IF has_function_privilege('authenticated','public.obtener_conversion_presentacion(uuid,uuid,numeric)','EXECUTE')
 OR has_function_privilege('authenticated','public.registrar_venta(uuid,text,jsonb,text,numeric,text)','EXECUTE')
 OR has_function_privilege('anon','public.obtener_conversion_presentacion(uuid,uuid,numeric)','EXECUTE')
 OR has_function_privilege('anon','public.registrar_venta(uuid,text,jsonb,text,numeric,text)','EXECUTE')
 OR NOT has_function_privilege('service_role','public.obtener_conversion_presentacion(uuid,uuid,numeric)','EXECUTE')
 OR NOT has_function_privilege('service_role','public.registrar_venta(uuid,text,jsonb,text,numeric,text)','EXECUTE')
 OR NOT has_function_privilege('authenticated','public.editar_almacen(uuid,uuid,text)','EXECUTE')
 THEN RAISE EXCEPTION 'Unexpected ACL after legacy boundary patch'; END IF;
END $fn$;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000001',false);
DO $fn$ BEGIN
 IF public.qa_guarded_conversion()<>12 THEN RAISE EXCEPTION 'Owner internal conversion broken'; END IF;
 IF public.editar_almacen('30000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','mayorista')<>'30000000-0000-4000-8000-000000000001'::uuid THEN RAISE EXCEPTION 'Authorized legacy warehouse call broken'; END IF;
 BEGIN PERFORM public.obtener_conversion_presentacion(NULL,NULL,2); RAISE EXCEPTION 'Direct conversion allowed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 BEGIN PERFORM public.registrar_venta(NULL,'minorista','[]',NULL,NULL,NULL); RAISE EXCEPTION 'Validation-only sale exposed'; EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END $fn$;
SELECT set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000002',false);
DO $fn$ BEGIN
 IF public.qa_guarded_conversion()<>12 THEN RAISE EXCEPTION 'Staff internal conversion broken'; END IF;
END $fn$;
DO $fn$ DECLARE uid text; aid uuid; BEGIN
 FOREACH uid IN ARRAY ARRAY['20000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000003','20000000-0000-4000-8000-000000000004','20000000-0000-4000-8000-000000000005','20000000-0000-4000-8000-000000000006',''] LOOP
  PERFORM set_config('request.jwt.claim.sub',uid,false);
  FOREACH aid IN ARRAY ARRAY['30000000-0000-4000-8000-000000000001'::uuid,'30000000-0000-4000-8000-000000000099'::uuid] LOOP
   BEGIN PERFORM public.editar_almacen(aid,'40000000-0000-4000-8000-000000000001','minorista'); RAISE EXCEPTION 'Unauthorized warehouse lookup permitted';
   EXCEPTION WHEN insufficient_privilege THEN NULL; END;
  END LOOP;
 END LOOP;
END $fn$;
RESET ROLE;
DO $fn$ BEGIN IF (SELECT tipo FROM public.almacenes WHERE id='30000000-0000-4000-8000-000000000001')<>'mayorista' THEN RAISE EXCEPTION 'Unauthorized warehouse write'; END IF; END $fn$;
SELECT 'BC29_LEGACY_RPC_BOUNDARY_PASS' AS verdict;
