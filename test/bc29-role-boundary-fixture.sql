\set ON_ERROR_STOP on
DO $roles$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $roles$;
CREATE SCHEMA auth;
CREATE TABLE auth.users(id uuid primary key,raw_app_meta_data jsonb not null default '{}');
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
CREATE TABLE public.roles(id uuid primary key,nombre text,activo boolean);
CREATE TABLE public.usuarios(id uuid primary key,role_id uuid references public.roles,activo boolean,archivado boolean);
CREATE TABLE public.permisos(role_id uuid references public.roles,seccion text,accion text,permitido boolean,primary key(role_id,seccion,accion));
CREATE TABLE public.turno_configuracion(id boolean primary key,example text);
INSERT INTO public.turno_configuracion VALUES(true,'fixture-only');
CREATE FUNCTION public.bc_obtener_configuracion_turnos() RETURNS public.turno_configuracion LANGUAGE sql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $$ select * from public.turno_configuracion where id=true $$;
CREATE FUNCTION public.obtener_conversion_presentacion(p_producto_id uuid,p_presentacion_id uuid,p_cantidad numeric) RETURNS TABLE(factor numeric,unidades_base numeric) LANGUAGE sql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $$ SELECT 6::numeric, p_cantidad*6 $$;
REVOKE ALL ON FUNCTION public.obtener_conversion_presentacion(uuid,uuid,numeric),public.bc_obtener_configuracion_turnos() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.obtener_conversion_presentacion(uuid,uuid,numeric),public.bc_obtener_configuracion_turnos() TO authenticated,service_role;
INSERT INTO public.roles VALUES ('10000000-0000-4000-8000-000000000001','owner',true),('10000000-0000-4000-8000-000000000002','staff',true),('10000000-0000-4000-8000-000000000003','inactive',false);
INSERT INTO auth.users(id) VALUES('20000000-0000-4000-8000-000000000001'),('20000000-0000-4000-8000-000000000002'),('20000000-0000-4000-8000-000000000003'),('20000000-0000-4000-8000-000000000004'),('20000000-0000-4000-8000-000000000005'),('20000000-0000-4000-8000-000000000006');
INSERT INTO public.usuarios VALUES
('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',true,false),
('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002',true,false),
('20000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000003',true,false),
('20000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000001',false,false),
('20000000-0000-4000-8000-000000000005','10000000-0000-4000-8000-000000000001',true,true),
('20000000-0000-4000-8000-000000000006','10000000-0000-4000-8000-000000000001',true,false);
UPDATE auth.users SET raw_app_meta_data='{"bc_password_change_required":true}' WHERE id='20000000-0000-4000-8000-000000000006';
INSERT INTO public.permisos SELECT id,'turnos','ver',true FROM public.roles;
INSERT INTO public.permisos SELECT id,'turnos','editar_any',nombre<>'staff' FROM public.roles;
INSERT INTO public.permisos SELECT id,'productos','editar',nombre<>'staff' FROM public.roles;
