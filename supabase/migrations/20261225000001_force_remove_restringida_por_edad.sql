-- Force removal of restringida_por_edad column references
-- This migration ensures that any remaining references to the removed column are cleaned up
BEGIN;

-- Double-check and drop the column if it somehow still exists
ALTER TABLE IF EXISTS public.categorias DROP COLUMN IF EXISTS restringida_por_edad CASCADE;
ALTER TABLE IF EXISTS public.productos DROP COLUMN IF EXISTS restringida_por_edad CASCADE;

-- Drop any views that might reference the column
DROP VIEW IF EXISTS public.productos_con_categorias CASCADE;
DROP VIEW IF EXISTS public.categorias_completas CASCADE;
DROP VIEW IF EXISTS public.productos_extendidos CASCADE;

-- Drop any remaining triggers
DROP TRIGGER IF EXISTS bc_categoria_restringida_por_edad_guard ON public.categorias;
DROP TRIGGER IF EXISTS bc_categoria_restringida_propagar_productos ON public.categorias;
DROP TRIGGER IF EXISTS bc_producto_restringido_por_edad_guard ON public.productos;
DROP TRIGGER IF EXISTS bc_transfer_line_age_restriction_guard ON public.transferencias_lineas;

-- Drop any remaining functions
DROP FUNCTION IF EXISTS public.bc_automarcar_categoria_restringida_por_edad();
DROP FUNCTION IF EXISTS public.bc_automarcar_producto_restringido_por_edad();
DROP FUNCTION IF EXISTS public.bc_propagar_categoria_restringida_a_productos();
DROP FUNCTION IF EXISTS public.bc_guard_transferencia_producto_restringido();
DROP FUNCTION IF EXISTS public.bc_producto_restringido_para_transferencia(uuid);

COMMIT;
