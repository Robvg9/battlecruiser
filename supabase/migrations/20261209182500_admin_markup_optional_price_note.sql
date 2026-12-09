-- Owner-only markup review. No price, stock, payroll or expense changes are performed.
-- Cost basis: latest direct purchase/reinvestment lot in base units; catalogue reference fallback.
CREATE TABLE private.bc_admin_markup_settings (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 objetivo numeric NOT NULL DEFAULT 30 CHECK(objetivo>=0 AND objetivo<=1000 AND objetivo=round(objetivo,2)),
 actualizado_por uuid REFERENCES auth.users(id) ON DELETE SET NULL,
 actualizado_en timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.bc_admin_markup_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.bc_admin_markup_settings FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.bc_admin_markup_set(p_objetivo numeric) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public,pg_temp AS $f$
BEGIN
 IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() THEN
  RAISE EXCEPTION 'Solo el administrador puede configurar rentabilidad.' USING ERRCODE='42501'; END IF;
 IF p_objetivo IS NULL OR p_objetivo<0 OR p_objetivo>1000 OR p_objetivo<>round(p_objetivo,2) THEN
  RAISE EXCEPTION 'Introduce un recargo objetivo válido (0–1000%%).' USING ERRCODE='22023'; END IF;
 INSERT INTO private.bc_admin_markup_settings(singleton,objetivo,actualizado_por)
 VALUES(true,p_objetivo,auth.uid()) ON CONFLICT(singleton) DO UPDATE
 SET objetivo=excluded.objetivo,actualizado_por=excluded.actualizado_por,actualizado_en=now();
 RETURN jsonb_build_object('objetivo',p_objetivo);
END $f$;
CREATE FUNCTION public.bc_admin_markup_review() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO public,pg_temp AS $f$
DECLARE v_target numeric; v_result jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() THEN
  RAISE EXCEPTION 'Solo el administrador puede consultar rentabilidad.' USING ERRCODE='42501'; END IF;
 SELECT objetivo INTO v_target FROM private.bc_admin_markup_settings WHERE singleton;
 v_target:=coalesce(v_target,30);
 WITH costs AS (
 SELECT p.id,p.nombre,p.unidad,p.precio_normal precio,
 coalesce(l.costo_unitario,nullif(p.costo_unitario_referencia,0)) costo,
 CASE WHEN l.costo_unitario IS NOT NULL THEN upper(l.origen)
 WHEN p.costo_unitario_referencia>0 THEN 'REFERENCIA_CATALOGO' ELSE 'SIN_COSTO' END fuente,
 l.fecha_compra fecha_costo
 FROM public.productos p
 LEFT JOIN LATERAL (SELECT x.costo_unitario,x.origen,x.fecha_compra
 FROM public.lotes_compra x WHERE x.producto_id=p.id AND x.origen IN ('compra','reinversion')
 AND x.costo_unitario>0 ORDER BY x.fecha_compra DESC NULLS LAST,x.creado_en DESC NULLS LAST,x.id DESC LIMIT 1) l ON true
 WHERE p.activo AND p.archivado_at IS NULL AND p.producto_padre_id IS NULL
 ), calculated AS (
 SELECT c.*,CASE WHEN costo>0 AND precio IS NOT NULL THEN round(100*(precio/costo-1),2) END recargo,
 CASE WHEN costo>0 THEN ceil(costo*(1+v_target/100)*100)/100 END sugerido,
 EXISTS(SELECT 1 FROM public.turno_jornada_cambios_precio z WHERE z.producto_id=c.id AND z.estado='PENDIENTE_CONTEO') pendiente
 FROM costs c
 )
 SELECT jsonb_build_object('objetivo',v_target,'total',count(*),
 'evaluados',count(*) FILTER(WHERE costo>0 AND precio IS NOT NULL),
 'sin_datos',count(*) FILTER(WHERE costo IS NULL OR costo<=0 OR precio IS NULL),
 'alertas',count(*) FILTER(WHERE costo>0 AND precio<costo*(1+v_target/100)),
 'productos',coalesce(jsonb_agg(jsonb_build_object('producto_id',id,'nombre',nombre,'unidad',unidad,
 'precio',precio,'costo',costo,'fuente',fuente,'fecha_costo',fecha_costo,'recargo',recargo,'sugerido',sugerido,
 'pendiente_conteo',pendiente) ORDER BY recargo,nombre,id)
 FILTER(WHERE costo>0 AND precio<costo*(1+v_target/100)),'[]'::jsonb),
 'sin_datos_productos',coalesce(jsonb_agg(jsonb_build_object('producto_id',id,'nombre',nombre,'fuente',fuente) ORDER BY nombre,id)
 FILTER(WHERE costo IS NULL OR costo<=0 OR precio IS NULL),'[]'::jsonb))
 INTO v_result FROM calculated;
 RETURN v_result;
END $f$;
REVOKE ALL ON FUNCTION public.bc_admin_markup_review() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.bc_admin_markup_set(numeric) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bc_admin_markup_review(),public.bc_admin_markup_set(numeric) TO authenticated,service_role;

-- Optional reason only for ordinary owner-requested price changes. Keep the
-- stricter historical rectification/evidence RPCs untouched.
-- Use an explicit system-generated audit label for no supplied reason, not an invented motive.
ALTER TABLE public.turno_jornada_cambios_precio DROP CONSTRAINT turno_jornada_cambios_precio_comentario_check;
ALTER TABLE public.turno_jornada_cambios_precio ADD CONSTRAINT turno_jornada_cambios_precio_comentario_check
 CHECK(length(btrim(comentario)) BETWEEN 1 AND 500);
DO $patch$
DECLARE d text; a text:=$old$  IF length(btrim(coalesce(p_comentario,'')))<5 OR length(p_comentario)>500 THEN
    RAISE EXCEPTION 'Explica el motivo del cambio (5–500 caracteres).' USING ERRCODE='22023';
  END IF;$old$;
 b text:=$new$  IF length(coalesce(p_comentario,''))>500 THEN
    RAISE EXCEPTION 'La nota opcional admite hasta 500 caracteres.' USING ERRCODE='22023';
  END IF;
  p_comentario:=coalesce(nullif(btrim(p_comentario),''),'Cambio de precio solicitado por administrador (sin nota).');$new$;
BEGIN
 SELECT pg_get_functiondef('public.bc7_solicitar_cambios_precio_jornada(uuid,jsonb,text)'::regprocedure) INTO d;
 IF (length(d)-length(replace(d,a,'')))/length(a)<>1 THEN RAISE EXCEPTION 'Optional price note anchor drift'; END IF;
 EXECUTE replace(d,a,b);
END $patch$;
