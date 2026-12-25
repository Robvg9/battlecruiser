-- ============================================================
-- Verificar TODAS las políticas RLS en la base de datos
-- ============================================================

-- 1. Políticas que contienen JOIN
SELECT schemaname, tablename, policyname, cmd, using_expr, check_expr
FROM pg_policies 
WHERE schemaname = 'public' 
  AND (using_expr ILIKE '%JOIN%' OR check_expr ILIKE '%JOIN%')
ORDER BY tablename, policyname;

-- 2. Políticas que contienen categorias
SELECT schemaname, tablename, policyname, cmd, using_expr, check_expr
FROM pg_policies 
WHERE schemaname = 'public' 
  AND (using_expr ILIKE '%categorias%' OR check_expr ILIKE '%categorias%')
ORDER BY tablename, policyname;

-- 3. Políticas que contienen restringida_por_edad
SELECT schemaname, tablename, policyname, cmd, using_expr, check_expr
FROM pg_policies 
WHERE schemaname = 'public' 
  AND (using_expr ILIKE '%restringida_por_edad%' OR check_expr ILIKE '%restringida_por_edad%')
ORDER BY tablename, policyname;

-- 4. TODAS las políticas
SELECT schemaname, tablename, policyname, cmd, roles
FROM pg_policies 
WHERE schemaname = 'public'
ORDER BY tablename, policyname;

-- 5. Definiciones completas de las políticas
SELECT 
  schemaname,
  tablename,
  policyname,
  cmd,
  roles,
  using_expr,
  check_expr
FROM pg_policies 
WHERE schemaname = 'public'
ORDER BY tablename, policyname;
