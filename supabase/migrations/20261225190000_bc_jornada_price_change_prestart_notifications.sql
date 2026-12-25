-- BattleCruiser: permit price-change requests before the responsible worker starts,
-- notify the assigned worker in-app, and keep price application behind the physical count.
CREATE OR REPLACE FUNCTION public.bc7_cambios_precio_contexto()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_context jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() THEN
    RAISE EXCEPTION 'Solo el Dueño/Admin puede preparar cambios de precio.' USING ERRCODE='42501';
  END IF;

  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'sesion_id',s.id,
      'turno_id',s.turno_id,
      'almacen_id',s.almacen_id,
      'almacen_nombre',a.nombre,
      'fecha',s.fecha,
      'fecha_inicio',coalesce((SELECT min(p2.fecha) FROM public.turno_jornada_programacion p2 WHERE p2.turno_id=s.turno_id AND p2.almacen_id=s.almacen_id AND p2.estado IN ('PROGRAMADA','DESCANSO')),s.fecha),
      'fecha_fin',coalesce((SELECT max(p2.fecha) FROM public.turno_jornada_programacion p2 WHERE p2.turno_id=s.turno_id AND p2.almacen_id=s.almacen_id AND p2.estado IN ('PROGRAMADA','DESCANSO')),s.fecha),
      'estado_sesion',s.estado,
      'hora_inicio_prevista',jp.hora_inicio_prevista,
      'hora_fin_prevista',jp.hora_fin_prevista,
      'zona_horaria',jp.zona_horaria,
      'responsable_id',jp.responsable_id,
      'productos',coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'producto_id',p.producto_id,
          'nombre',p.nombre,
          'unidad',pr.unidad,
          'precio_actual',coalesce(pr.precio_normal,0),
          'costo_actual',coalesce(pr.costo_unitario_referencia,0),
          'stock_sistema',p.stock_actual
        ) ORDER BY p.nombre,p.producto_id)
        FROM public.bc7_productos_ajuste_jornada(s.id) p
        JOIN public.productos pr ON pr.id=p.producto_id
        WHERE p.producto_padre_id IS NULL
      ),'[]'::jsonb)
    ) ORDER BY s.fecha,s.numero_dia
  ),'[]'::jsonb)
  INTO v_context
  FROM public.turno_sesiones s
  JOIN public.turno_jornada_programacion jp ON jp.id=s.jornada_programacion_id
  JOIN public.almacenes a ON a.id=s.almacen_id
  WHERE s.bloque='JORNADA'
    AND a.tipo='minorista'
    AND (
      (
        s.estado='PROGRAMADA'
        AND jp.estado='PROGRAMADA'
        AND jp.trabaja IS TRUE
        AND jp.responsable_id IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM public.turno_asignaciones ta
          WHERE ta.turno_sesion_id=s.id
            AND ta.usuario_id=jp.responsable_id
            AND ta.retirado_at IS NULL
        )
      )
      OR
      (
        s.estado='EN_CURSO'
        AND EXISTS (
          SELECT 1 FROM public.turno_tramos tr
          WHERE tr.turno_sesion_id=s.id AND tr.estado='ACTIVO'
        )
      )
    );
  RETURN v_context;
END;
$function$;

