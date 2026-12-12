-- Authorized narrow source release: configuration only, no business rows.
CREATE SCHEMA sl11_private;
REVOKE ALL ON SCHEMA sl11_private FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE sl11_private.connector_config(id boolean PRIMARY KEY CHECK(id),enabled boolean NOT NULL DEFAULT false,expires_at timestamptz,destination_public_key text NOT NULL CHECK(destination_public_key ~ '^[0-9a-f]{64}$'));
ALTER TABLE sl11_private.connector_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON sl11_private.connector_config FROM PUBLIC,anon,authenticated,service_role;
INSERT INTO sl11_private.connector_config(id,destination_public_key) VALUES(true,'fd8c613e9b36441375aeed5eb8ff645800c73307b266114c82faf37f3ea23c53');
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM vault.secrets WHERE name='sl11_source_signing_v1') THEN RAISE EXCEPTION 'existing source key';END IF;
 PERFORM vault.create_secret('302e020100300506032b657004220420'||encode(extensions.gen_random_bytes(32),'hex'),'sl11_source_signing_v1','SimpleLife read-only receipt signing, source-specific');
END $$;
CREATE FUNCTION public.sl11_source_config_v1() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('enabled',c.enabled AND coalesce(c.expires_at>clock_timestamp(),false),'destinationPublicKey',c.destination_public_key,'privateKey',(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='sl11_source_signing_v1' LIMIT 1)) FROM sl11_private.connector_config c WHERE id
$$;
REVOKE ALL ON FUNCTION public.sl11_source_config_v1() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.sl11_source_config_v1() TO service_role;
