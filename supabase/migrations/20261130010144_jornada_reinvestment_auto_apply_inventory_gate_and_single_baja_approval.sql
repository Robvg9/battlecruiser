BEGIN;

CREATE OR REPLACE FUNCTION private.bc7_assert_jornada_steps_1_to_4(p_turno_sesion_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public','pg_temp'
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_p public.turno_jornada_programacion;
  v_expected_days integer:=0;
  v_cash_days integer:=0;
  v_gastos boolean:=false;
  v_reinvestments boolean:=false;
  v_bajas boolean:=false;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_s FROM public.turno_sesiones WHERE id=p_turno_sesion_id;
  IF NOT FOUND OR v_s.bloque<>'JORNADA' OR v_s.jornada_programacion_id IS NULL THEN
    RAISE EXCEPTION 'La sesión no corresponde a una Jornada válida.' USING ERRCODE='23503';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.almacenes a WHERE a.id=v_s.almacen_id AND a.tipo='minorista') THEN
    RETURN;
  END IF;
  SELECT * INTO v_p FROM public.turno_jornada_programacion WHERE id=v_s.jornada_programacion_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No se encontró la programación de la Jornada.' USING ERRCODE='23503';
  END IF;
  SELECT coalesce(c.gastos_completado,false),
         coalesce(c.reinversiones_completado,false),
         coalesce(c.bajas_completado,false)
    INTO v_gastos,v_reinvestments,v_bajas
  FROM public.turno_jornada_confirmaciones c
  WHERE c.turno_sesion_id=v_s.id;
  v_gastos:=coalesce(v_gastos,false);
  v_reinvestments:=coalesce(v_reinvestments,false);
  v_bajas:=coalesce(v_bajas,false);
  v_expected_days:=coalesce(v_p.fecha_fin,v_p.fecha)-v_p.fecha+1;
  SELECT count(DISTINCT e.fecha)::integer INTO v_cash_days
  FROM public.turno_jornada_entregas_diarias e
  WHERE e.turno_sesion_id=v_s.id
    AND e.estado<>'RECHAZADA'
    AND e.fecha BETWEEN v_p.fecha AND coalesce(v_p.fecha_fin,v_p.fecha);
  IF v_cash_days<>v_expected_days OR NOT v_gastos OR NOT v_reinvestments OR NOT v_bajas THEN
    RAISE EXCEPTION 'Antes de contar el inventario final, completa los pasos 1–4: una entrega de efectivo por fecha, gastos, reinversiones y bajas; confirma cada bloque.' USING ERRCODE='23514';
  END IF;
  IF EXISTS(
    SELECT 1 FROM public.reinversiones r
    WHERE r.turno_sesion_id=v_s.id AND r.estado='PENDIENTE'
  ) THEN
    RAISE EXCEPTION 'Hay reinversiones sin aplicar. Completa o corrige esas reinversiones antes del inventario final.' USING ERRCODE='23514';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION private.bc7_assert_jornada_steps_1_to_4(uuid) FROM PUBLIC,anon,authenticated;

ALTER TABLE public.reinversiones
  ADD COLUMN IF NOT EXISTS aplicacion_origen text NOT NULL DEFAULT 'APROBACION_ADMIN';
DO $constraint$
BEGIN
  ALTER TABLE public.reinversiones
    ADD CONSTRAINT reinversiones_aplicacion_origen_chk
    CHECK (aplicacion_origen IN ('APROBACION_ADMIN','AUTOMATICA_RESPONSABLE'));
EXCEPTION WHEN duplicate_object THEN NULL;
END
$constraint$;

CREATE OR REPLACE FUNCTION public.bc_require_positive_stock_minimum()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.cantidad > 0
     AND (coalesce(NEW.minimo,0) <= 0 OR NEW.minimo::text IN ('NaN','Infinity','-Infinity')) THEN
    IF coalesce(NEW.minimo,0) = 0
       AND (
         current_setting('app.bc_transfer_destination_write',true) = 'on'
         OR current_setting('app.bc_purchase_stock_write',true) = 'on'
       ) THEN
      RETURN NEW;
    END IF;

    IF TG_OP='INSERT' OR NEW.cantidad > OLD.cantidad OR
       NEW.producto_id IS DISTINCT FROM OLD.producto_id OR
       NEW.almacen_id IS DISTINCT FROM OLD.almacen_id OR
       NEW.minimo IS DISTINCT FROM OLD.minimo THEN
      RAISE EXCEPTION 'Antes de agregar o aumentar existencias, configura un stock mínimo mayor que cero para este producto y almacén.'
        USING ERRCODE='23514',
        DETAIL='BC_STOCK_MINIMUM_REQUIRED;producto_id='||NEW.producto_id::text||';almacen_id='||NEW.almacen_id::text;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;


