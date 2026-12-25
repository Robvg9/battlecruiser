-- ============================================================
-- SCRIPT AGRESIVO: Eliminar TODAS las referencias a categorias.restringida_por_edad
-- ============================================================
-- Ejecutar esto si el error persiste después del script anterior
-- Este script busca y elimina cualquier objeto que pueda referenciar la columna eliminada

-- 1. Eliminar la columna si aún existe (por si acaso)
ALTER TABLE IF EXISTS public.categorias DROP COLUMN IF EXISTS restringida_por_edad CASCADE;
ALTER TABLE IF EXISTS public.productos DROP COLUMN IF EXISTS restringida_por_edad CASCADE;

-- 2. Eliminar TODOS los triggers relacionados
DROP TRIGGER IF EXISTS bc_categoria_restringida_por_edad_guard ON public.categorias CASCADE;
DROP TRIGGER IF EXISTS bc_categoria_restringida_propagar_productos ON public.categorias CASCADE;
DROP TRIGGER IF EXISTS bc_producto_restringido_por_edad_guard ON public.productos CASCADE;
DROP TRIGGER IF EXISTS bc_transfer_line_age_restriction_guard ON public.transferencias_lineas CASCADE;

-- 3. Eliminar TODAS las funciones relacionadas
DROP FUNCTION IF EXISTS public.bc_automarcar_categoria_restringida_por_edad() CASCADE;
DROP FUNCTION IF EXISTS public.bc_automarcar_producto_restringido_por_edad() CASCADE;
DROP FUNCTION IF EXISTS public.bc_propagar_categoria_restringida_a_productos() CASCADE;
DROP FUNCTION IF EXISTS public.bc_guard_transferencia_producto_restringido() CASCADE;
DROP FUNCTION IF EXISTS public.bc_producto_restringido_para_transferencia(uuid) CASCADE;

-- 4. Buscar y eliminar TODAS las vistas que contengan "categoria" o "producto" y que puedan tener la columna
-- Esto es agresivo pero necesario
DO $$
DECLARE
  view_rec RECORD;
  view_def TEXT;
BEGIN
  FOR view_rec IN 
    SELECT schemaname, viewname 
    FROM pg_views 
    WHERE schemaname = 'public'
      AND (viewname ILIKE '%categoria%' OR viewname ILIKE '%producto%' OR viewname ILIKE '%transfer%')
  LOOP
    BEGIN
      view_def := pg_get_viewdef(view_rec.schemaname || '.' || view_rec.viewname, true);
      -- Si la vista contiene referencia a restringida_por_edad, eliminarla
      IF view_def ILIKE '%restringida_por_edad%' THEN
        EXECUTE 'DROP VIEW IF EXISTS ' || view_rec.schemaname || '.' || view_rec.viewname || ' CASCADE';
        RAISE NOTICE 'Eliminada vista % porque referenciaba restringida_por_edad', view_rec.viewname;
      END IF;
      -- También eliminar vistas que hagan JOIN con categorias y seleccionen *
      IF view_def ILIKE '%JOIN%categorias%' AND view_def ILIKE '%\*%' THEN
        EXECUTE 'DROP VIEW IF EXISTS ' || view_rec.schemaname || '.' || view_rec.viewname || ' CASCADE';
        RAISE NOTICE 'Eliminada vista % porque hace JOIN con categorias y selecciona *', view_rec.viewname;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'No se pudo verificar la vista %: %', view_rec.viewname, SQLERRM;
      CONTINUE;
    END;
  END LOOP;
END $$;

-- 5. Recrear la vista bc7_transfer_receipt_candidates (por si fue eliminada)
CREATE OR REPLACE VIEW public.bc7_transfer_receipt_candidates AS
SELECT l.id AS link_id,s.id AS session_id,p.responsable_id AS responsible_id,
       t.id AS transfer_id,t.fecha AS transfer_at,ao.nombre AS origin,ad.nombre AS destination,
       coalesce(sender.nombre,'Sin registrar') AS sender,
       coalesce(receiver.nombre,'Sin registrar') AS receiver,
       coalesce(resp.nombre,'Responsable') AS responsible,
       coalesce((SELECT jsonb_agg(jsonb_build_object('id',tl.id,'product',pr.nombre,'expected',tl.cantidad)
                     ORDER BY pr.nombre,tl.id)
                 FROM public.transferencias_lineas tl
                 JOIN public.productos pr ON pr.id=tl.producto_id
                 WHERE tl.transferencia_id=t.id),'[]'::jsonb) AS lines
