-- Forward migration: preserve the original purchase document alongside base stock units.
ALTER TABLE public.lotes_compra ADD COLUMN IF NOT EXISTS compra_embalaje text;
ALTER TABLE public.lotes_compra ADD COLUMN IF NOT EXISTS compra_factor numeric;
ALTER TABLE public.lotes_compra ADD COLUMN IF NOT EXISTS compra_cantidad_documento numeric;
ALTER TABLE public.lotes_compra ADD COLUMN IF NOT EXISTS compra_costo_documento numeric;
CREATE OR REPLACE FUNCTION public.bc_registrar_compra_embalajes(p_almacen_id uuid, p_proveedor text DEFAULT NULL::text, p_fecha timestamp with time zone DEFAULT now(), p_lineas jsonb DEFAULT '[]'::jsonb, p_idempotency_key uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_compra_id uuid;
  v_linea jsonb;
  v_producto_id uuid;
  v_cantidad numeric;
  v_costo numeric;
  v_costo_unitario_base numeric;
  v_presentacion_id uuid;
  v_cantidad_presentacion numeric;
  v_cantidad_final numeric;
  v_cantidad_documento numeric;
  v_total numeric := 0;
  v_usuario_nombre text;
  v_idempotente uuid;
  v_factor numeric;
  v_embalaje text;
  v_producto public.productos;
  v_padre public.productos;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No hay sesión activa.' USING ERRCODE='42501';
  END IF;
  IF NOT public.tiene_permiso('productos','crear') THEN
    RAISE EXCEPTION 'Sin permiso para registrar compras' USING ERRCODE='42501';
  END IF;
  IF NOT public.bc_actor_is_admin() AND NOT EXISTS (
    SELECT 1
    FROM public.turno_tramos tr
    JOIN public.turno_sesiones s ON s.id=tr.turno_sesion_id
    JOIN public.turnos t ON t.id=s.turno_id
    WHERE tr.usuario_id=v_uid
      AND tr.estado='ACTIVO'
      AND s.almacen_id=p_almacen_id
      AND s.estado IN ('EN_CURSO','ACTIVA','ACTIVO')
  ) THEN
    RAISE EXCEPTION 'La compra debe ser recibida por la persona que tiene una sesión activa en el punto de venta';
  END IF;
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'Se requiere idempotency_key';
  END IF;
  IF p_lineas IS NULL OR jsonb_array_length(p_lineas)=0 THEN
    RAISE EXCEPTION 'La compra debe tener al menos un producto';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.almacenes WHERE id=p_almacen_id) THEN
    RAISE EXCEPTION 'Almacén no encontrado';
  END IF;

  v_idempotente := private.reclamar_idempotencia(
    p_idempotency_key,v_uid,'bc_registrar_compra_embalajes',
    jsonb_build_object(
      'almacen_id',p_almacen_id,'proveedor',p_proveedor,
      'fecha',p_fecha,'lineas',p_lineas
    )
  );
  IF v_idempotente IS NOT NULL THEN
    RETURN v_idempotente;
  END IF;

  SELECT nombre INTO v_usuario_nombre
  FROM public.usuarios WHERE id=v_uid;

  INSERT INTO public.compras(
    almacen_id,proveedor,fecha,usuario_id,usuario_nombre,total,idempotency_key
  )
  VALUES(
    p_almacen_id,nullif(trim(p_proveedor),''),coalesce(p_fecha,now()),
    v_uid,v_usuario_nombre,0,p_idempotency_key
  )
  RETURNING id INTO v_compra_id;

  -- Deterministic lock order for products and their families.
  PERFORM p.id FROM public.productos p WHERE p.id IN (
    SELECT (line->>'producto_id')::uuid FROM jsonb_array_elements(p_lineas) line
    UNION SELECT child.producto_padre_id FROM public.productos child WHERE child.id IN (
      SELECT (line->>'producto_id')::uuid FROM jsonb_array_elements(p_lineas) line
    )
  ) ORDER BY p.id FOR UPDATE;
  FOR v_linea IN SELECT * FROM jsonb_array_elements(p_lineas) LOOP
    v_producto_id := nullif(v_linea->>'producto_id','')::uuid;
    v_cantidad := nullif(v_linea->>'cantidad','')::numeric;
    v_costo := nullif(v_linea->>'costo_unitario','')::numeric;
    v_presentacion_id := nullif(v_linea->>'presentacion_id','')::uuid;
    v_cantidad_presentacion := nullif(v_linea->>'cantidad_presentacion','')::numeric;

    IF v_producto_id IS NULL THEN
      RAISE EXCEPTION 'Producto requerido en cada línea';
    END IF;
    SELECT * INTO v_producto FROM public.productos WHERE id=v_producto_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Producto no encontrado'; END IF;
    IF v_producto.inventario_mixto AND v_producto.producto_padre_id IS NULL THEN
      RAISE EXCEPTION 'Selecciona una variante del producto mixto';
    END IF;
    IF v_producto.producto_padre_id IS NOT NULL THEN
      SELECT * INTO v_padre FROM public.productos WHERE id=v_producto.producto_padre_id;
      IF NOT FOUND OR v_padre.activo IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'La familia del producto no está activa';
      END IF;
    END IF;
    IF v_producto.archivado_at IS NOT NULL THEN
      -- The existing RPC keeps the edit permission check and archive history.
      PERFORM public.bc_producto_restaurar(v_producto_id,'Restauración automática por compra '||v_compra_id::text);
    ELSIF v_producto.activo IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'El producto está desactivado manualmente';
    END IF;
    v_factor := nullif(v_linea->>'factor_compra','')::numeric;
    v_embalaje := nullif(btrim(coalesce(v_linea->>'nombre_embalaje','')),'');
    IF v_factor IS NOT NULL OR v_embalaje IS NOT NULL THEN
      IF v_factor IS NULL OR v_factor NOT BETWEEN 1 AND 100000 OR v_factor<>trunc(v_factor)
        OR v_embalaje IS NULL OR length(v_embalaje)>80 OR v_presentacion_id IS NOT NULL
        OR v_cantidad_presentacion IS NOT NULL OR v_cantidad IS NULL OR v_cantidad<=0
        OR v_cantidad<>trunc(v_cantidad) THEN
        RAISE EXCEPTION 'Embalaje inválido o incompatible con presentación';
      END IF;
    END IF;
    IF v_costo IS NULL OR v_costo < 0 OR v_costo::text IN ('NaN','Infinity','-Infinity') THEN
      RAISE EXCEPTION 'Costo inválido en línea de compra';
    END IF;

    IF v_factor IS NOT NULL THEN
      v_cantidad_final := v_cantidad * v_factor;
      v_cantidad_documento := v_cantidad;
    ELSIF v_presentacion_id IS NOT NULL THEN
      IF v_cantidad_presentacion IS NULL OR v_cantidad_presentacion <= 0 THEN
        RAISE EXCEPTION 'Cantidad de presentación inválida en línea de compra';
      END IF;
      SELECT unidades_base INTO v_cantidad_final
      FROM public.obtener_conversion_presentacion(
        v_producto_id,v_presentacion_id,v_cantidad_presentacion
      );
      v_cantidad_documento := v_cantidad_presentacion;
    ELSE
      v_cantidad_final := v_cantidad;
      v_cantidad_documento := v_cantidad;
    END IF;

    IF v_cantidad_final IS NULL OR v_cantidad_final <= 0 OR v_cantidad_final::text IN ('NaN','Infinity','-Infinity') THEN
      RAISE EXCEPTION 'Cantidad inválida en línea de compra';
    END IF;
    IF v_factor IS NOT NULL THEN
      v_costo_unitario_base := v_costo / v_factor;
    ELSIF v_presentacion_id IS NOT NULL THEN
      v_costo_unitario_base := v_costo / (v_cantidad_final / v_cantidad_presentacion);
    ELSE
      v_costo_unitario_base := v_costo;
    END IF;

    INSERT INTO public.lotes_compra(
      producto_id,almacen_id,cantidad_inicial,cantidad_restante,
      costo_unitario,fecha_compra,origen,usuario_id,compra_id,
      compra_embalaje,compra_factor,compra_cantidad_documento,compra_costo_documento
    )
    VALUES(
      v_producto_id,p_almacen_id,v_cantidad_final,v_cantidad_final,
      v_costo_unitario_base,coalesce(p_fecha,now()),'compra',v_uid,v_compra_id,
      v_embalaje,v_factor,v_cantidad_documento,v_costo
    );

    PERFORM private.bc_apply_stock_purchase_increment(
      v_producto_id,p_almacen_id,v_cantidad_final
    );

    v_total := v_total + (v_cantidad_documento * v_costo);
  END LOOP;

  UPDATE public.compras SET total=v_total WHERE id=v_compra_id;
  UPDATE private.operaciones_idempotencia
  SET resultado_id=v_compra_id
  WHERE idempotency_key=p_idempotency_key;
  RETURN v_compra_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.bc_registrar_compra_embalajes(uuid,text,timestamptz,jsonb,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bc_registrar_compra_embalajes(uuid,text,timestamptz,jsonb,uuid) TO authenticated;
