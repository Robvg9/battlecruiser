-- Internal entry linkage remains accessible only through the existing privileged routines.
-- RLS adds defense in depth; no policy, grant or data mutation.
SET LOCAL lock_timeout = '2s';
DO $guard$
BEGIN
  IF has_table_privilege('anon','public.turno_jornada_entradas_vinculadas','SELECT')
     OR has_table_privilege('authenticated','public.turno_jornada_entradas_vinculadas','SELECT')
     OR has_table_privilege('anon','public.turno_jornada_entradas_vinculadas','INSERT')
     OR has_table_privilege('authenticated','public.turno_jornada_entradas_vinculadas','INSERT') THEN
    RAISE EXCEPTION 'Unexpected direct access: review before enabling RLS';
  END IF;
END $guard$;
ALTER TABLE public.turno_jornada_entradas_vinculadas ENABLE ROW LEVEL SECURITY;