FROM public.turno_jornada_entradas_vinculadas l
JOIN public.transferencias t ON t.id=l.transferencia_id
JOIN public.turno_sesiones s ON s.id=l.turno_sesion_id AND s.almacen_id=t.almacen_destino_id
JOIN public.turno_jornada_programacion p ON p.id=s.jornada_programacion_id
JOIN public.almacenes ao ON ao.id=t.almacen_origen_id
JOIN public.almacenes ad ON ad.id=t.almacen_destino_id AND ad.tipo='minorista'
JOIN public.usuarios resp ON resp.id=p.responsable_id AND resp.activo AND NOT coalesce(resp.archivado,false)
LEFT JOIN public.usuarios sender ON sender.id=t.creado_por
LEFT JOIN public.usuarios receiver ON receiver.id=t.recibido_por
WHERE lower(t.estado)='completada'
AND (s.estado='EN_CURSO' OR l.vinculado_en >= timestamptz '2026-12-13 00:00:00+00')
AND EXISTS(SELECT 1 FROM public.turno_asignaciones x WHERE x.turno_sesion_id=s.id AND x.usuario_id=p.responsable_id
           AND x.asignado_at<=t.fecha AND (x.retirado_at IS NULL OR x.retirado_at>=t.fecha))
AND (SELECT count(DISTINCT x.usuario_id) FROM public.turno_asignaciones x WHERE x.turno_sesion_id=s.id
     AND x.asignado_at<=t.fecha AND (x.retirado_at IS NULL OR x.retirado_at>=t.fecha))=1;

-- 6. Verificar políticas RLS en productos y categorias
-- y recrearlas si es necesario
DROP POLICY IF EXISTS productos_ver ON public.productos;
CREATE POLICY productos_ver ON public.productos
  FOR SELECT TO public
  USING ((tiene_permiso('productos'::text, 'ver'::text) OR tiene_permiso('ventas'::text, 'ver'::text)));

DROP POLICY IF EXISTS categorias_ver ON public.categorias;
CREATE POLICY categorias_ver ON public.categorias
  FOR SELECT TO public
  USING (tiene_permiso('categorias'::text, 'ver'::text));

-- 7. Asegurar que la tabla categorias existe y tiene las columnas básicas
-- (por si algo salió mal)
DO $$
BEGIN
  PERFORM 1 FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'categorias' AND column_name = 'id';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'La tabla categorias no existe o no tiene columna id';
  END IF;
  
  PERFORM 1 FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'categorias' AND column_name = 'nombre';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'La tabla categorias no tiene columna nombre';
  END IF;
  
  -- Verificar que NO existe la columna restringida_por_edad
  PERFORM 1 FROM information_schema.columns 
    WHERE table_schema = 'public' AND table_name = 'categorias' AND column_name = 'restringida_por_edad';
  IF FOUND THEN
    RAISE EXCEPTION '¡LA COLUMNA restringida_por_edad AÚN EXISTE en categorias!';
  END IF;
  
  RAISE NOTICE 'Verificación completada: tabla categorias está limpia';
END $$;

-- 8. Grant permisos básicos
GRANT SELECT ON public.categorias TO authenticated;
GRANT SELECT ON public.productos TO authenticated;
GRANT SELECT ON public.transferencias TO authenticated;
GRANT SELECT ON public.transferencias_lineas TO authenticated;

COMMIT;

-- ============================================================
-- INSTRUCCIONES:
-- ============================================================
-- 1. Copia TODO este SQL
-- 2. Pégalo en https://app.supabase.com/project/papxnkkjtkxsitcsvcme/sql
-- 3. Ejecútalo
-- 4. Reinicia tu PWA
-- 5. Si el error persiste, hay algo muy raro en tu BD