CREATE OR REPLACE FUNCTION public.bc7_solicitar_cambios_precio_jornada(
  p_turno_sesion_id uuid,
  p_cambios jsonb,
  p_comentario text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_program public.turno_jornada_programacion;
  v_item jsonb;
  v_product_id uuid;
  v_new_price numeric;
  v_old_price numeric;
  v_new_cost numeric;
  v_old_cost numeric;
  v_count integer:=0;
  v_before jsonb:='[]'::jsonb;
  v_after jsonb:='[]'::jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() THEN
    RAISE EXCEPTION 'Solo el Dueño/Admin puede solicitar un cambio de precio.' USING ERRCODE='42501';
  END IF;
  IF p_cambios IS NULL OR jsonb_typeof(p_cambios)<>'array'
     OR jsonb_array_length(p_cambios)=0 OR jsonb_array_length(p_cambios)>100 THEN
    RAISE EXCEPTION 'Selecciona entre 1 y 100 productos.' USING ERRCODE='22023';
  END IF;
  IF length(coalesce(p_comentario,''))>500 THEN
    RAISE EXCEPTION 'La nota opcional admite hasta 500 caracteres.' USING ERRCODE='22023';
  END IF;
  p_comentario:=coalesce(nullif(btrim(p_comentario),''),'Cambio de precio solicitado por administrador (sin nota).');
  IF EXISTS(
    SELECT 1 FROM jsonb_array_elements(p_cambios) x(value)
    WHERE jsonb_typeof(x.value)<>'object'
      OR coalesce(x.value->>'producto_id','') !~* '^[0-9a-f-]{36}$'
      OR coalesce(x.value->>'precio_nuevo','') !~ '^([0-9]+([.][0-9]{1,4})?|[.][0-9]{1,4})$'
      OR (x.value->>'precio_nuevo')::numeric<0
      OR (
        nullif(x.value->>'costo_nuevo','') IS NOT NULL
        AND (
          nullif(x.value->>'costo_nuevo','') !~ '^([0-9]+([.][0-9]{1,4})?|[.][0-9]{1,4})$'
          OR CASE
            WHEN nullif(x.value->>'costo_nuevo','') ~ '^([0-9]+([.][0-9]{1,4})?|[.][0-9]{1,4})$'
            THEN nullif(x.value->>'costo_nuevo','')::numeric < 0
            ELSE false
          END
        )
      )
  ) THEN
    RAISE EXCEPTION 'El precio nuevo y el costo opcional deben ser números válidos y no negativos.' USING ERRCODE='22023';
  END IF;
  IF (SELECT count(*) FROM jsonb_array_elements(p_cambios))
     <> (SELECT count(DISTINCT (x.value->>'producto_id')::uuid) FROM jsonb_array_elements(p_cambios) x(value)) THEN
    RAISE EXCEPTION 'No repitas productos en el mismo cambio.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_s
  FROM public.turno_sesiones
  WHERE id=p_turno_sesion_id
  FOR UPDATE;

  IF NOT FOUND OR v_s.bloque<>'JORNADA'
     OR NOT EXISTS(SELECT 1 FROM public.almacenes a WHERE a.id=v_s.almacen_id AND a.tipo='minorista') THEN
    RAISE EXCEPTION 'El cambio requiere una Jornada minorista programada o en curso.' USING ERRCODE='23514';
  END IF;

  SELECT * INTO v_program
  FROM public.turno_jornada_programacion
  WHERE id=v_s.jornada_programacion_id
  FOR SHARE;

  IF NOT FOUND OR NOT (
    (
      v_s.estado='PROGRAMADA'
      AND v_program.estado='PROGRAMADA'
      AND v_program.trabaja IS TRUE
      AND v_program.responsable_id IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM public.turno_asignaciones ta
        WHERE ta.turno_sesion_id=v_s.id
          AND ta.usuario_id=v_program.responsable_id
          AND ta.retirado_at IS NULL
      )
    )
    OR
    (
      v_s.estado='EN_CURSO'
      AND EXISTS (
        SELECT 1 FROM public.turno_tramos tr
        WHERE tr.turno_sesion_id=v_s.id AND tr.estado='ACTIVO'
      )
    )
  ) THEN
    RAISE EXCEPTION 'El cambio requiere una Jornada minorista asignada y programada o una jornada abierta con una dependienta trabajando.' USING ERRCODE='23514';
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_cambios)
  LOOP
    v_product_id:=(v_item->>'producto_id')::uuid;
    v_new_price:=(v_item->>'precio_nuevo')::numeric;
    v_new_cost:=nullif(v_item->>'costo_nuevo','')::numeric;

    SELECT precio_normal,costo_unitario_referencia INTO v_old_price,v_old_cost
    FROM public.productos
    WHERE id=v_product_id AND activo=true AND producto_padre_id IS NULL
    FOR UPDATE;

    IF NOT FOUND OR v_old_price IS NULL THEN
      RAISE EXCEPTION 'El producto % no tiene un precio actual de venta confirmado o no es un producto raíz activo.',v_product_id USING ERRCODE='23503';
    END IF;
    IF v_new_cost IS NOT NULL AND v_new_cost IS NOT DISTINCT FROM v_old_cost THEN v_new_cost:=NULL; END IF;
    IF v_new_price=v_old_price AND v_new_cost IS NULL THEN
      RAISE EXCEPTION 'Indica un precio de venta o un costo que sea diferente al valor actual para %.',v_product_id USING ERRCODE='22023';
    END IF;
    IF NOT EXISTS(
      SELECT 1 FROM public.bc7_productos_ajuste_jornada(v_s.id) p
      WHERE p.producto_id=v_product_id AND p.producto_padre_id IS NULL
    ) THEN
      RAISE EXCEPTION 'El producto % no pertenece al inventario activo de esta Jornada.',v_product_id USING ERRCODE='23503';
    END IF;
    IF EXISTS(
      SELECT 1 FROM public.turno_jornada_cambios_precio c
      WHERE c.turno_sesion_id=v_s.id AND c.producto_id=v_product_id
        AND c.estado='PENDIENTE_CONTEO'
    ) THEN
      RAISE EXCEPTION 'Ya existe un cambio pendiente de conteo para %.',v_product_id USING ERRCODE='23505';
    END IF;

    INSERT INTO public.turno_jornada_cambios_precio(
      turno_sesion_id,almacen_id,producto_id,precio_anterior,precio_nuevo,
      costo_anterior,costo_nuevo,comentario,creado_por
    ) VALUES(v_s.id,v_s.almacen_id,v_product_id,v_old_price,v_new_price,
      v_old_cost,v_new_cost,btrim(p_comentario),auth.uid());

    v_before:=v_before||jsonb_build_array(jsonb_build_object(
      'producto_id',v_product_id,'precio_anterior',v_old_price,'costo_anterior',v_old_cost
    ));
    v_after:=v_after||jsonb_build_array(jsonb_build_object(
      'producto_id',v_product_id,'precio_nuevo',v_new_price,'costo_nuevo',v_new_cost
    ));
    v_count:=v_count+1;
  END LOOP;

  INSERT INTO public.turno_jornada_eventos(
    almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues
  ) VALUES(
    v_s.almacen_id,v_program.id,auth.uid(),'CAMBIOS_PRECIO_SOLICITADOS',
    btrim(p_comentario),v_before,
    jsonb_build_object('cambios',v_after,'productos_pendientes_de_conteo',v_count,
      'pendiente_inicio',(v_s.estado='PROGRAMADA'))
  );

  RETURN jsonb_build_object(
    'ok',true,
    'productos_pendientes_de_conteo',v_count,
    'pendiente_inicio',(v_s.estado='PROGRAMADA'),
    'catalogo_modificado',false,
    'requiere_conteo_fisico',true
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.bc7_mis_cambios_precio_pendientes()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'sesion_id',s.id,
    'fecha',s.fecha,
    'almacen_id',s.almacen_id,
    'almacen_nombre',a.nombre,
    'estado_sesion',s.estado,
    'preinicio',(s.estado='PROGRAMADA'),
    'hora_inicio_prevista',jp.hora_inicio_prevista,
    'zona_horaria',jp.zona_horaria,
    'cambios',pending.rows
  ) ORDER BY s.fecha,s.numero_dia),'[]'::jsonb)
  FROM public.turno_sesiones s
  JOIN public.turno_jornada_programacion jp ON jp.id=s.jornada_programacion_id
  JOIN public.almacenes a ON a.id=s.almacen_id
  JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object(
      'id',c.id,
      'producto_id',c.producto_id,
      'nombre',p.nombre,
      'unidad',p.unidad,
      'precio_anterior',c.precio_anterior,
      'precio_nuevo',c.precio_nuevo,
      'costo_anterior',c.costo_anterior,
      'costo_nuevo',c.costo_nuevo,
      'stock_sistema',CASE
        WHEN s.estado='PROGRAMADA' THEN NULL
        WHEN s.inicial_diferido_de IS NOT NULL
          AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_inventario_cortes i WHERE i.turno_sesion_id=s.id AND i.tipo='INICIAL') THEN NULL
        ELSE coalesce((
          SELECT balance.cantidad_actual
          FROM public.bc7_jornada_saldos_operativos(s.id) balance
          WHERE balance.producto_id=c.producto_id
        ),0)
      END,
      'unidades_vendidas_precio_anterior_previas',coalesce((
        SELECT sum(previous_change.unidades_vendidas_precio_anterior)
        FROM public.turno_jornada_cambios_precio previous_change
        WHERE previous_change.turno_sesion_id=s.id
          AND previous_change.producto_id=c.producto_id
          AND previous_change.estado='APLICADO'
      ),0),
      'creado_en',c.creado_en,
      'comentario',c.comentario
    ) ORDER BY p.nombre,c.creado_en) rows
    FROM public.turno_jornada_cambios_precio c
    JOIN public.productos p ON p.id=c.producto_id
    WHERE c.turno_sesion_id=s.id AND c.estado='PENDIENTE_CONTEO'
  ) pending ON pending.rows IS NOT NULL
  WHERE auth.uid() IS NOT NULL
    AND public.tiene_permiso('turnos','ver')
    AND s.bloque='JORNADA'
    AND a.tipo='minorista'
    AND (
      (
        s.estado='PROGRAMADA'
        AND jp.estado='PROGRAMADA'
        AND jp.trabaja IS TRUE
        AND jp.responsable_id=auth.uid()
      )
      OR
      (
        s.estado='EN_CURSO'
        AND EXISTS (
          SELECT 1 FROM public.turno_tramos tr
          WHERE tr.turno_sesion_id=s.id
            AND tr.usuario_id=auth.uid()
            AND tr.estado='ACTIVO'
        )
      )
    );
$function$;
