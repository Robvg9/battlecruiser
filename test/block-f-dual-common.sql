-- Disposable PostgREST fixture: no production credentials or data.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE authenticator LOGIN NOINHERIT PASSWORD 'test-only';
GRANT anon,authenticated,service_role TO authenticator;
CREATE SCHEMA auth;
CREATE SCHEMA storage;
CREATE TABLE auth.users(id uuid PRIMARY KEY,raw_app_meta_data jsonb DEFAULT '{}');
CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid NOT NULL,created_at timestamptz DEFAULT clock_timestamp(),not_after timestamptz);
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$SELECT coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(auth.jwt()->>'sub','')::uuid$$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$SELECT auth.jwt()->>'role'$$;
GRANT USAGE ON SCHEMA auth,storage TO authenticated,service_role;
CREATE TABLE storage.objects(id uuid PRIMARY KEY,owner uuid);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON storage.objects TO authenticated;
CREATE POLICY own_test_object ON storage.objects FOR SELECT TO authenticated USING(owner=auth.uid());
-- Test-only Auth endpoint shim, independently JWT-verified by PostgREST.
CREATE FUNCTION public.qa_auth_user() RETURNS jsonb LANGUAGE sql STABLE AS $$SELECT jsonb_build_object('id',auth.uid())$$;
REVOKE ALL ON FUNCTION public.qa_auth_user() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.qa_auth_user() TO authenticated;
