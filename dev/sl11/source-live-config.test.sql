BEGIN;
DO $$ BEGIN IF public.sl11_source_config_v1()->>'enabled' IS DISTINCT FROM 'false' OR length(public.sl11_source_config_v1()->>'privateKey')<>96 OR has_function_privilege('anon','public.sl11_source_config_v1()','EXECUTE') OR has_function_privilege('authenticated','public.sl11_source_config_v1()','EXECUTE') OR has_table_privilege('service_role','sl11_private.connector_config','UPDATE') THEN RAISE EXCEPTION 'config boundary failure';END IF;END $$;
SELECT 'SL11 source config PASS' AS status;
ROLLBACK;
