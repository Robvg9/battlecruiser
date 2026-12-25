-- Final removal of all age-restricted transfer guards
-- This migration completely removes the age restriction system from transfers
-- Eliminates all triggers, functions, and columns related to age-restricted products
BEGIN;

-- Drop the trigger that guards transfer lines
DROP TRIGGER IF EXISTS bc_transfer_line_age_restriction_guard ON public.transferencias_lineas;

-- Drop the guard function
DROP FUNCTION IF EXISTS public.bc_guard_transferencia_producto_restringido();

-- Drop the helper function
DROP FUNCTION IF EXISTS public.bc_producto_restringido_para_transferencia(uuid);

-- Drop triggers on productos
DROP TRIGGER IF EXISTS bc_producto_restringido_por_edad_guard ON public.productos;

-- Drop triggers on categorias
DROP TRIGGER IF EXISTS bc_categoria_restringida_por_edad_guard ON public.categorias;
DROP TRIGGER IF EXISTS bc_categoria_restringida_propagar_productos ON public.categorias;

-- Drop the functions
DROP FUNCTION IF EXISTS public.bc_automarcar_categoria_restringida_por_edad();
DROP FUNCTION IF EXISTS public.bc_automarcar_producto_restringido_por_edad();
DROP FUNCTION IF EXISTS public.bc_propagar_categoria_restringida_a_productos();

-- Remove the columns from productos and categorias
ALTER TABLE public.productos DROP COLUMN IF EXISTS restringida_por_edad;
ALTER TABLE public.categorias DROP COLUMN IF EXISTS restringida_por_edad;

-- Remove comments
COMMENT ON COLUMN public.categorias.restringida_por_edad IS NULL;
COMMENT ON COLUMN public.productos.restringida_por_edad IS NULL;
COMMENT ON FUNCTION public.bc_producto_restringido_para_transferencia(uuid) IS NULL;
COMMENT ON FUNCTION public.bc_guard_transferencia_producto_restringido() IS NULL;

COMMIT;
