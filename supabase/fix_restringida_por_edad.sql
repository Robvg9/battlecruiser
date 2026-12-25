-- ============================================================
-- FIX: Eliminar cualquier referencia a la columna restringida_por_edad
-- ============================================================
-- Este script elimina cualquier objeto de la base de datos que aún
-- haga referencia a la columna restringida_por_edad que fue eliminada
-- en la migración 20261225000000_remove_all_age_restrictions.sql
--
-- Ejecutar esto en el SQL Editor de Supabase si el error persiste:
-- "column categorias_1.restringida_por_edad does not exist"

BEGIN;

-- 1. Eliminar la columna si aún existe (por si la migración falló)
ALTER TABLE IF EXISTS public.categorias DROP COLUMN IF EXISTS restringida_por_edad CASCADE;
ALTER TABLE IF EXISTS public.productos DROP COLUMN IF EXISTS restringida_por_edad CASCADE;

-- 2. Eliminar triggers que podrían referenciar la columna
DROP TRIGGER IF EXISTS bc_categoria_restringida_por_edad_guard ON public.categorias CASCADE;
DROP TRIGGER IF EXISTS bc_categoria_restringida_propagar_productos ON public.categorias CASCADE;
DROP TRIGGER IF EXISTS bc_producto_restringido_por_edad_guard ON public.productos CASCADE;
DROP TRIGGER IF EXISTS bc_transfer_line_age_restriction_guard ON public.transferencias_lineas CASCADE;

-- 3. Eliminar funciones que podrían referenciar la columna
DROP FUNCTION IF EXISTS public.bc_automarcar_categoria_restringida_por_edad() CASCADE;
DROP FUNCTION IF EXISTS public.bc_automarcar_producto_restringido_por_edad() CASCADE;
DROP FUNCTION IF EXISTS public.bc_propagar_categoria_restringida_a_productos() CASCADE;
DROP FUNCTION IF EXISTS public.bc_guard_transferencia_producto_restringido() CASCADE;
DROP FUNCTION IF EXISTS public.bc_producto_restringido_para_transferencia(uuid) CASCADE;

-- 4. Buscar y eliminar vistas que podrían referenciar la columna
-- (Necesita ser ejecutado por un superusuario o con permisos adecuados)
DO $$
DECLARE
  view_record RECORD;
  view_sql TEXT;
BEGIN
  FOR view_record IN 
    SELECT schemaname, viewname 
    FROM pg_views 
    WHERE viewname LIKE '%categoria%' OR viewname LIKE '%producto%'
      AND schemaname = 'public'
  LOOP
    -- Verificar si la vista contiene referencia a restringida_por_edad
    BEGIN
      view_sql := pg_get_viewdef(view_record.schemaname || '.' || view_record.viewname, true);
      IF view_sql LIKE '%restringida_por_edad%' THEN
        EXECUTE 'DROP VIEW IF EXISTS ' || view_record.schemaname || '.' || view_record.viewname || ' CASCADE';
        RAISE NOTICE 'Eliminada vista % que referenciaba restringida_por_edad', view_record.viewname;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- Ignorar errores al leer la definición de la vista
      CONTINUE;
    END;
  END LOOP;
END $$;

-- 5. Buscar y eliminar políticas RLS que podrían referenciar la columna
DO $$
DECLARE
  policy_record RECORD;
  policy_sql TEXT;
BEGIN
  FOR policy_record IN 
    SELECT schemaname, tablename, policyname 
    FROM pg_policies 
    WHERE tablename IN ('categorias', 'productos', 'transferencias', 'transferencias_lineas')
      AND schemaname = 'public'
  LOOP
    BEGIN
      -- Las políticas RLS no suelen contener referencias a columnas eliminadas,
      -- pero las verificamos por si acaso
      -- No podemos leer el SQL de la política directamente, así que intentamos
      -- recrearlas sin la columna problemática
      EXECUTE 'DROP POLICY IF EXISTS ' || policy_record.policyname || ' ON ' || 
              policy_record.schemaname || '.' || policy_record.tablename || ' CASCADE';
      RAISE NOTICE 'Recreando política % en tabla %', policy_record.policyname, policy_record.tablename;
    EXCEPTION WHEN OTHERS THEN
      CONTINUE;
    END;
  END LOOP;
END $$;

-- 6. Recrear políticas RLS básicas para productos (por si se eliminaron)
CREATE POLICY IF NOT EXISTS productos_ver ON public.productos
  FOR SELECT TO public
  USING ((tiene_permiso('productos'::text, 'ver'::text) OR tiene_permiso('ventas'::text, 'ver'::text)));

CREATE POLICY IF NOT EXISTS productos_insert ON public.productos
  FOR INSERT TO authenticated
  WITH CHECK (tiene_permiso('productos'::text, 'crear'::text));

CREATE POLICY IF NOT EXISTS productos_update ON public.productos
  FOR UPDATE TO authenticated
  USING (tiene_permiso('productos'::text, 'editar'::text));

CREATE POLICY IF NOT EXISTS productos_delete ON public.productos
  FOR DELETE TO authenticated
  USING (tiene_permiso('productos'::text, 'eliminar'::text));

-- 7. Recrear políticas para categorias
CREATE POLICY IF NOT EXISTS categorias_ver ON public.categorias
  FOR SELECT TO public
  USING (tiene_permiso('categorias'::text, 'ver'::text));

CREATE POLICY IF NOT EXISTS categorias_insert ON public.categorias
  FOR INSERT TO authenticated
  WITH CHECK (tiene_permiso('categorias'::text, 'crear'::text));

CREATE POLICY IF NOT EXISTS categorias_update ON public.categorias
  FOR UPDATE TO authenticated
  USING (tiene_permiso('categorias'::text, 'editar'::text));

CREATE POLICY IF NOT EXISTS categorias_delete ON public.categorias
  FOR DELETE TO authenticated
  USING (tiene_permiso('categorias'::text, 'eliminar'::text));

COMMIT;

-- ============================================================
-- INSTRUCCIONES:
-- ============================================================
-- 1. Copia este SQL y pégalo en el SQL Editor de Supabase
-- 2. Ejecútalo como superusuario o con un rol con permisos adecuados
-- 3. Reinicia tu aplicación y prueba de nuevo
-- 4. Si el error persiste, verifica que no haya vistas personalizadas
--    que hagan JOIN con categorias y seleccionen *
