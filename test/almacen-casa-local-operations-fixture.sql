\set ON_ERROR_STOP on

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;

CREATE SCHEMA auth;
CREATE SCHEMA private;

CREATE OR REPLACE FUNCTION auth.uid()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION public.tiene_permiso(p_modulo text, p_accion text)
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT p_modulo = 'ventas'
     AND p_accion = 'crear'
     AND coalesce(current_setting('test.allow_sales', true), 'false') = 'true';
$$;

CREATE TABLE public.almacenes (
  id uuid PRIMARY KEY,
  nombre text NOT NULL,
  tipo text NOT NULL,
  activo boolean NOT NULL DEFAULT true
);

CREATE TABLE public.productos (
  id uuid PRIMARY KEY,
  nombre text NOT NULL,
  activo boolean NOT NULL DEFAULT true,
  archivado_at timestamptz
);

CREATE TABLE public.stock (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  producto_id uuid NOT NULL REFERENCES public.productos(id),
  almacen_id uuid NOT NULL REFERENCES public.almacenes(id),
  cantidad numeric NOT NULL CHECK (cantidad >= 0),
  UNIQUE (producto_id, almacen_id)
);

CREATE TABLE public.lotes_compra (
  id uuid PRIMARY KEY,
  producto_id uuid NOT NULL REFERENCES public.productos(id),
  almacen_id uuid NOT NULL REFERENCES public.almacenes(id),
  cantidad_restante numeric NOT NULL CHECK (cantidad_restante >= 0),
  costo_unitario numeric NOT NULL CHECK (costo_unitario >= 0),
  fecha_compra date NOT NULL
);

CREATE TABLE public.ventas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  almacen_id uuid NOT NULL REFERENCES public.almacenes(id),
  creado_por uuid,
  total numeric NOT NULL DEFAULT 0 CHECK (total >= 0),
  estado text NOT NULL DEFAULT 'completada',
  metodo_pago text NOT NULL DEFAULT 'NO_DECLARADO',
  idempotency_key uuid,
  idempotency_payload_hash text
);

CREATE TABLE public.ventas_lineas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venta_id uuid NOT NULL REFERENCES public.ventas(id),
  producto_id uuid NOT NULL REFERENCES public.productos(id),
  cantidad numeric NOT NULL CHECK (cantidad > 0),
  precio_unitario numeric NOT NULL CHECK (precio_unitario >= 0),
  subtotal numeric NOT NULL CHECK (subtotal >= 0),
  costo_unitario_fifo numeric
);

CREATE TABLE public.vales_salida (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo text NOT NULL CONSTRAINT vales_salida_tipo_check
    CHECK (tipo = ANY (ARRAY['merma'::text, 'donacion'::text, 'regalo'::text, 'vencido'::text]))
);

CREATE TABLE private.operaciones_idempotencia (
  idempotency_key uuid PRIMARY KEY,
  usuario_id uuid NOT NULL,
  tipo_operacion text NOT NULL,
  payload_hash text NOT NULL,
  resultado_id uuid
);

CREATE OR REPLACE FUNCTION private.reclamar_idempotencia(
  p_idempotency_key uuid,
  p_usuario_id uuid,
  p_tipo_operacion text,
  p_payload jsonb
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_hash text;
  v_existente private.operaciones_idempotencia%rowtype;
BEGIN
  IF p_idempotency_key IS NULL THEN
    RETURN NULL;
  END IF;
  IF p_usuario_id IS NULL THEN
    RAISE EXCEPTION 'No se puede usar idempotencia sin usuario autenticado';
  END IF;

  v_hash := md5(coalesce(p_payload, '{}'::jsonb)::text);

  INSERT INTO private.operaciones_idempotencia (idempotency_key, usuario_id, tipo_operacion, payload_hash)
  VALUES (p_idempotency_key, p_usuario_id, p_tipo_operacion, v_hash)
  ON CONFLICT (idempotency_key) DO NOTHING;

  SELECT * INTO v_existente
  FROM private.operaciones_idempotencia
  WHERE idempotency_key = p_idempotency_key;

  IF v_existente.usuario_id <> p_usuario_id THEN
    RAISE EXCEPTION 'La clave de idempotencia ya pertenece a otro usuario';
  END IF;

  IF v_existente.tipo_operacion <> p_tipo_operacion OR v_existente.payload_hash <> v_hash THEN
    RAISE EXCEPTION 'La clave de idempotencia fue reutilizada con una operación diferente';
  END IF;

  RETURN v_existente.resultado_id;
END;
$$;

GRANT USAGE ON SCHEMA public TO authenticated, anon;
GRANT USAGE ON SCHEMA auth TO authenticated;
