-- Disposable only: older reduced fixture lacks actual production timestamp.
CREATE SCHEMA IF NOT EXISTS private;
ALTER TABLE public.lotes_compra ADD COLUMN IF NOT EXISTS creado_en timestamptz NOT NULL DEFAULT now();
