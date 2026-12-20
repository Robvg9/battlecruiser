\set ON_ERROR_STOP on

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
END
$$;

CREATE TABLE public.categorias (
  id uuid PRIMARY KEY,
  nombre text NOT NULL
);

CREATE TABLE public.productos (
  id uuid PRIMARY KEY,
  nombre text NOT NULL,
  categoria_id uuid REFERENCES public.categorias(id)
);

CREATE TABLE public.transferencias_lineas (
  id integer PRIMARY KEY,
  producto_id uuid NOT NULL REFERENCES public.productos(id)
);

INSERT INTO public.categorias (id, nombre) VALUES
  ('00000000-0000-0000-0000-000000000001', 'tabaco'),
  ('00000000-0000-0000-0000-000000000002', 'General');

INSERT INTO public.productos (id, nombre, categoria_id) VALUES
  ('00000000-0000-0000-0000-000000000011', 'Producto de prueba por categoria', '00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000012', 'Nicotina - producto de prueba', '00000000-0000-0000-0000-000000000002'),
  ('00000000-0000-0000-0000-000000000013', 'Articulo permitido de prueba', '00000000-0000-0000-0000-000000000002');
