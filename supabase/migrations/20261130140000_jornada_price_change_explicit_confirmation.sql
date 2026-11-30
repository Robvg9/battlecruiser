BEGIN;
-- Refuse to classify an inventory shortage as an old-price sale unless the worker explicitly confirms it.
CREATE OR REPLACE FUNCTION public.bc7_confirmar_cambios_precio_conteo(p_turno_sesion_id uuid, p_conteos jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_program public.turno_jornada_programacion;
  v_change public.turno_jornada_cambios_precio;
  v_item jsonb;
  v_product_id uuid;
  v_counted numeric;
  v_expected numeric;
  v_sold_before numeric;
  v_previous_sold numeric;
  v_pending integer;
  v_confirmed integer:=0;
  v_before jsonb:='[]'::jsonb;
  v_after jsonb:='[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión.' USING ERRCODE='42501';
  END IF;
  IF p_conteos IS NULL OR jsonb_typeof(p_conteos)<>'array' OR jsonb_array_length(p_conteos)=0 THEN
    RAISE EXCEPTION 'Debes contar todos los productos pendientes.' USING ERRCODE='22023';
  END IF;
  IF EXISTS(
    SELECT 1 FROM jsonb_array_elements(p_conteos) x(value)
    WHERE jsonb_typeof(x.value)<>'object'
      OR coalesce(x.value->>'producto_id','') !~* '^[0-9a-f-]{36}$'
      OR coalesce(x.value->>'cantidad','') !~ '^([0-9]+([.][0-9]{1,4})?|[.][0-9]{1,4})$'
      OR (x.value->>'cantidad')::numeric<0
  ) THEN
    RAISE EXCEPTION 'Todas las cantidades deben ser válidas y no negativas.' USING ERRCODE='22023';
  END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(p_conteos))
     <> (SELECT count(DISTINCT (x.value->>'producto_id')::uuid) FROM jsonb_array_elements(p_conteos) x(value)) THEN
    RAISE EXCEPTION 'No repitas un producto en el conteo.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_s FROM public.turno_sesiones WHERE id=p_turno_sesion_id FOR UPDATE;
  IF NOT FOUND OR v_s.bloque<>'JORNADA' OR v_s.estado<>'EN_CURSO'
     OR NOT EXISTS(
       SELECT 1 FROM public.turno_tramos tr
       WHERE tr.turno_sesion_id=v_s.id AND tr.usuario_id=auth.uid() AND tr.estado='ACTIVO'
     ) THEN
    RAISE EXCEPTION 'Solo la dependienta que está trabajando en esta Jornada puede confirmar el conteo.' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_program FROM public.turno_jornada_programacion WHERE id=v_s.jornada_programacion_id;

  PERFORM 1 FROM public.turno_jornada_cambios_precio
  WHERE turno_sesion_id=v_s.id AND estado='PENDIENTE_CONTEO'
  FOR UPDATE;
  SELECT count(*)::integer INTO v_pending
  FROM public.turno_jornada_cambios_precio
  WHERE turno_sesion_id=v_s.id AND estado='PENDIENTE_CONTEO';

  IF v_pending=0 OR v_pending<>(SELECT count(*) FROM jsonb_array_elements(p_conteos)) THEN
    RAISE EXCEPTION 'Debes contar todos los productos pendientes en una sola confirmación.' USING ERRCODE='23514';
  END IF;

  FOR v_change IN
    SELECT * FROM public.turno_jornada_cambios_precio
    WHERE turno_sesion_id=v_s.id AND estado='PENDIENTE_CONTEO'
    ORDER BY producto_id,creado_en
    FOR UPDATE
  LOOP
    v_product_id:=v_change.producto_id;
    SELECT x.value,(x.value->>'cantidad')::numeric INTO v_item,v_counted
    FROM jsonb_array_elements(p_conteos) x(value)
    WHERE (x.value->>'producto_id')::uuid=v_product_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Falta contar el producto %.',v_product_id USING ERRCODE='23514';
    END IF;

    SELECT coalesce(s.cantidad_actual,0)::numeric INTO v_expected
    FROM public.bc7_jornada_saldos_operativos(v_s.id) s
    WHERE s.producto_id=v_product_id;
    v_expected:=coalesce(v_expected,0);
    SELECT coalesce(sum(c.unidades_vendidas_precio_anterior),0)::numeric
      INTO v_previous_sold
    FROM public.turno_jornada_cambios_precio c
    WHERE c.turno_sesion_id=v_s.id AND c.producto_id=v_product_id AND c.estado='APLICADO';
    v_sold_before:=greatest(0,v_expected-v_counted-coalesce(v_previous_sold,0));

    IF v_sold_before>0 AND coalesce((v_item->>'confirmar_venta_precio_anterior')::boolean,false) IS NOT TRUE THEN
      RAISE EXCEPTION 'El conteo detecta % unidad(es) menos que el saldo teórico. Confirma expresamente que fueron vendidas antes del cambio; si corresponden a rotura, merma o error de conteo, registra la incidencia o corrige el conteo antes de continuar.',v_sold_before
        USING ERRCODE='23514';
    END IF;

    PERFORM set_config('app.bc_product_values_source','JORNADA_CORRECTION',true);
    PERFORM set_config('app.bc_product_values_session_id',v_s.id::text,true);
    PERFORM set_config('app.bc_product_values_comment','Cambio de precio/costo confirmado tras conteo físico obligatorio.',true);

    UPDATE public.productos
    SET precio_normal=v_change.precio_nuevo,
        costo_unitario_referencia=coalesce(v_change.costo_nuevo,costo_unitario_referencia)
    WHERE id=v_product_id
      AND activo=true
      AND producto_padre_id IS NULL
      AND precio_normal=v_change.precio_anterior
      AND (v_change.costo_nuevo IS NULL OR costo_unitario_referencia IS NOT DISTINCT FROM v_change.costo_anterior);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'El precio o costo de catálogo de % cambió desde que se solicitó. No se aplicó ningún cambio; Administración debe revisar el caso.',v_product_id USING ERRCODE='40001';
    END IF;

    UPDATE public.turno_jornada_cambios_precio
    SET estado='APLICADO',
        stock_sistema=v_expected,
        stock_contado=v_counted,
        unidades_vendidas_precio_anterior=v_sold_before,
        confirmado_por=auth.uid(),
        confirmado_en=now()
    WHERE id=v_change.id;

    v_before:=v_before||jsonb_build_array(jsonb_build_object(
      'producto_id',v_product_id,
      'precio_anterior',v_change.precio_anterior,
      'costo_anterior',v_change.costo_anterior,
      'stock_sistema',v_expected
    ));
    v_after:=v_after||jsonb_build_array(jsonb_build_object(
      'producto_id',v_product_id,
      'precio_nuevo',v_change.precio_nuevo,
      'costo_nuevo',v_change.costo_nuevo,
      'stock_contado',v_counted,
      'unidades_vendidas_precio_anterior',v_sold_before
    ));
    v_confirmed:=v_confirmed+1;
  END LOOP;

  INSERT INTO public.turno_jornada_eventos(
    almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues
  ) VALUES(
    v_s.almacen_id,v_program.id,auth.uid(),'CAMBIOS_PRECIO_APLICADOS',
    'Conteo físico obligatorio confirmado por la dependienta.',
    v_before,
    jsonb_build_object('cambios',v_after,'productos_aplicados',v_confirmed)
  );

  RETURN jsonb_build_object(
    'ok',true,
    'productos_aplicados',v_confirmed,
    'catalogo_actualizado',true,
    'ventas_anteriores_conservan_precio',true
  );
END;
$function$;

COMMENT ON FUNCTION public.bc7_confirmar_cambios_precio_conteo(uuid,jsonb) IS 'Jornada price change: requires explicit worker confirmation when stock shortfall is valued as pre-change sales.';
COMMIT;