CREATE OR REPLACE FUNCTION public.bc7_registrar_reinversion_jornada(p_turno_sesion_id uuid, p_lineas jsonb, p_idempotency_key uuid, p_proveedor text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_t public.turno_tramos;
  v_id uuid;
  v_existing_session uuid;
  v_existing_tranche uuid;
  v_existing_warehouse uuid;
  v_existing_provider text;
  v_existing_total numeric;
  v_existing_line_count integer;
  v_existing_lines jsonb;
  v_sorted_incoming_lines jsonb;
  v_product uuid;
  v_presentation uuid;
  v_presentation_qty numeric;
  v_qty numeric;
  v_cost numeric;
  v_stock_minimo numeric;
  v_total numeric:=0;
  v_line jsonb;
  v_normalized_lines jsonb:='[]'::jsonb;
  v_name text;
  v_uid uuid:=auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión.' USING ERRCODE='42501';
  END IF;
  IF NOT public.tiene_permiso('reinversiones','crear') THEN
    RAISE EXCEPTION 'No tienes permiso para registrar reinversiones.' USING ERRCODE='42501';
  END IF;
  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'La reinversión requiere una clave de idempotencia.' USING ERRCODE='22023';
  END IF;
  IF p_lineas IS NULL OR jsonb_typeof(p_lineas) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'La reinversión requiere una lista de productos.' USING ERRCODE='22023';
  END IF;
  IF jsonb_array_length(p_lineas)=0 THEN
    RAISE EXCEPTION 'La reinversión requiere al menos un producto.' USING ERRCODE='22023';
  END IF;
  IF length(coalesce(p_proveedor,''))>180 THEN
    RAISE EXCEPTION 'El proveedor no puede superar 180 caracteres.' USING ERRCODE='22023';
  END IF;

  v_t:=public.bc7_validar_tramo_responsable_jornada(p_turno_sesion_id);
  PERFORM public.bc7_validar_bloque_abierto_jornada(p_turno_sesion_id,'reinversiones',p_idempotency_key);
  SELECT * INTO v_s FROM public.turno_sesiones WHERE id=p_turno_sesion_id;
  IF NOT FOUND OR v_s.bloque<>'JORNADA' THEN
    RAISE EXCEPTION 'La sesión no corresponde a una jornada válida.' USING ERRCODE='23503';
  END IF;

  -- Validate every line first. The stock/FIFO/cash writes below commit atomically with the request.
  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lineas) AS item(value)
  LOOP
    IF jsonb_typeof(v_line) IS DISTINCT FROM 'object' THEN
      RAISE EXCEPTION 'Cada línea de reinversión debe ser un objeto.' USING ERRCODE='22023';
    END IF;
    v_product:=nullif(v_line->>'producto_id','')::uuid;
    v_presentation:=nullif(v_line->>'presentacion_id','')::uuid;
    v_presentation_qty:=nullif(v_line->>'cantidad_presentacion','')::numeric;
    v_cost:=nullif(v_line->>'costo_total','')::numeric;

    IF v_product IS NULL OR v_cost IS NULL OR v_cost<=0 THEN
      RAISE EXCEPTION 'Producto y costo total mayor que cero son obligatorios en cada línea.' USING ERRCODE='22023';
    END IF;
    IF NOT EXISTS(SELECT 1 FROM public.productos p WHERE p.id=v_product AND p.activo=true AND p.archivado_at IS NULL) THEN
      RAISE EXCEPTION 'Producto no encontrado o inactivo: %',v_product USING ERRCODE='23503';
    END IF;
    IF v_presentation IS NOT NULL THEN
      IF v_presentation_qty IS NULL OR v_presentation_qty<=0 THEN
        RAISE EXCEPTION 'La cantidad de presentación debe ser mayor que cero.' USING ERRCODE='22023';
      END IF;
      SELECT conversion.unidades_base INTO v_qty
      FROM public.obtener_conversion_presentacion(v_product,v_presentation,v_presentation_qty) AS conversion;
    ELSE
      v_qty:=nullif(v_line->>'cantidad_base','')::numeric;
    END IF;
    IF v_qty IS NULL OR v_qty<=0 THEN
      RAISE EXCEPTION 'La cantidad base de cada producto debe ser mayor que cero.' USING ERRCODE='22023';
    END IF;

    v_normalized_lines:=v_normalized_lines||jsonb_build_array(jsonb_build_object(
      'producto_id',v_product,
      'presentacion_id',v_presentation,
      'cantidad_presentacion',v_presentation_qty,
      'cantidad_base',v_qty,
      'costo_total',v_cost
    ));
    v_total:=v_total+v_cost;
  END LOOP;
  IF v_total<=0 THEN
    RAISE EXCEPTION 'La reinversión debe tener un total mayor que cero.' USING ERRCODE='22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(v_uid::text||':'||p_idempotency_key::text,0));
  SELECT id,turno_sesion_id,turno_tramo_id,almacen_id,proveedor,total
    INTO v_id,v_existing_session,v_existing_tranche,v_existing_warehouse,v_existing_provider,v_existing_total
  FROM public.reinversiones
  WHERE idempotency_key=p_idempotency_key AND usuario_id=v_uid
  LIMIT 1 FOR UPDATE;
  IF v_id IS NOT NULL THEN
    SELECT count(*) INTO v_existing_line_count
    FROM public.reinversiones_lineas WHERE reinversion_id=v_id;
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'producto_id',rl.producto_id,
      'presentacion_id',rl.presentacion_id,
      'cantidad_presentacion',rl.cantidad_presentacion,
      'cantidad_base',rl.cantidad_base,
      'costo_total',rl.costo_total
    ) ORDER BY rl.producto_id,rl.presentacion_id NULLS FIRST,
      rl.cantidad_presentacion NULLS FIRST,rl.cantidad_base,rl.costo_total),'[]'::jsonb)
      INTO v_existing_lines
    FROM public.reinversiones_lineas rl WHERE rl.reinversion_id=v_id;
    SELECT coalesce(jsonb_agg(item.value ORDER BY
      item.value->>'producto_id',(item.value->>'presentacion_id') NULLS FIRST,
      (item.value->>'cantidad_presentacion')::numeric NULLS FIRST,
      (item.value->>'cantidad_base')::numeric,(item.value->>'costo_total')::numeric),'[]'::jsonb)
      INTO v_sorted_incoming_lines
    FROM jsonb_array_elements(v_normalized_lines) AS item(value);
    IF v_existing_session IS DISTINCT FROM v_s.id
       OR v_existing_tranche IS DISTINCT FROM v_t.id
       OR v_existing_warehouse IS DISTINCT FROM v_s.almacen_id
       OR v_existing_provider IS DISTINCT FROM nullif(btrim(coalesce(p_proveedor,'')),'')
       OR v_existing_total IS DISTINCT FROM v_total
       OR v_existing_line_count IS DISTINCT FROM jsonb_array_length(v_normalized_lines)
       OR v_existing_lines IS DISTINCT FROM v_sorted_incoming_lines THEN
      RAISE EXCEPTION 'La clave de idempotencia ya pertenece a otra reinversión o a un contenido distinto.' USING ERRCODE='23505';
    END IF;
    RETURN v_id;
  END IF;

  -- An exact retry returns the original operation before checking current stock configuration.
  -- This keeps the request idempotent even if minimums are edited after it was applied.
  FOR v_line IN SELECT value FROM jsonb_array_elements(v_normalized_lines) AS item(value)
  LOOP
    SELECT st.minimo INTO v_stock_minimo
    FROM public.stock st
    WHERE st.producto_id=(v_line->>'producto_id')::uuid
      AND st.almacen_id=v_s.almacen_id
    FOR UPDATE;
    IF NOT FOUND OR coalesce(v_stock_minimo,0)<=0 THEN
      RAISE EXCEPTION 'Antes de registrar esta reinversión, configura un stock mínimo mayor que cero para el producto y almacén.'
        USING ERRCODE='23514',
        DETAIL='BC_STOCK_MINIMUM_REQUIRED;producto_id='||(v_line->>'producto_id')||';almacen_id='||v_s.almacen_id::text;
    END IF;
  END LOOP;

  SELECT nombre INTO v_name FROM public.usuarios WHERE id=v_uid;
  INSERT INTO public.reinversiones(
    almacen_id,ciclo_id,sesion_id,turno_id,proveedor,fecha,total,
    usuario_id,usuario_nombre,idempotency_key,turno_sesion_id,turno_tramo_id,estado,
    revisado_por,revisado_nombre,comentario_revision,fecha_revision,aplicacion_origen
  )
  VALUES(
    v_s.almacen_id,NULL,NULL,v_s.turno_id,
    nullif(btrim(coalesce(p_proveedor,'')),''),
    now(),v_total,v_uid,v_name,p_idempotency_key,v_s.id,v_t.id,'APROBADA',
    NULL,NULL,
    'Aplicada automáticamente al registrarse por la responsable de la Jornada; stock, lote FIFO y salida de caja confirmados en la misma transacción.',
    now(),'AUTOMATICA_RESPONSABLE'
  )
  RETURNING id INTO v_id;

  FOR v_line IN SELECT value FROM jsonb_array_elements(v_normalized_lines) AS item(value)
  LOOP
    INSERT INTO public.reinversiones_lineas(
      reinversion_id,producto_id,presentacion_id,cantidad_presentacion,
      cantidad_base,costo_total,costo_unitario
    )
    VALUES(
      v_id,
      (v_line->>'producto_id')::uuid,
      nullif(v_line->>'presentacion_id','')::uuid,
      nullif(v_line->>'cantidad_presentacion','')::numeric,
      (v_line->>'cantidad_base')::numeric,
      (v_line->>'costo_total')::numeric,
      (v_line->>'costo_total')::numeric/(v_line->>'cantidad_base')::numeric
    );

    INSERT INTO public.lotes_compra(
      producto_id,almacen_id,cantidad_inicial,cantidad_restante,costo_unitario,
      fecha_compra,origen,usuario_id,compra_id
    ) VALUES (
      (v_line->>'producto_id')::uuid,v_s.almacen_id,
      (v_line->>'cantidad_base')::numeric,(v_line->>'cantidad_base')::numeric,
      (v_line->>'costo_total')::numeric/(v_line->>'cantidad_base')::numeric,
      now(),'reinversion',v_uid,NULL
    );

    UPDATE public.stock st
    SET cantidad=st.cantidad+(v_line->>'cantidad_base')::numeric,updated_at=now()
    WHERE st.producto_id=(v_line->>'producto_id')::uuid
      AND st.almacen_id=v_s.almacen_id
      AND st.minimo>0;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'No se pudo aplicar el stock de la reinversión: configura el mínimo de este producto y almacén.'
        USING ERRCODE='23514',
        DETAIL='BC_STOCK_MINIMUM_REQUIRED;producto_id='||(v_line->>'producto_id')||';almacen_id='||v_s.almacen_id::text;
    END IF;
  END LOOP;

  PERFORM private.registrar_movimiento_caja(
    v_s.almacen_id,NULL,NULL,v_s.turno_id,'REINVERSION','SALIDA',v_total,
    'reinversion',v_id,coalesce(nullif(btrim(p_proveedor),''),'Reinversión de inventario')
  );

  INSERT INTO public.turno_jornada_eventos
    (almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues)
  VALUES(
    v_s.almacen_id,v_s.jornada_programacion_id,v_uid,'REINVERSION_APLICADA_AUTOMATICA',
    nullif(btrim(coalesce(p_proveedor,'')),''),
    jsonb_build_object('sesion_id',v_s.id,'tramo_id',v_t.id),
    jsonb_build_object('reinversion_id',v_id,'total',v_total,'estado','APROBADA',
      'aplicacion_origen','AUTOMATICA_RESPONSABLE','lineas',v_normalized_lines,
      'stock_global_actualizado',true,'lotes_fifo_creados',true,'salida_caja_registrada',true,
      'aprobacion_administrativa_requerida',false)
  );
  RETURN v_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.bc7_registrar_reinversion_jornada(uuid,jsonb,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_registrar_reinversion_jornada(uuid,jsonb,uuid,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.resolver_aprobacion_operativa(p_tipo text, p_id uuid, p_decision text, p_comentario text DEFAULT NULL::text, p_cantidad_real numeric DEFAULT NULL::numeric, p_monto_real numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_nombre text;
  v_alm uuid;
  v_prod uuid;
  v_cant numeric;
  v_cant_real numeric;
  v_monto numeric;
  v_estado text;
  v_turno_sesion_id uuid;
  v_turno_tramo_id uuid;
  v_baja_creado_por uuid;
  v_reinversion public.reinversiones;
  v_entrega record;
  v_line record;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'No hay sesión activa.' USING ERRCODE='42501';
  END IF;

  -- Authorization is per operation type; permission to approve expenses must
  -- not implicitly grant authority over inventory waste or write-offs.
  IF p_tipo='gasto' THEN
    IF NOT (public.tiene_permiso('auditoria','editar_any') OR public.tiene_permiso('gastos','editar_any')) THEN
      RAISE EXCEPTION 'Sin permiso para revisar gastos.' USING ERRCODE='42501';
    END IF;
  ELSIF p_tipo='merma' THEN
    IF NOT (public.tiene_permiso('auditoria','editar_any') OR public.tiene_permiso('mermas','editar_any')) THEN
      RAISE EXCEPTION 'Sin permiso para revisar mermas.' USING ERRCODE='42501';
    END IF;
  ELSIF p_tipo='baja' THEN
    IF NOT (public.tiene_permiso('auditoria','editar_any') OR public.tiene_permiso('bajas','editar_any')) THEN
      RAISE EXCEPTION 'Sin permiso para revisar bajas.' USING ERRCODE='42501';
    END IF;
  ELSIF p_tipo='reinversion' THEN
    IF NOT public.tiene_permiso('reinversiones','editar_any') THEN
      RAISE EXCEPTION 'Sin permiso para revisar reinversiones.' USING ERRCODE='42501';
    END IF;
  ELSIF p_tipo='entrega_diaria' THEN
    IF NOT public.tiene_permiso('entregas_caja','editar_any') THEN
      RAISE EXCEPTION 'Solo Dueño puede revisar entregas diarias de efectivo.' USING ERRCODE='42501';
    END IF;
  ELSE
    RAISE EXCEPTION 'Tipo de aprobación desconocido.';
  END IF;

  IF p_decision IS NULL OR p_decision NOT IN ('APROBAR','RECHAZAR') THEN
    RAISE EXCEPTION 'Decisión inválida.';
  END IF;
  IF p_decision='RECHAZAR' AND NULLIF(btrim(p_comentario),'') IS NULL THEN
    RAISE EXCEPTION 'El rechazo requiere un motivo.';
  END IF;

  SELECT nombre INTO v_nombre FROM public.usuarios WHERE id=auth.uid();

  IF p_tipo='gasto' THEN
    SELECT estado,monto INTO v_estado,v_monto
    FROM public.gastos WHERE id=p_id FOR UPDATE;
    IF v_estado IS NULL OR v_estado<>'PENDIENTE' THEN
      RAISE EXCEPTION 'Gasto no pendiente o inexistente.';
    END IF;
    IF p_decision='APROBAR' AND p_monto_real IS NOT NULL AND p_monto_real<=0 THEN
      RAISE EXCEPTION 'Monto real inválido.';
    END IF;
    UPDATE public.gastos
    SET monto=CASE WHEN p_decision='APROBAR' AND p_monto_real IS NOT NULL THEN p_monto_real ELSE monto END,
        estado=CASE WHEN p_decision='APROBAR' THEN 'APROBADO' ELSE 'RECHAZADO' END,
        revisado_por=auth.uid(),
        revisado_nombre=v_nombre,
        comentario_revision=NULLIF(btrim(p_comentario),'') ||
          CASE WHEN p_decision='APROBAR' AND p_monto_real IS NOT NULL AND p_monto_real<>v_monto
            THEN ' | Monto declarado: '||v_monto::text||' | Monto aprobado: '||p_monto_real::text ELSE '' END,
        fecha_revision=now(), actualizado_en=now()
    WHERE id=p_id;

  ELSIF p_tipo IN ('merma','baja') THEN
    IF p_tipo='merma' THEN
      SELECT estado,almacen_id,producto_id,cantidad,turno_sesion_id,turno_tramo_id,creado_por
      INTO v_estado,v_alm,v_prod,v_cant,v_turno_sesion_id,v_turno_tramo_id,v_baja_creado_por
      FROM public.mermas WHERE id=p_id FOR UPDATE;
    ELSE
      SELECT estado,almacen_id,producto_id,cantidad,turno_sesion_id,turno_tramo_id,creado_por
      INTO v_estado,v_alm,v_prod,v_cant,v_turno_sesion_id,v_turno_tramo_id,v_baja_creado_por
      FROM public.bajas WHERE id=p_id FOR UPDATE;
    END IF;

    IF v_estado IS NULL OR v_estado<>'PENDIENTE' THEN
      RAISE EXCEPTION 'La solicitud de ajuste no está pendiente o no existe.';
    END IF;

    IF p_decision='APROBAR' THEN
      v_cant_real:=COALESCE(p_cantidad_real,v_cant);
      IF v_cant_real IS NULL OR v_cant_real<=0 OR v_cant_real>v_cant THEN
        RAISE EXCEPTION 'Cantidad real inválida; debe ser mayor que cero y no superar la cantidad solicitada.';
      END IF;
      -- Legacy adjustments are applied to public.stock/FIFO. Jornada-linked
      -- Bajas are already represented by the Jornada ledger and physical final
      -- count, so applying them globally would double-decrement inventory.
      IF p_tipo='merma' OR v_turno_sesion_id IS NULL THEN
        PERFORM public._aplicar_salida_aprobada(v_alm,v_prod,v_cant_real);
      END IF;
    END IF;

    IF p_tipo='merma' THEN
      UPDATE public.mermas
      SET cantidad=CASE WHEN p_decision='APROBAR' THEN v_cant_real ELSE cantidad END,
          estado=CASE WHEN p_decision='APROBAR' THEN 'APROBADA' ELSE 'RECHAZADA' END,
          revisado_por=auth.uid(), revisado_nombre=v_nombre,
          comentario_revision=NULLIF(btrim(p_comentario),'') ||
            CASE WHEN p_decision='APROBAR' AND v_cant_real<>v_cant
              THEN ' | Cantidad declarada: '||v_cant::text||' | Cantidad aprobada: '||v_cant_real::text ELSE '' END,
          fecha_revision=now(), actualizado_en=now()
      WHERE id=p_id;
      IF p_decision='APROBAR'
         AND v_turno_sesion_id IS NOT NULL
         AND v_turno_tramo_id IS NOT NULL
         AND v_baja_creado_por IS NOT NULL THEN
        INSERT INTO public.turno_jornada_movimiento_revision(
          turno_sesion_id,tipo_movimiento,movimiento_id,clasificacion,comentario,revisado_por,revisado_at
        )
        SELECT m.turno_sesion_id,'MERMA',m.id,'ANTES_CORTE',
          'Atribución incorporada en la aprobación administrativa única: la merma fue registrada por la responsable y vinculada al tramo completado que termina exactamente en el corte operativo de esta Jornada.',
          auth.uid(),now()
        FROM public.mermas m
        JOIN public.turno_sesiones s ON s.id=m.turno_sesion_id
        JOIN public.turno_tramos tr ON tr.id=m.turno_tramo_id
        WHERE m.id=p_id
          AND m.estado='APROBADA'
          AND s.estado='CERRADA_OPERATIVAMENTE'
          AND s.corte_operativo_at IS NOT NULL
          AND tr.turno_sesion_id=s.id
          AND tr.estado='COMPLETADO'
          AND tr.fin_at=s.corte_operativo_at
          AND tr.usuario_id=m.creado_por
          AND m.creado_por=v_baja_creado_por
          AND m.turno_tramo_id=v_turno_tramo_id
        ON CONFLICT(turno_sesion_id,tipo_movimiento,movimiento_id) DO NOTHING;
      END IF;
    ELSE
      UPDATE public.bajas
      SET cantidad=CASE WHEN p_decision='APROBAR' THEN v_cant_real ELSE cantidad END,
          estado=CASE WHEN p_decision='APROBAR' THEN 'APROBADA' ELSE 'RECHAZADA' END,
          revisado_por=auth.uid(), revisado_nombre=v_nombre,
          comentario_revision=NULLIF(btrim(p_comentario),'') ||
            CASE WHEN p_decision='APROBAR' AND v_cant_real<>v_cant
              THEN ' | Cantidad declarada: '||v_cant::text||' | Cantidad aprobada: '||v_cant_real::text ELSE '' END,
          fecha_revision=now(), actualizado_en=now()
      WHERE id=p_id;
      IF p_decision='APROBAR'
         AND v_turno_sesion_id IS NOT NULL
         AND v_turno_tramo_id IS NOT NULL
         AND v_baja_creado_por IS NOT NULL THEN
        INSERT INTO public.turno_jornada_movimiento_revision(
          turno_sesion_id,tipo_movimiento,movimiento_id,clasificacion,comentario,revisado_por,revisado_at
        )
        SELECT b.turno_sesion_id,'BAJA',b.id,'ANTES_CORTE',
          'Atribución incorporada en la aprobación administrativa única: la Baja fue registrada por la responsable y vinculada al tramo completado que termina exactamente en el corte operativo de esta Jornada.',
          auth.uid(),now()
        FROM public.bajas b
        JOIN public.turno_sesiones s ON s.id=b.turno_sesion_id
        JOIN public.turno_tramos tr ON tr.id=b.turno_tramo_id
        WHERE b.id=p_id
          AND b.estado='APROBADA'
          AND s.estado='CERRADA_OPERATIVAMENTE'
          AND s.corte_operativo_at IS NOT NULL
          AND tr.turno_sesion_id=s.id
          AND tr.estado='COMPLETADO'
          AND tr.fin_at=s.corte_operativo_at
          AND tr.usuario_id=b.creado_por
          AND b.creado_por=v_baja_creado_por
          AND b.turno_tramo_id=v_turno_tramo_id
        ON CONFLICT(turno_sesion_id,tipo_movimiento,movimiento_id) DO NOTHING;
      END IF;
    END IF;
  ELSIF p_tipo='reinversion' THEN
    SELECT * INTO v_reinversion FROM public.reinversiones WHERE id=p_id FOR UPDATE;
    IF NOT FOUND OR v_reinversion.estado<>'PENDIENTE' THEN
      RAISE EXCEPTION 'La reinversión no está pendiente o no existe.' USING ERRCODE='23514';
    END IF;
    IF p_decision='APROBAR' THEN
      IF p_monto_real IS NOT NULL AND p_monto_real<>v_reinversion.total THEN
        RAISE EXCEPTION 'El importe debe aprobarse por el total informado; corrige la solicitud antes de aprobar.'
          USING ERRCODE='23514';
      END IF;
      FOR v_line IN
        SELECT rl.producto_id,rl.cantidad_base,rl.costo_unitario
        FROM public.reinversiones_lineas rl
        WHERE rl.reinversion_id=v_reinversion.id
        ORDER BY rl.id
      LOOP
        INSERT INTO public.lotes_compra
          (producto_id,almacen_id,cantidad_inicial,cantidad_restante,costo_unitario,
           fecha_compra,origen,usuario_id,compra_id)
        VALUES
          (v_line.producto_id,v_reinversion.almacen_id,v_line.cantidad_base,
           v_line.cantidad_base,v_line.costo_unitario,v_reinversion.fecha,
           'reinversion',coalesce(v_reinversion.usuario_id,auth.uid()),NULL);
        -- Update an existing warehouse stock row directly. INSERT ... ON CONFLICT
        -- evaluates the BEFORE INSERT minimum guard with minimo=0 before it can
        -- reach the conflict handler, even when the persisted row already has minimo>0.
        UPDATE public.stock st
        SET cantidad=st.cantidad+v_line.cantidad_base,updated_at=now()
        WHERE st.producto_id=v_line.producto_id
          AND st.almacen_id=v_reinversion.almacen_id;
        IF NOT FOUND THEN
          -- A genuinely new stock row still needs an explicit positive minimum.
          INSERT INTO public.stock(producto_id,almacen_id,cantidad,minimo)
          VALUES(v_line.producto_id,v_reinversion.almacen_id,v_line.cantidad_base,0);
        END IF;
      END LOOP;
      PERFORM private.registrar_movimiento_caja(
        v_reinversion.almacen_id,v_reinversion.ciclo_id,v_reinversion.sesion_id,
        v_reinversion.turno_id,'REINVERSION','SALIDA',v_reinversion.total,
        'reinversion',v_reinversion.id,
        coalesce(nullif(trim(v_reinversion.proveedor),''),'Reinversión de inventario')
      );
    END IF;
    UPDATE public.reinversiones
    SET estado=CASE WHEN p_decision='APROBAR' THEN 'APROBADA' ELSE 'RECHAZADA' END,
        revisado_por=auth.uid(),revisado_nombre=v_nombre,
        comentario_revision=NULLIF(btrim(p_comentario),''),
        fecha_revision=now()
    WHERE id=p_id;
    IF v_reinversion.turno_sesion_id IS NOT NULL THEN
      INSERT INTO public.turno_jornada_eventos
        (almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues)
      SELECT v_reinversion.almacen_id,s.jornada_programacion_id,auth.uid(),
        CASE WHEN p_decision='APROBAR' THEN 'REINVERSION_APROBADA' ELSE 'REINVERSION_RECHAZADA' END,
        NULLIF(btrim(p_comentario),''),
        jsonb_build_object('reinversion_id',p_id,'estado','PENDIENTE'),
        jsonb_build_object('reinversion_id',p_id,'estado',CASE WHEN p_decision='APROBAR' THEN 'APROBADA' ELSE 'RECHAZADA' END,
          'stock_y_caja_aplicados',p_decision='APROBAR')
      FROM public.turno_sesiones s WHERE s.id=v_reinversion.turno_sesion_id;
    END IF;
  ELSIF p_tipo='entrega_diaria' THEN
    SELECT * INTO v_entrega
    FROM public.turno_jornada_entregas_diarias
    WHERE id=p_id FOR UPDATE;
    IF NOT FOUND OR v_entrega.estado<>'PENDIENTE' THEN
      RAISE EXCEPTION 'La entrega diaria no está pendiente o no existe.' USING ERRCODE='23514';
    END IF;
    IF p_decision='APROBAR' AND p_monto_real IS NOT NULL AND p_monto_real<0 THEN
      RAISE EXCEPTION 'El importe contado no puede ser negativo.' USING ERRCODE='22023';
    END IF;
    UPDATE public.turno_jornada_entregas_diarias
    SET estado=CASE WHEN p_decision='APROBAR' THEN 'APROBADA' ELSE 'RECHAZADA' END,
        monto_aprobado=CASE WHEN p_decision='APROBAR' THEN coalesce(p_monto_real,monto_declarado) ELSE NULL END,
        revisado_por=auth.uid(),revisado_nombre=v_nombre,
        comentario_revision=NULLIF(btrim(p_comentario),''),
        fecha_revision=now()
    WHERE id=p_id;
    INSERT INTO public.turno_jornada_eventos
      (almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues)
    SELECT e.almacen_id,s.jornada_programacion_id,auth.uid(),
      CASE WHEN p_decision='APROBAR' THEN 'ENTREGA_DIARIA_APROBADA' ELSE 'ENTREGA_DIARIA_RECHAZADA' END,
      NULLIF(btrim(p_comentario),''),
      jsonb_build_object('entrega_id',p_id,'fecha',e.fecha,'monto_declarado',e.monto_declarado,'estado','PENDIENTE'),
      jsonb_build_object('entrega_id',p_id,'monto_aprobado',CASE WHEN p_decision='APROBAR' THEN coalesce(p_monto_real,e.monto_declarado) ELSE NULL END,
        'estado',CASE WHEN p_decision='APROBAR' THEN 'APROBADA' ELSE 'RECHAZADA' END)
    FROM public.turno_jornada_entregas_diarias e
    JOIN public.turno_sesiones s ON s.id=e.turno_sesion_id
    WHERE e.id=p_id;
  END IF;

  RETURN jsonb_build_object('ok',true,'tipo',p_tipo,'id',p_id,'decision',p_decision,'revisado_por',v_nombre);
END;
$function$;

REVOKE ALL ON FUNCTION public.resolver_aprobacion_operativa(text,uuid,text,text,numeric,numeric) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.resolver_aprobacion_operativa(text,uuid,text,text,numeric,numeric) TO authenticated;

CREATE OR REPLACE FUNCTION public.bc7_estado_confirmaciones_jornada(p_turno_sesion_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_p public.turno_jornada_programacion;
  v_gastos boolean:=false;
  v_reinversiones boolean:=false;
  v_bajas boolean:=false;
  v_final boolean:=false;
  v_lista_conteo boolean:=false;
  v_lista_calculo boolean:=false;
  v_cash_state text;
  v_cash_declared boolean:=false;
  v_cash_registered boolean:=false;
  v_cash_tranche_id uuid;
  v_cash_actor_id uuid;
  v_daily_expected integer:=0;
  v_daily_registered integer:=0;
  v_daily_approved integer:=0;
  v_daily_pending integer:=0;
  v_liquidacion jsonb;
  v_phase text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión.' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_s FROM public.turno_sesiones WHERE id=p_turno_sesion_id;
  IF NOT FOUND OR v_s.bloque<>'JORNADA' THEN
    RAISE EXCEPTION 'La sesión no corresponde a una Jornada.' USING ERRCODE='23503';
  END IF;
  IF NOT public.bc_actor_is_admin() AND (
    NOT public.tiene_permiso('turnos','ver')
    OR NOT EXISTS(
      SELECT 1 FROM public.turno_asignaciones a
      WHERE a.turno_sesion_id=v_s.id AND a.usuario_id=auth.uid() AND a.retirado_at IS NULL
    )
  ) THEN
    RAISE EXCEPTION 'Solo la responsable asignada o ADMIN puede consultar el checklist.' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_p
  FROM public.turno_jornada_programacion
  WHERE id=v_s.jornada_programacion_id;

  SELECT coalesce(c.gastos_completado,false),
         coalesce(c.reinversiones_completado,false),
         coalesce(c.bajas_completado,false)
    INTO v_gastos,v_reinversiones,v_bajas
  FROM public.turno_jornada_confirmaciones c
  WHERE c.turno_sesion_id=p_turno_sesion_id;
  v_gastos:=coalesce(v_gastos,false);
  v_reinversiones:=coalesce(v_reinversiones,false);
  v_bajas:=coalesce(v_bajas,false);

  SELECT EXISTS(
    SELECT 1 FROM public.turno_jornada_inventario_cortes c
    WHERE c.turno_sesion_id=p_turno_sesion_id
      AND c.tipo='FINAL' AND c.estado='CONFIRMADO'
  ) INTO v_final;

  v_daily_expected:=greatest(0,coalesce(v_p.fecha_fin,v_p.fecha)-v_p.fecha+1);
  SELECT count(DISTINCT e.fecha) FILTER(WHERE e.estado<>'RECHAZADA')::integer,
         count(DISTINCT e.fecha) FILTER(WHERE e.estado='APROBADA')::integer,
         count(*) FILTER(WHERE e.estado<>'APROBADA')::integer
    INTO v_daily_registered,v_daily_approved,v_daily_pending
  FROM public.turno_jornada_entregas_diarias e
  WHERE e.turno_sesion_id=p_turno_sesion_id
    AND e.fecha BETWEEN v_p.fecha AND coalesce(v_p.fecha_fin,v_p.fecha);

  v_cash_registered:=v_daily_expected>0
    AND v_daily_registered=v_daily_expected;
  v_cash_declared:=v_cash_registered;
  -- Owner approval of every date is the cash verification.
  v_cash_state:=CASE
    WHEN v_daily_expected>0
      AND v_daily_approved=v_daily_expected
      AND v_daily_pending=0
    THEN 'APROBADA'
    ELSE 'PENDIENTE'
  END;

    v_lista_conteo:=v_gastos AND v_reinversiones AND v_bajas AND v_cash_declared;
  v_liquidacion:=public.bc7_liquidacion_inventario_jornada(p_turno_sesion_id);
  v_lista_calculo:=v_lista_conteo
    AND v_final
    AND v_cash_state='APROBADA'
    AND coalesce((v_liquidacion->>'calculable')::boolean,false);

  v_phase:=CASE
    WHEN NOT v_lista_conteo THEN 'OPERACION'
    WHEN v_s.estado NOT IN ('COMPLETADA','CERRADA_OPERATIVAMENTE') THEN 'LISTA_PARA_ENTREGA'
    WHEN v_cash_state IS DISTINCT FROM 'APROBADA' THEN 'PENDIENTE_APROBACION_DIARIA'
    WHEN v_lista_calculo THEN 'CALCULAR'
    ELSE 'REVISION_APROBACIONES'
  END;

  RETURN jsonb_build_object(
    'gastos',jsonb_build_object('completado',v_gastos),
    'reinversiones',jsonb_build_object('completado',v_reinversiones),
    'bajas',jsonb_build_object('completado',v_bajas),
    'inventario_final',jsonb_build_object('completado',v_final),
    'declaracion_dinero',jsonb_build_object(
      'completado',v_cash_declared,
      'declaracion_registrada',v_cash_registered,
      'entregas_diarias_registradas',v_daily_registered,
      'entregas_diarias_esperadas',v_daily_expected,
      'entregas_diarias_aprobadas',v_daily_approved,
      'entregas_diarias_pendientes_aprobacion',v_daily_pending,
      'estado',v_cash_state
    ),
    'lista_para_conteo',v_lista_conteo,
    'lista_para_calcular',v_lista_calculo,
    'estado_efectivo_final',v_cash_state,
    'fase',v_phase
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.bc7_estado_confirmaciones_jornada(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_estado_confirmaciones_jornada(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.bc7_guardar_inventario_jornada(p_turno_sesion_id uuid, p_tipo text, p_lineas jsonb, p_observacion text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_p public.turno_jornada_programacion;
  v_tramo public.turno_tramos;
  v_period_end date;
  v_timezone text := 'America/Havana';
  v_uid uuid:=auth.uid();
  v_existing public.turno_jornada_inventario_cortes;
  v_corte_id uuid; v_origen_corte_id uuid; v_grouped boolean:=false;
  v_expected integer; v_count integer; v_distinct integer;
  v_gastos_done boolean:=false; v_reinvestments_done boolean:=false; v_bajas_done boolean:=false;
  v_cash_days integer:=0; v_expected_days integer:=0;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Debes iniciar sesión.' USING ERRCODE='42501'; END IF;
  IF upper(coalesce(p_tipo,'')) NOT IN ('INICIAL','FINAL') THEN RAISE EXCEPTION 'Tipo de inventario inválido.' USING ERRCODE='22023'; END IF;
  IF p_lineas IS NULL OR jsonb_typeof(p_lineas)<>'array' THEN RAISE EXCEPTION 'El conteo debe ser una lista de productos y cantidades.' USING ERRCODE='22023'; END IF;
  SELECT * INTO v_s FROM public.turno_sesiones WHERE id=p_turno_sesion_id FOR UPDATE;
  IF NOT FOUND OR v_s.bloque<>'JORNADA' OR v_s.jornada_programacion_id IS NULL THEN
    RAISE EXCEPTION 'La sesión no corresponde al modelo de jornada única.' USING ERRCODE='23503';
  END IF;
  SELECT * INTO v_p
  FROM public.turno_jornada_programacion p
  WHERE p.id=v_s.jornada_programacion_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No se encontró la programación de la Jornada.' USING ERRCODE='23503';
  END IF;
  v_period_end:=coalesce(v_p.fecha_fin,v_p.fecha);
  v_timezone:=coalesce(nullif(v_p.zona_horaria,''),'America/Havana');
  IF NOT public.bc_actor_is_admin() AND (
    NOT public.tiene_permiso('turnos','ver')
    OR v_p.responsable_id IS DISTINCT FROM v_uid
    OR NOT EXISTS (SELECT 1 FROM public.turno_asignaciones a
      WHERE a.turno_sesion_id=v_s.id AND a.usuario_id=v_uid AND a.retirado_at IS NULL)
  ) THEN RAISE EXCEPTION 'Solo la responsable actualmente asignada con turnos.ver puede registrar este inventario.' USING ERRCODE='42501'; END IF;
  IF upper(p_tipo)='FINAL' AND NOT public.bc_actor_is_admin() THEN
    v_tramo:=public.bc7_validar_tramo_responsable_jornada(v_s.id);
    IF v_tramo.usuario_id IS DISTINCT FROM v_uid THEN
      RAISE EXCEPTION 'El inventario final solo puede enviarlo la responsable del tramo activo de esta Jornada.' USING ERRCODE='42501';
    END IF;
  END IF;
  SELECT * INTO v_existing FROM public.turno_jornada_inventario_cortes
  WHERE turno_sesion_id=v_s.id AND tipo=upper(p_tipo) FOR UPDATE;
  IF FOUND THEN
    RETURN jsonb_build_object('id',v_existing.id,'tipo',v_existing.tipo,'estado',v_existing.estado,
      'origen_corte_id',v_existing.origen_corte_id,'idempotente',true,
      'mensaje','El conteo ya estaba confirmado; no se sobrescribió.');
  END IF;
  IF upper(p_tipo)='INICIAL' AND v_s.estado NOT IN ('PENDIENTE','PROGRAMADA') THEN
    RAISE EXCEPTION 'El inventario inicial debe confirmarse antes de abrir la jornada.' USING ERRCODE='23514';
  END IF;
  IF upper(p_tipo)='FINAL' AND v_s.estado<>'EN_CURSO' THEN
    RAISE EXCEPTION 'El inventario final solo puede confirmarse durante la jornada.' USING ERRCODE='23514';
  END IF;
  SELECT EXISTS(SELECT 1 FROM public.almacenes a WHERE a.id=v_s.almacen_id AND a.tipo='minorista') INTO v_grouped;
  IF upper(p_tipo)='FINAL' AND v_grouped THEN
    SELECT coalesce(c.gastos_completado,false),
           coalesce(c.reinversiones_completado,false),
           coalesce(c.bajas_completado,false)
      INTO v_gastos_done,v_reinvestments_done,v_bajas_done
    FROM public.turno_jornada_confirmaciones c
    WHERE c.turno_sesion_id=v_s.id;
    v_gastos_done:=coalesce(v_gastos_done,false);
    v_reinvestments_done:=coalesce(v_reinvestments_done,false);
    v_bajas_done:=coalesce(v_bajas_done,false);

    SELECT coalesce(p.fecha_fin,p.fecha)-p.fecha+1
      INTO v_expected_days
    FROM public.turno_jornada_programacion p
    WHERE p.id=v_s.jornada_programacion_id;
    SELECT count(DISTINCT e.fecha)::integer
      INTO v_cash_days
    FROM public.turno_jornada_entregas_diarias e
    WHERE e.turno_sesion_id=v_s.id
      AND e.estado<>'RECHAZADA'
      AND e.fecha BETWEEN v_s.fecha AND coalesce(v_period_end,v_s.fecha);

    IF v_cash_days<>coalesce(v_expected_days,0)
       OR NOT v_gastos_done OR NOT v_reinvestments_done OR NOT v_bajas_done THEN
      RAISE EXCEPTION 'Antes de contar el inventario final, completa los pasos 1–4: una entrega de efectivo por fecha, gastos, reinversiones y bajas; confirma cada bloque para cerrar el registro.' USING ERRCODE='23514';
    END IF;
    IF EXISTS(
      SELECT 1 FROM public.reinversiones r
      WHERE r.turno_sesion_id=v_s.id AND r.estado='PENDIENTE'
    ) THEN
      RAISE EXCEPTION 'Hay reinversiones sin aplicar. Completa o corrige esas reinversiones antes del inventario final.' USING ERRCODE='23514';
    END IF;
  END IF;
  IF NULLIF(btrim(coalesce(p_observacion,'')),'') IS NOT NULL AND length(p_observacion)>1000 THEN
    RAISE EXCEPTION 'La observación no puede superar 1000 caracteres.' USING ERRCODE='22023';
  END IF;
  IF upper(p_tipo)='INICIAL' THEN
    SELECT c.id INTO v_origen_corte_id FROM public.turno_sesiones ps
    JOIN public.turno_jornada_inventario_cortes c ON c.turno_sesion_id=ps.id
    WHERE ps.turno_id=v_s.turno_id AND ps.numero_dia=v_s.numero_dia-1
      AND ps.fecha<v_s.fecha AND ps.bloque='JORNADA' AND ps.estado='COMPLETADA'
      AND c.tipo='FINAL' AND c.estado='CONFIRMADO' LIMIT 1;
  END IF;
  IF v_grouped THEN
    SELECT count(*) INTO v_expected
    FROM public.bc7_jornada_productos_corte(v_s.id,upper(p_tipo));
  ELSE
    SELECT count(*) INTO v_expected
    FROM public.stock s JOIN public.productos p ON p.id=s.producto_id
    WHERE s.almacen_id=v_s.almacen_id AND p.activo=true;
  END IF;
  SELECT count(*),count(DISTINCT (x.value->>'producto_id')::uuid)
    INTO v_count,v_distinct FROM jsonb_array_elements(p_lineas) x(value);
  IF v_count=0 OR v_count<>v_expected OR v_distinct<>v_count THEN
    RAISE EXCEPTION 'El conteo debe incluir una sola línea por producto/familia activa (% esperadas; % recibidas).',v_expected,v_count
      USING ERRCODE='22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_lineas) x(value)
    LEFT JOIN public.productos p ON p.id=(x.value->>'producto_id')::uuid AND p.activo=true
    WHERE jsonb_typeof(x.value)<>'object' OR p.id IS NULL
      OR coalesce(x.value->>'cantidad','') !~ '^([0-9]+([.][0-9]{1,3})?|[.][0-9]{1,3})$'
      OR (v_grouped AND (
        p.producto_padre_id IS NOT NULL
        OR NOT EXISTS (
          SELECT 1 FROM public.bc7_jornada_productos_corte(v_s.id,upper(p_tipo)) expected
          WHERE expected.producto_id=p.id
        )
      ))
      OR (NOT v_grouped AND NOT EXISTS(SELECT 1 FROM public.stock s WHERE s.almacen_id=v_s.almacen_id AND s.producto_id=p.id))
  ) THEN RAISE EXCEPTION 'Producto/familia o cantidad inválida en el conteo.' USING ERRCODE='22023'; END IF;
  IF v_grouped AND EXISTS (
    SELECT expected.producto_id
    FROM public.bc7_jornada_productos_corte(v_s.id,upper(p_tipo)) expected
    WHERE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_lineas) x(value)
      WHERE (x.value->>'producto_id')::uuid=expected.producto_id
    )
  ) THEN
    RAISE EXCEPTION 'El inventario debe incluir exactamente los productos/familias válidos para este corte.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.turno_jornada_inventario_cortes
    (turno_sesion_id,tipo,estado,creado_por,confirmado_por,observacion,origen_corte_id)
  VALUES(v_s.id,upper(p_tipo),'CONFIRMADO',v_uid,v_uid,NULLIF(btrim(p_observacion),''),v_origen_corte_id)
  RETURNING id INTO v_corte_id;
  INSERT INTO public.turno_jornada_inventario_lineas(corte_id,producto_id,cantidad_contada,stock_sistema)
  SELECT v_corte_id,p.id,(x.value->>'cantidad')::numeric,
    CASE WHEN v_grouped THEN coalesce((
      SELECT sum(s.cantidad) FROM public.stock s JOIN public.productos sp ON sp.id=s.producto_id
      WHERE s.almacen_id=v_s.almacen_id AND (sp.id=p.id OR sp.producto_padre_id=p.id)
    ),0) ELSE s.cantidad END
  FROM jsonb_array_elements(p_lineas) x(value)
  JOIN public.productos p ON p.id=(x.value->>'producto_id')::uuid
  LEFT JOIN public.stock s ON s.almacen_id=v_s.almacen_id AND s.producto_id=p.id;
  INSERT INTO public.turno_jornada_eventos
    (almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues)
  VALUES(v_s.almacen_id,v_s.jornada_programacion_id,v_uid,
    CASE WHEN upper(p_tipo)='INICIAL' THEN 'INVENTARIO_INICIAL_CONFIRMADO' ELSE 'INVENTARIO_FINAL_CONFIRMADO' END,
    NULLIF(btrim(p_observacion),''),jsonb_build_object('sesion_id',v_s.id,'estado',v_s.estado),
    jsonb_build_object('corte_id',v_corte_id,'tipo',upper(p_tipo),'cantidad_lineas',v_count,
      'origen_corte_id',v_origen_corte_id,'inventario_agrupado_por_familia',v_grouped));
  RETURN jsonb_build_object('id',v_corte_id,'tipo',upper(p_tipo),'estado','CONFIRMADO',
    'cantidad_lineas',v_count,'origen_corte_id',v_origen_corte_id,'inventario_agrupado_por_familia',v_grouped);
END;
$function$;

REVOKE ALL ON FUNCTION public.bc7_guardar_inventario_jornada(uuid,text,jsonb,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_guardar_inventario_jornada(uuid,text,jsonb,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.bc5_mis_jornadas(p_fecha_inicio date, p_fecha_fin date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_result jsonb;
  v_is_admin boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Usuario no autenticado.' USING ERRCODE = '42501';
  END IF;
  IF p_fecha_inicio IS NULL OR p_fecha_fin IS NULL
     OR p_fecha_fin < p_fecha_inicio OR p_fecha_fin - p_fecha_inicio > 30 THEN
    RAISE EXCEPTION 'El rango de consulta debe contener entre 1 y 31 días.'
      USING ERRCODE = '22023';
  END IF;
  v_is_admin := public.bc_actor_is_admin();
  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'id',p.id,'turno_id',p.turno_id,'almacen_id',p.almacen_id,
      'numero_dia',p.numero_dia,'fecha',p.fecha,'fecha_fin',coalesce(p.fecha_fin,p.fecha),'trabaja',p.trabaja,
      -- Workers never receive another person's user ID through this read RPC.
      'responsable_id',CASE WHEN v_is_admin OR p.responsable_id=auth.uid()
                            THEN p.responsable_id ELSE NULL END,
      'hora_inicio_prevista',p.hora_inicio_prevista,
      'hora_fin_prevista',p.hora_fin_prevista,'zona_horaria',p.zona_horaria,
      'patron_id',p.patron_id,'estado',p.estado,'motivo_ajuste',p.motivo_ajuste,
      'sesion_id',s.id,'sesion_estado',s.estado,
      'turno_estado',t.estado,'turno_estado_maestro',t.estado_maestro,
      'pago_estado',payroll.estado,'pago_pagado_en',payroll.pagado_en,
      'estado_visual',CASE
        WHEN s.estado='EN_CURSO' THEN 'LIVE'
        WHEN t.estado_maestro='CERRADO' AND payroll.pagado_en IS NOT NULL THEN 'PAGADO'
        WHEN t.estado_maestro='CERRADO' THEN 'PENDIENTE_PAGO'
        WHEN s.estado IN ('CERRADA_OPERATIVAMENTE','COMPLETADA','CERRADA','CERRADO') THEN 'PENDIENTE_CUADRE'
        ELSE 'PROGRAMADA'
      END,
      'es_responsable',p.responsable_id=auth.uid()
    ) ORDER BY p.fecha,p.numero_dia
  ),'[]'::jsonb)
  INTO v_result
  FROM public.turno_jornada_programacion p
  LEFT JOIN public.turno_sesiones s ON s.jornada_programacion_id=p.id
  LEFT JOIN public.turnos t ON t.id=p.turno_id
  LEFT JOIN LATERAL (
    SELECT ns.estado,ns.pagado_en
    FROM public.bc_nomina_salarios ns
    WHERE ns.turno_id=p.turno_id AND ns.usuario_id=p.responsable_id
    ORDER BY ns.creado_en DESC
    LIMIT 1
  ) payroll ON true
  WHERE p.fecha<=p_fecha_fin AND coalesce(p.fecha_fin,p.fecha)>=p_fecha_inicio
    AND (
      v_is_admin
      OR p.responsable_id=auth.uid()
      OR (
        p.patron_id IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM public.turno_jornada_patron_dias d
          WHERE d.patron_id=p.patron_id AND d.responsable_id=auth.uid()
        )
      )
    );
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.bc5_mis_jornadas(date,date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc5_mis_jornadas(date,date) TO authenticated;

INSERT INTO public.turno_jornada_movimiento_revision(
  turno_sesion_id,tipo_movimiento,movimiento_id,clasificacion,comentario,revisado_por,revisado_at
)
SELECT b.turno_sesion_id,'BAJA',b.id,'ANTES_CORTE',
  'Regularización auditada sin segunda aprobación: Baja aprobada por Administración y vinculada a la responsable/tramo completado que termina exactamente en el corte operativo.',
  b.revisado_por,coalesce(b.fecha_revision,now())
FROM public.bajas b
JOIN public.turno_sesiones s ON s.id=b.turno_sesion_id
JOIN public.turno_tramos tr ON tr.id=b.turno_tramo_id
WHERE b.estado='APROBADA'
  AND b.turno_sesion_id IS NOT NULL
  AND b.turno_tramo_id IS NOT NULL
  AND b.revisado_por IS NOT NULL
  AND s.estado='CERRADA_OPERATIVAMENTE'
  AND s.corte_operativo_at IS NOT NULL
  AND tr.turno_sesion_id=s.id
  AND tr.estado='COMPLETADO'
  AND tr.fin_at=s.corte_operativo_at
  AND tr.usuario_id=b.creado_por
ON CONFLICT(turno_sesion_id,tipo_movimiento,movimiento_id) DO NOTHING;

INSERT INTO public.turno_jornada_movimiento_revision(
  turno_sesion_id,tipo_movimiento,movimiento_id,clasificacion,comentario,revisado_por,revisado_at
)
SELECT m.turno_sesion_id,'MERMA',m.id,'ANTES_CORTE',
  'Regularización auditada sin segunda aprobación: Merma aprobada por Administración y vinculada a la responsable/tramo completado que termina exactamente en el corte operativo.',
  m.revisado_por,coalesce(m.fecha_revision,now())
FROM public.mermas m
JOIN public.turno_sesiones s ON s.id=m.turno_sesion_id
JOIN public.turno_tramos tr ON tr.id=m.turno_tramo_id
WHERE m.estado='APROBADA'
  AND m.turno_sesion_id IS NOT NULL
  AND m.turno_tramo_id IS NOT NULL
  AND m.revisado_por IS NOT NULL
  AND s.estado='CERRADA_OPERATIVAMENTE'
  AND s.corte_operativo_at IS NOT NULL
  AND tr.turno_sesion_id=s.id
  AND tr.estado='COMPLETADO'
  AND tr.fin_at=s.corte_operativo_at
  AND tr.usuario_id=m.creado_por
ON CONFLICT(turno_sesion_id,tipo_movimiento,movimiento_id) DO NOTHING;


REVOKE ALL ON FUNCTION public.bc7_responsable_registrar_inventario_final_sellado_jornada(uuid,jsonb,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_responsable_registrar_inventario_final_sellado_jornada(uuid,jsonb,text,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.bc7_responsable_registrar_inventario_final_sellado_jornada(p_turno_sesion_id uuid, p_lineas jsonb, p_observacion text, p_idempotency_key uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_t public.turno_tramos;
  v_turn public.turnos;
  v_initial_cut uuid;
  v_expected integer;
  v_received integer;
  v_distinct integer;
  v_cut_id uuid;
  v_payload_hash text;
  v_existing jsonb;
  v_note text:=coalesce(nullif(left(btrim(coalesce(p_observacion,'')),1000),''),'Conteo físico realizado por la responsable desde la PWA al corte operativo original.');
BEGIN
  IF auth.uid() IS NULL OR NOT public.tiene_permiso('turnos','ver') THEN
    RAISE EXCEPTION 'Solo la responsable asignada con permiso de jornada puede registrar el inventario final.' USING ERRCODE='42501';
  END IF;
  IF p_turno_sesion_id IS NULL OR p_idempotency_key IS NULL
     OR p_lineas IS NULL OR jsonb_typeof(p_lineas)<>'array'
     OR jsonb_array_length(p_lineas)=0 OR jsonb_array_length(p_lineas)>500 THEN
    RAISE EXCEPTION 'Jornada, clave anti-duplicados y lista completa de productos son obligatorias.' USING ERRCODE='22023';
  END IF;
  IF EXISTS(
    SELECT 1 FROM jsonb_array_elements(p_lineas) x(value)
    WHERE jsonb_typeof(x.value)<>'object'
       OR coalesce(x.value->>'producto_id','') !~* '^[0-9a-f-]{36}$'
       OR coalesce(x.value->>'cantidad','') !~ '^([0-9]+([.][0-9]{1,3})?|[.][0-9]{1,3})$'
  ) THEN
    RAISE EXCEPTION 'Cada producto necesita una cantidad física no negativa con hasta 3 decimales.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_s
  FROM public.turno_sesiones
  WHERE id=p_turno_sesion_id AND bloque='JORNADA'
    AND estado='CERRADA_OPERATIVAMENTE'
  FOR UPDATE;
  IF NOT FOUND OR v_s.corte_operativo_at IS NULL THEN
    RAISE EXCEPTION 'El inventario final tardío requiere una Jornada sellada con corte operativo inmutable.' USING ERRCODE='23514';
  END IF;
  v_t:=public.bc7_validar_tramo_responsable_jornada(p_turno_sesion_id);
  SELECT * INTO v_turn
  FROM public.turnos
  WHERE id=v_s.turno_id
  FOR UPDATE;
  IF NOT FOUND OR v_turn.estado<>'ABIERTO'
     OR coalesce(v_turn.estado_maestro,v_turn.estado)<>'EN_CURSO' THEN
    RAISE EXCEPTION 'El Turno maestro ya está cerrado; no se admite el inventario final tardío.' USING ERRCODE='23514';
  END IF;
  IF v_t.estado<>'COMPLETADO' OR v_t.fin_at IS DISTINCT FROM v_s.corte_operativo_at
     OR v_t.usuario_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'No se encontró el tramo sellado correspondiente a la responsable.' USING ERRCODE='23514';
  END IF;

  v_payload_hash:=md5(p_lineas::text||'|'||v_note);
  SELECT e.payload INTO v_existing
  FROM public.turno_eventos e
  WHERE e.turno_sesion_id=v_s.id
    AND e.tipo='INVENTARIO_FINAL_RESPONSABLE_POST_SELLO'
    AND e.payload->>'idempotency_key'=p_idempotency_key::text
  ORDER BY e.created_at DESC
  LIMIT 1;
  IF FOUND THEN
    IF v_existing->>'payload_hash' IS DISTINCT FROM v_payload_hash THEN
      RAISE EXCEPTION 'La clave anti-duplicados ya se utilizó con otro conteo.' USING ERRCODE='23505';
    END IF;
    RETURN jsonb_build_object(
      'ok',true,'idempotente',true,
      'corte_id',v_existing->>'final_cut_id',
      'productos',v_existing->>'product_count',
      'corte_operativo_at',v_existing->>'corte_operativo_at'
    );
  END IF;

  PERFORM private.bc7_assert_jornada_steps_1_to_4(v_s.id);

  SELECT c.id INTO v_initial_cut
  FROM public.turno_jornada_inventario_cortes c
  WHERE c.turno_sesion_id=v_s.id AND c.tipo='INICIAL' AND c.estado='CONFIRMADO'
  ORDER BY c.confirmado_en DESC NULLS LAST,c.creado_en DESC
  LIMIT 1;
  IF v_initial_cut IS NULL THEN
    RAISE EXCEPTION 'No existe inventario inicial confirmado para definir los productos del conteo.' USING ERRCODE='23514';
  END IF;
  SELECT count(*) INTO v_expected
  FROM public.bc7_jornada_productos_corte(v_s.id,'FINAL');
  SELECT count(*),count(DISTINCT (x.value->>'producto_id')::uuid)
    INTO v_received,v_distinct
  FROM jsonb_array_elements(p_lineas) x(value);
  IF v_expected=0 OR v_received<>v_expected OR v_distinct<>v_received THEN
    RAISE EXCEPTION 'El inventario final debe incluir exactamente los % productos del período; recibió %.',v_expected,v_received USING ERRCODE='23514';
  END IF;
  IF EXISTS(
    SELECT 1 FROM jsonb_array_elements(p_lineas) x(value)
    WHERE NOT EXISTS(
      SELECT 1 FROM public.bc7_jornada_productos_corte(v_s.id,'FINAL') expected
      WHERE expected.producto_id=(x.value->>'producto_id')::uuid
    )
  ) OR EXISTS(
    SELECT 1 FROM public.bc7_jornada_productos_corte(v_s.id,'FINAL') expected
    WHERE NOT EXISTS(
      SELECT 1 FROM jsonb_array_elements(p_lineas) x(value)
      WHERE (x.value->>'producto_id')::uuid=expected.producto_id
    )
  ) THEN
    RAISE EXCEPTION 'El conjunto de productos no coincide exactamente con el inventario FINAL del período.' USING ERRCODE='23514';
  END IF;
  IF EXISTS(
    SELECT 1 FROM public.turno_jornada_inventario_cortes c
    WHERE c.turno_sesion_id=v_s.id AND c.tipo='FINAL'
  ) THEN
    RAISE EXCEPTION 'Esta Jornada ya tiene un inventario final. No se sobrescribió.' USING ERRCODE='23505';
  END IF;

  INSERT INTO public.turno_jornada_inventario_cortes(
    turno_sesion_id,tipo,estado,creado_por,confirmado_por,observacion
  )
  VALUES(
    v_s.id,'FINAL','CONFIRMADO',auth.uid(),auth.uid(),
    'Registro de responsable posterior al sello · efectivo al corte '||
      to_char(v_s.corte_operativo_at AT TIME ZONE 'America/Havana','YYYY-MM-DD HH24:MI')||
      ' America/Havana · '||v_note
  )
  RETURNING id INTO v_cut_id;

  WITH balances AS (
    SELECT coalesce(p.producto_padre_id,p.id) AS producto_id,
           sum(b.cantidad_actual)::numeric AS cantidad_actual
    FROM public.bc7_jornada_saldos_operativos(v_s.id) b
    JOIN public.productos p ON p.id=b.producto_id
    GROUP BY coalesce(p.producto_padre_id,p.id)
  )
  INSERT INTO public.turno_jornada_inventario_lineas(
    corte_id,producto_id,cantidad_contada,stock_sistema
  )
  SELECT v_cut_id,expected.producto_id,
         (x.value->>'cantidad')::numeric,
         coalesce(balance.cantidad_actual,0)
  FROM public.bc7_jornada_productos_corte(v_s.id,'FINAL') expected
  JOIN jsonb_array_elements(p_lineas) x(value)
    ON (x.value->>'producto_id')::uuid=expected.producto_id
  LEFT JOIN balances balance ON balance.producto_id=expected.producto_id;

  INSERT INTO public.turno_eventos(
    turno_id,turno_sesion_id,turno_tramo_id,actor_user_id,tipo,payload
  )
  VALUES(
    v_s.turno_id,v_s.id,v_t.id,auth.uid(),'INVENTARIO_FINAL_RESPONSABLE_POST_SELLO',
    jsonb_build_object(
      'final_cut_id',v_cut_id,
      'idempotency_key',p_idempotency_key,
      'payload_hash',v_payload_hash,
      'product_count',v_expected,
      'corte_operativo_at',v_s.corte_operativo_at,
      'fecha_efectiva',to_char(v_s.corte_operativo_at AT TIME ZONE 'America/Havana','YYYY-MM-DD HH24:MI'),
      'stock_global_modificado',false,
      'corte_inicial_modificado',false,
      'responsable_id',auth.uid(),
      'observacion',v_note
    )
  );

  RETURN jsonb_build_object(
    'ok',true,'idempotente',false,'corte_id',v_cut_id,
    'productos',v_expected,'corte_operativo_at',v_s.corte_operativo_at,
    'stock_global_modificado',false
  );
END;
$function$;


REVOKE ALL ON FUNCTION public.bc7_admin_registrar_inventario_final_sellado_jornada(uuid,jsonb,text,text,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_admin_registrar_inventario_final_sellado_jornada(uuid,jsonb,text,text,text,uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.bc7_admin_registrar_inventario_final_sellado_jornada(p_turno_sesion_id uuid, p_lineas jsonb, p_observacion text, p_fuente_documental text, p_fuente_sha256 text, p_idempotency_key uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_turn public.turnos;
  v_initial_cut uuid;
  v_expected integer;
  v_received integer;
  v_distinct integer;
  v_cut_id uuid;
  v_payload_md5 text;
  v_existing jsonb;
  v_note text:=nullif(left(btrim(coalesce(p_observacion,'')),900),'');
  v_source text:=nullif(left(btrim(coalesce(p_fuente_documental,'')),300),'');
BEGIN
  IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() THEN
    RAISE EXCEPTION 'Solo ADMIN puede registrar el inventario final histórico de una Jornada sellada.'
      USING ERRCODE='42501';
  END IF;

  IF p_turno_sesion_id IS NULL OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'Jornada y clave de idempotencia son obligatorias.'
      USING ERRCODE='22023';
  END IF;
  IF p_lineas IS NULL OR jsonb_typeof(p_lineas)<>'array'
     OR jsonb_array_length(p_lineas)=0 OR jsonb_array_length(p_lineas)>500 THEN
    RAISE EXCEPTION 'Envía la lista completa del inventario final (1–500 productos).'
      USING ERRCODE='22023';
  END IF;
  IF v_note IS NULL OR length(v_note)<5 THEN
    RAISE EXCEPTION 'Explica el origen y la fecha efectiva del conteo (mínimo 5 caracteres).'
      USING ERRCODE='22023';
  END IF;
  IF v_source IS NULL OR coalesce(p_fuente_sha256,'') !~* '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Adjunta un CSV documental y su huella SHA-256 válida.'
      USING ERRCODE='22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_lineas) x(value)
    WHERE jsonb_typeof(x.value)<>'object'
       OR coalesce(x.value->>'producto_id','') !~* '^[0-9a-f-]{36}$'
       OR coalesce(x.value->>'cantidad','') !~ '^([0-9]+([.][0-9]{1,3})?|[.][0-9]{1,3})$'
  ) THEN
    RAISE EXCEPTION 'Cada línea necesita producto_id y una cantidad no negativa con hasta 3 decimales.'
      USING ERRCODE='22023';
  END IF;
  SELECT count(*),count(DISTINCT (x.value->>'producto_id')::uuid)
    INTO v_received,v_distinct
  FROM jsonb_array_elements(p_lineas) x(value);
  IF v_received<>v_distinct THEN
    RAISE EXCEPTION 'El CSV repite uno o más productos. Corrige los duplicados antes de enviar.'
      USING ERRCODE='22023';
  END IF;

  -- The source hash, full line payload and idempotency key are retained in
  -- the event ledger. An exact retry is safe, even after a later Turn close.
  v_payload_md5:=md5(p_lineas::text||'|'||v_note||'|'||v_source||'|'||lower(p_fuente_sha256));
  SELECT e.payload INTO v_existing
  FROM public.turno_eventos e
  WHERE e.turno_sesion_id=p_turno_sesion_id
    AND e.tipo='INVENTARIO_FINAL_ADMIN_POST_SELLO'
    AND e.payload->>'idempotency_key'=p_idempotency_key::text
  ORDER BY e.created_at DESC
  LIMIT 1;
  IF FOUND THEN
    IF v_existing->>'payload_md5' IS DISTINCT FROM v_payload_md5 THEN
      RAISE EXCEPTION 'La clave ya se utilizó con otro archivo o conjunto de cantidades.'
        USING ERRCODE='23505';
    END IF;
    RETURN jsonb_build_object(
      'ok',true,'idempotente',true,
      'corte_id',v_existing->>'final_cut_id',
      'productos',v_existing->>'product_count',
      'fecha_efectiva',v_existing->>'corte_operativo_at'
    );
  END IF;

  SELECT * INTO v_s
  FROM public.turno_sesiones
  WHERE id=p_turno_sesion_id AND bloque='JORNADA'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No se encontró la Jornada solicitada.'
      USING ERRCODE='23503';
  END IF;
  IF v_s.estado<>'CERRADA_OPERATIVAMENTE' OR v_s.corte_operativo_at IS NULL THEN
    RAISE EXCEPTION 'El registro tardío solo aplica a una Jornada sellada con corte operativo inmutable.'
      USING ERRCODE='23514';
  END IF;

  SELECT * INTO v_turn
  FROM public.turnos
  WHERE id=v_s.turno_id
  FOR UPDATE;
  IF NOT FOUND OR v_turn.estado<>'ABIERTO'
     OR coalesce(v_turn.estado_maestro,v_turn.estado)<>'EN_CURSO' THEN
    RAISE EXCEPTION 'El Turno maestro debe seguir abierto para recibir este inventario histórico.'
      USING ERRCODE='23514';
  END IF;

  PERFORM private.bc7_assert_jornada_steps_1_to_4(v_s.id);

  SELECT c.id INTO v_initial_cut
  FROM public.turno_jornada_inventario_cortes c
  WHERE c.turno_sesion_id=v_s.id AND c.tipo='INICIAL' AND c.estado='CONFIRMADO'
  ORDER BY c.confirmado_en DESC NULLS LAST,c.creado_en DESC
  LIMIT 1;
  IF v_initial_cut IS NULL THEN
    RAISE EXCEPTION 'No existe inventario inicial confirmado para definir el conjunto histórico de productos.'
      USING ERRCODE='23514';
  END IF;
  SELECT count(*) INTO v_expected
  FROM public.bc7_jornada_productos_corte(v_s.id,'FINAL');
  IF v_expected=0 OR v_received<>v_expected THEN
    RAISE EXCEPTION 'El archivo debe contener exactamente los % productos del período; recibió %.',
      v_expected,v_received USING ERRCODE='23514';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_lineas) x(value)
    WHERE NOT EXISTS (
      SELECT 1 FROM public.bc7_jornada_productos_corte(v_s.id,'FINAL') expected
      WHERE expected.producto_id=(x.value->>'producto_id')::uuid
    )
  ) OR EXISTS (
    SELECT 1 FROM public.bc7_jornada_productos_corte(v_s.id,'FINAL') expected
    WHERE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_lineas) x(value)
      WHERE (x.value->>'producto_id')::uuid=expected.producto_id
    )
  ) THEN
    RAISE EXCEPTION 'El conjunto de productos no coincide exactamente con el inventario FINAL del período.'
      USING ERRCODE='23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.turno_jornada_inventario_cortes c
    WHERE c.turno_sesion_id=v_s.id AND c.tipo='FINAL'
  ) THEN
    RAISE EXCEPTION 'Esta Jornada ya tiene inventario final. Consulta el corte existente; no se sobrescribe.'
      USING ERRCODE='23505';
  END IF;

  INSERT INTO public.turno_jornada_inventario_cortes(
    turno_sesion_id,tipo,estado,creado_por,confirmado_por,observacion
  ) VALUES(
    v_s.id,'FINAL','CONFIRMADO',auth.uid(),auth.uid(),
    'Registro ADMIN posterior al sello · efectivo al corte '||
      to_char(v_s.corte_operativo_at AT TIME ZONE 'America/Havana','YYYY-MM-DD HH24:MI')||
      ' America/Havana · fuente '||v_source||' · '||v_note
  ) RETURNING id INTO v_cut_id;

  -- Compare the historic physical count with the sealed operational ledger,
  -- grouped by retail family. Later warehouse-wide transfers stay outside the
  -- ledger; same-session late approvals remain attributable to this Jornada.
  WITH balances AS (
    SELECT coalesce(p.producto_padre_id,p.id) AS producto_id,
           sum(b.cantidad_actual)::numeric AS cantidad_actual
    FROM public.bc7_jornada_saldos_operativos(v_s.id) b
    JOIN public.productos p ON p.id=b.producto_id
    GROUP BY coalesce(p.producto_padre_id,p.id)
  )
  INSERT INTO public.turno_jornada_inventario_lineas(
    corte_id,producto_id,cantidad_contada,stock_sistema
  )
  SELECT v_cut_id,expected.producto_id,
         (x.value->>'cantidad')::numeric,
         coalesce(balance.cantidad_actual,0)
  FROM public.bc7_jornada_productos_corte(v_s.id,'FINAL') expected
  JOIN jsonb_array_elements(p_lineas) x(value)
    ON (x.value->>'producto_id')::uuid=expected.producto_id
  LEFT JOIN balances balance ON balance.producto_id=expected.producto_id;

  INSERT INTO public.turno_eventos(
    turno_id,turno_sesion_id,actor_user_id,tipo,payload
  ) VALUES(
    v_s.turno_id,v_s.id,auth.uid(),'INVENTARIO_FINAL_ADMIN_POST_SELLO',
    jsonb_build_object(
      'final_cut_id',v_cut_id,
      'idempotency_key',p_idempotency_key,
      'payload_md5',v_payload_md5,
      'source_document',v_source,
      'source_sha256',lower(p_fuente_sha256),
      'product_count',v_expected,
      'corte_operativo_at',v_s.corte_operativo_at,
      'fecha_efectiva',to_char(v_s.corte_operativo_at AT TIME ZONE 'America/Havana','YYYY-MM-DD HH24:MI'),
      'stock_global_modificado',false,
      'corte_inicial_modificado',false,
      'observacion',v_note
    )
  );

  RETURN jsonb_build_object(
    'ok',true,'idempotente',false,'corte_id',v_cut_id,
    'productos',v_expected,'corte_operativo_at',v_s.corte_operativo_at,
    'stock_global_modificado',false
  );
END;
$function$;



CREATE OR REPLACE FUNCTION public.bc7_obtener_inventario_jornada(p_turno_sesion_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_p public.turno_jornada_programacion;
  v_result jsonb;
  v_agrupar boolean:=false;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión.' USING ERRCODE='42501';
  END IF;
  SELECT * INTO v_s FROM public.turno_sesiones WHERE id=p_turno_sesion_id;
  IF NOT FOUND OR v_s.bloque<>'JORNADA' OR v_s.jornada_programacion_id IS NULL THEN
    RAISE EXCEPTION 'La sesión no corresponde al modelo de jornada única.' USING ERRCODE='23503';
  END IF;
  SELECT * INTO v_p FROM public.turno_jornada_programacion WHERE id=v_s.jornada_programacion_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Programación no encontrada.' USING ERRCODE='23503'; END IF;
  SELECT (a.tipo='minorista') INTO v_agrupar
  FROM public.almacenes a WHERE a.id=v_s.almacen_id;
  IF NOT public.bc_actor_is_admin() AND (
    NOT public.tiene_permiso('turnos','ver')
    OR NOT EXISTS (
      SELECT 1 FROM public.turno_asignaciones a
      WHERE a.turno_sesion_id=v_s.id AND a.usuario_id=auth.uid() AND a.retirado_at IS NULL
    )
  ) THEN
    RAISE EXCEPTION 'Solo el responsable asignado con turnos.ver puede consultar esta jornada.' USING ERRCODE='42501';
  END IF;

  SELECT jsonb_build_object(
    'sesion',jsonb_build_object(
      'id',v_s.id,'turno_id',v_s.turno_id,'almacen_id',v_s.almacen_id,
      'numero_dia',v_s.numero_dia,'fecha',v_s.fecha,'fecha_fin',coalesce(v_p.fecha_fin,v_s.fecha),'bloque',v_s.bloque,
      'estado',v_s.estado,'hora_inicio_prevista',v_p.hora_inicio_prevista,
      'hora_fin_prevista',v_p.hora_fin_prevista,'zona_horaria',v_p.zona_horaria,
      'responsable_id',v_p.responsable_id,'programacion_id',v_p.id,'es_minorista',v_agrupar,
  'sucesora_retroactiva',EXISTS(
   SELECT 1 FROM public.turno_jornada_inventario_entregas e
   JOIN public.turnos ot ON ot.id=e.turno_id
   WHERE e.destino_sesion_id=v_s.id AND ot.estado_maestro='CERRADO'
  )
    ),
    'productos',CASE WHEN v_agrupar THEN coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'producto_id',p.id,'nombre',p.nombre,'unidad',p.unidad,
        'stock_actual',coalesce((
          SELECT sum(s.cantidad) FROM public.stock s JOIN public.productos sp ON sp.id=s.producto_id
          WHERE s.almacen_id=v_s.almacen_id AND (sp.id=p.id OR sp.producto_padre_id=p.id)
        ),0),
        'minimo',coalesce((
          SELECT sum(s.minimo) FROM public.stock s JOIN public.productos sp ON sp.id=s.producto_id
          WHERE s.almacen_id=v_s.almacen_id AND (sp.id=p.id OR sp.producto_padre_id=p.id)
        ),0),
        'es_familia',EXISTS(SELECT 1 FROM public.productos h WHERE h.producto_padre_id=p.id AND h.activo=true)
      ) ORDER BY p.nombre,p.id)
      FROM public.productos p
      WHERE p.producto_padre_id IS NULL
        AND EXISTS (
          SELECT 1
          FROM public.bc7_jornada_productos_corte(
            v_s.id,
            CASE WHEN EXISTS (
              SELECT 1 FROM public.turno_jornada_inventario_cortes initial_cut
              WHERE initial_cut.turno_sesion_id=v_s.id AND initial_cut.tipo='INICIAL'
            ) THEN 'FINAL' ELSE 'INICIAL' END
          ) expected
          WHERE expected.producto_id=p.id
        )
    ),'[]'::jsonb) ELSE coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'producto_id',p.id,'nombre',p.nombre,'unidad',p.unidad,
        'stock_actual',s.cantidad,'minimo',s.minimo
      ) ORDER BY p.nombre,p.id)
      FROM public.stock s JOIN public.productos p ON p.id=s.producto_id
      WHERE s.almacen_id=v_s.almacen_id AND p.activo=true
    ),'[]'::jsonb) END,
    'cortes',coalesce((
      SELECT jsonb_object_agg(c.tipo,jsonb_build_object(
        'id',c.id,'tipo',c.tipo,'estado',c.estado,'creado_por',c.creado_por,
        'confirmado_por',c.confirmado_por,'creado_en',c.creado_en,
        'confirmado_en',c.confirmado_en,'observacion',c.observacion,
        'origen_corte_id',c.origen_corte_id,
        'lineas',coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'producto_id',l.producto_id,
            'cantidad_contada',coalesce(adj.cantidad_corregida,l.cantidad_contada),
            'cantidad_original',l.cantidad_contada,
            'cantidad_corregida',adj.cantidad_corregida,
            'stock_sistema',l.stock_sistema,
            'diferencia',coalesce(adj.cantidad_corregida,l.cantidad_contada)-l.stock_sistema
          ) ORDER BY p.nombre,p.id)
          FROM public.turno_jornada_inventario_lineas l
          JOIN public.productos p ON p.id=l.producto_id
          LEFT JOIN public.turno_jornada_inventario_correcciones adj
            ON adj.turno_sesion_id=v_s.id
           AND adj.tipo=c.tipo
           AND adj.producto_id=l.producto_id
           AND adj.vigente
          WHERE l.corte_id=c.id
        ),'[]'::jsonb)
      ))
      FROM public.turno_jornada_inventario_cortes c
      WHERE c.turno_sesion_id=v_s.id
    ),'{}'::jsonb),
    'apertura_previa',(
      SELECT jsonb_build_object(
        'corte_id',c.id,'sesion_id',ps.id,'numero_dia',ps.numero_dia,'fecha',ps.fecha,
        'lineas',coalesce((
          SELECT jsonb_agg(jsonb_build_object(
            'producto_id',l.producto_id,'cantidad_contada',l.cantidad_contada
          ) ORDER BY p.nombre,p.id)
          FROM public.turno_jornada_inventario_lineas l
          JOIN public.productos p ON p.id=l.producto_id
          WHERE l.corte_id=c.id
        ),'[]'::jsonb)
      )
      FROM public.turno_sesiones ps
      JOIN public.turno_jornada_inventario_cortes c ON c.turno_sesion_id=ps.id
      WHERE ps.turno_id=v_s.turno_id AND ps.numero_dia=v_s.numero_dia-1
        AND ps.fecha<v_s.fecha AND ps.bloque='JORNADA' AND ps.estado='COMPLETADA'
        AND c.tipo='FINAL' AND c.estado='CONFIRMADO'
      LIMIT 1
    ),
    'entrega_compartida',public.bc7_estado_entrega_inventario_jornada(v_s.id),
    'tramo_activo',(
      SELECT jsonb_build_object('id',t.id,'usuario_id',t.usuario_id,'inicio_at',t.inicio_at)
      FROM public.turno_tramos t
      WHERE t.turno_sesion_id=v_s.id AND t.estado='ACTIVO'
      ORDER BY t.inicio_at DESC NULLS LAST,t.created_at DESC NULLS LAST LIMIT 1
    ),
    'tramo_registrable',(
      SELECT jsonb_build_object(
        'id',t.id,'usuario_id',t.usuario_id,'inicio_at',t.inicio_at,
        'fin_at',t.fin_at,'estado',t.estado
      )
      FROM public.turno_tramos t
      WHERE t.turno_sesion_id=v_s.id
        AND t.usuario_id=v_p.responsable_id
        AND (
          (v_s.estado='EN_CURSO' AND t.estado='ACTIVO')
          OR (
            v_s.estado='CERRADA_OPERATIVAMENTE'
            AND t.estado='COMPLETADO'
            AND t.fin_at=v_s.corte_operativo_at
            AND EXISTS (
              SELECT 1 FROM public.turnos tm
              WHERE tm.id=v_s.turno_id AND tm.estado='ABIERTO'
            )
          )
        )
      ORDER BY t.inicio_at DESC NULLS LAST,t.created_at DESC NULLS LAST
      LIMIT 1
    ),
    'declaracion_dinero',(
      SELECT jsonb_build_object(
        'id',d.id,
        'turno_tramo_id',d.turno_tramo_id,
        'monto',d.monto,
        'moneda',d.moneda,
        'estado_aprobacion',d.estado_aprobacion,
        'declarado_at',d.declarado_at,
        'observacion_transcripcion',(
          SELECT e.payload->>'fuente_observacion'
          FROM public.turno_eventos e
          WHERE e.turno_sesion_id=v_s.id
            AND e.turno_tramo_id=d.turno_tramo_id
            AND e.tipo IN ('DINERO_DECLARACION_TRANSCRITA_ADMIN','DINERO_DECLARACION_RETRANSCRITA_ADMIN')
          ORDER BY e.created_at DESC
          LIMIT 1
        ),
        'rectificacion_diaria',(
          SELECT jsonb_build_object(
            'entrega_diaria_id',e.payload->>'entrega_diaria_id',
            'fecha',e.payload->>'fecha',
            'motivo',e.payload->>'motivo'
          )
          FROM public.turno_eventos e
          WHERE e.turno_sesion_id=v_s.id
            AND e.turno_tramo_id=d.turno_tramo_id
            AND e.tipo='DINERO_DECLARACION_RECTIFICADA_A_ENTREGA_DIARIA'
          ORDER BY e.created_at DESC
          LIMIT 1
        ),
        'monto_contado',d.monto_contado,
        'contado_por',d.contado_por,
        'contado_at',d.contado_at,
        'observacion_conteo',d.observacion_conteo,
        'diferencia',d.diferencia,
        'aprobado_por',d.aprobado_por,
        'aprobado_at',d.aprobado_at
      )
      FROM public.turno_declaraciones d
      WHERE d.turno_sesion_id=v_s.id
        AND d.turno_tramo_id=coalesce(
          (SELECT t.id FROM public.turno_tramos t
           WHERE t.turno_sesion_id=v_s.id AND t.estado='ACTIVO'
           ORDER BY t.inicio_at DESC NULLS LAST,t.created_at DESC NULLS LAST LIMIT 1),
          (SELECT t.id FROM public.turno_tramos t
           WHERE t.turno_sesion_id=v_s.id
           ORDER BY t.inicio_at DESC NULLS LAST,t.created_at DESC NULLS LAST LIMIT 1)
        )
      ORDER BY d.declarado_at DESC NULLS LAST,d.created_at DESC NULLS LAST LIMIT 1
    )
  ) INTO v_result;
  v_result:=v_result||jsonb_build_object(
    'alertas_continuidad',coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id',ev.id,
        'creado_en',ev.creado_en,
        'alerta',ev.estado_despues->'alerta'
      ) ORDER BY ev.creado_en DESC)
      FROM public.turno_jornada_eventos ev
      WHERE ev.programacion_id=v_p.id
        AND ev.tipo='JORNADA_INVENTARIO_DISCREPANCIA_CONTINUIDAD'
    ),'[]'::jsonb)
  );
  IF v_agrupar THEN
    v_result:=v_result||jsonb_build_object(
      'checklist',public.bc7_estado_confirmaciones_jornada(v_s.id)
    );
  END IF;
  RETURN v_result;
END;
$function$;

REVOKE ALL ON FUNCTION public.bc7_obtener_inventario_jornada(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_obtener_inventario_jornada(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.bc7_mis_cambios_precio_pendientes()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'sesion_id',s.id,
    'fecha',s.fecha,
    'almacen_id',s.almacen_id,
    'cambios',pending.rows
  ) ORDER BY s.fecha,s.numero_dia),'[]'::jsonb)
  FROM public.turno_sesiones s
  JOIN public.turno_tramos tr
    ON tr.turno_sesion_id=s.id
   AND tr.usuario_id=auth.uid()
   AND tr.estado='ACTIVO'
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
      'stock_sistema',coalesce((
        SELECT balance.cantidad_actual
        FROM public.bc7_jornada_saldos_operativos(s.id) balance
        WHERE balance.producto_id=c.producto_id
      ),0),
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
    AND s.bloque='JORNADA' AND s.estado='EN_CURSO'
    AND tr.usuario_id=auth.uid() AND tr.estado='ACTIVO';
$function$;

REVOKE ALL ON FUNCTION public.bc7_mis_cambios_precio_pendientes() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_mis_cambios_precio_pendientes() TO authenticated;

COMMIT;