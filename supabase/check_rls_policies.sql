-- ============================================================
-- Verificar TODAS las políticas RLS que puedan causar el error
-- ============================================================

-- 1. Políticas en categorias
SELECT schemaname, tablename, policyname, roles, cmd, using_expr, check_expr
FROM pg_policies 
WHERE schemaname = 'public' AND tablename = 'categorias'
ORDER BY policyname;

-- 2. Políticas en productos
SELECT schemaname, tablename, policyname, roles, cmd, using_expr, check_expr
FROM pg_policies 
WHERE schemaname = 'public' AND tablename = 'productos'
ORDER BY policyname;

-- 3. Políticas en transferencias
SELECT schemaname, tablename, policyname, roles, cmd, using_expr, check_expr
FROM pg_policies 
WHERE schemaname = 'public' AND tablename LIKE '%transfer%'
ORDER BY policyname;

-- 4. Políticas en almacen
SELECT schemaname, tablename, policyname, roles, cmd, using_expr, check_expr
FROM pg_policies 
WHERE schemaname = 'public' AND tablename LIKE '%almacen%'
ORDER BY policyname;

-- 5. TODAS las políticas
SELECT schemaname, tablename, policyname, roles, cmd
FROM pg_policies 
WHERE schemaname = 'public'
ORDER BY tablename, policyname;

-- 6. Verificar si hay políticas que contienen JOIN
SELECT schemaname, tablename, policyname, using_expr, check_expr
FROM pg_policies 
WHERE schemaname = 'public' 
  AND (using_expr ILIKE '%JOIN%' OR check_expr ILIKE '%JOIN%' OR using_expr ILIKE '%categorias%' OR check_expr ILIKE '%categorias%')
ORDER BY tablename, policyname;
