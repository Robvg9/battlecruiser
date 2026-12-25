-- ============================================================
-- DIAGNÓSTICO: Encontrar qué está causando el error con categorias_1.restringida_por_edad
-- ============================================================
-- Ejecuta esto para identificar el objeto problemático

-- 1. Verificar si la columna aún existe
SELECT 
  table_name,
  column_name,
  data_type
FROM information_schema.columns 
WHERE column_name = 'restringida_por_edad'
  AND table_schema = 'public';

-- 2. Buscar vistas que contengan referencia a la columna
SELECT 
  schemaname,
  viewname,
  definition
FROM pg_views 
WHERE definition ILIKE '%restringida_por_edad%' 
  AND schemaname = 'public';

-- 3. Buscar vistas que hagan JOIN con categorias
SELECT 
  schemaname,
  viewname,
  definition
FROM pg_views 
WHERE definition ILIKE '%JOIN%categorias%' 
  AND schemaname = 'public';

-- 4. Buscar funciones que contengan referencia a la columna
SELECT 
  proname,
  prosrc
FROM pg_proc 
WHERE prosrc ILIKE '%restringida_por_edad%' 
  AND pronamespace = 'public'::regnamespace;

-- 5. Buscar triggers que contengan referencia a la columna
SELECT 
  tgname,
  tgrelid::regclass,
  pg_get_triggerdef(oid)
FROM pg_trigger 
WHERE pg_get_triggerdef(oid) ILIKE '%restringida_por_edad%' 
  AND tgnamespace = 'public'::regnamespace;

-- 6. Buscar políticas RLS que puedan hacer JOIN
SELECT 
  schemaname,
  tablename,
  policyname,
  roles,
  cmd,
  using_expr,
  check_expr
FROM pg_policies 
WHERE schemaname = 'public' 
  AND (using_expr ILIKE '%categorias%' OR check_expr ILIKE '%categorias%');

-- 7. Buscar cualquier objeto que contenga "restringida_por_edad"
SELECT 
  'pg_class' as type, 
  relname as name,
  pg_get_functiondef(oid) as definition
FROM pg_class 
WHERE pg_get_functiondef(oid) ILIKE '%restringida_por_edad%'
UNION ALL
SELECT 
  'pg_proc' as type,
  proname as name,
  prosrc as definition
FROM pg_proc 
WHERE prosrc ILIKE '%restringida_por_edad%'
UNION ALL
SELECT 
  'pg_trigger' as type,
  tgname as name,
  pg_get_triggerdef(oid) as definition
FROM pg_trigger 
WHERE pg_get_triggerdef(oid) ILIKE '%restringida_por_edad%'
UNION ALL
SELECT 
  'pg_views' as type,
  viewname as name,
  definition
FROM pg_views 
WHERE definition ILIKE '%restringida_por_edad%'
  AND schemaname = 'public';

-- 8. Mostrar todas las vistas que existen
SELECT schemaname, viewname FROM pg_views WHERE schemaname = 'public' ORDER BY viewname;

-- 9. Mostrar todas las funciones que existen
SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace ORDER BY proname;

-- ============================================================
-- INSTRUCCIONES:
-- ============================================================
-- 1. Ejecuta este SQL en https://app.supabase.com/project/papxnkkjtkxsitcsvcme/sql
-- 2. Copia el resultado y envíamelo
-- 3. Así podré identificar exactamente qué objeto está causando el error
