BEGIN;

ALTER TABLE public.reinversiones
  ADD COLUMN IF NOT EXISTS anulada_en timestamptz,
  ADD COLUMN IF NOT EXISTS anulada_por uuid REFERENCES auth.users(id),
  ADD COLUMN IF NOT EXISTS anulacion_motivo text;

ALTER TABLE public.lotes_compra
  ADD COLUMN IF NOT EXISTS anulada_en timestamptz,
  ADD COLUMN IF NOT EXISTS anulada_por uuid REFERENCES auth.users(id),
  ADD COLUMN IF NOT EXISTS anulacion_motivo text,
  ADD COLUMN IF NOT EXISTS anulacion_reinversion_id uuid REFERENCES public.reinversiones(id) ON DELETE RESTRICT;

ALTER TABLE public.reinversiones
  DROP CONSTRAINT IF EXISTS reinversiones_estado_chk;

ALTER TABLE public.reinversiones
  ADD CONSTRAINT reinversiones_estado_chk
  CHECK (estado = ANY (ARRAY['PENDIENTE'::text,'APROBADA'::text,'RECHAZADA'::text,'ANULADA'::text]));

ALTER TABLE public.reinversiones
  DROP CONSTRAINT IF EXISTS reinversiones_anulacion_consistente_chk;

ALTER TABLE public.reinversiones
  ADD CONSTRAINT reinversiones_anulacion_consistente_chk
  CHECK (
    (estado = 'ANULADA'
      AND anulada_en IS NOT NULL
      AND anulada_por IS NOT NULL
      AND NULLIF(btrim(anulacion_motivo),'') IS NOT NULL)
    OR
    (estado <> 'ANULADA'
      AND anulada_en IS NULL
      AND anulada_por IS NULL
      AND anulacion_motivo IS NULL)
  );

ALTER TABLE public.lotes_compra
  DROP CONSTRAINT IF EXISTS lotes_compra_anulacion_consistente_chk;

ALTER TABLE public.lotes_compra
  ADD CONSTRAINT lotes_compra_anulacion_consistente_chk
  CHECK (
    (anulacion_reinversion_id IS NULL
      AND anulada_en IS NULL
      AND anulada_por IS NULL
      AND anulacion_motivo IS NULL)
    OR
    (anulacion_reinversion_id IS NOT NULL
      AND anulada_en IS NOT NULL
      AND anulada_por IS NOT NULL
      AND NULLIF(btrim(anulacion_motivo),'') IS NOT NULL
      AND cantidad_restante = 0)
  );

CREATE INDEX IF NOT EXISTS idx_lotes_compra_anulacion_reinversion
  ON public.lotes_compra(anulacion_reinversion_id)
  WHERE anulacion_reinversion_id IS NOT NULL;

COMMENT ON COLUMN public.reinversiones.anulada_en IS
  'Momento de la anulación compensatoria, sin borrar el registro original.';
COMMENT ON COLUMN public.reinversiones.anulada_por IS
  'Usuario autenticado que autorizó la anulación compensatoria.';
COMMENT ON COLUMN public.reinversiones.anulacion_motivo IS
  'Motivo documentado de la anulación compensatoria.';
COMMENT ON COLUMN public.lotes_compra.anulacion_reinversion_id IS
  'Reinversión original cuya entrada FIFO fue anulada; el lote histórico permanece para auditoría.';

CREATE OR REPLACE FUNCTION public.bc7_anular_reinversion_jornada(
  p_reinversion_id uuid,
  p_motivo text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public','private','pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_reinversion public.reinversiones%ROWTYPE;
  v_line record;
  v_line_count integer := 0;
  v_lot_count integer := 0;
  v_lote public.lotes_compra%ROWTYPE;
  v_caja_original public.movimientos_caja%ROWTYPE;
  v_caja_reversion_id uuid;
  v_nombre text;
  v_programacion_id uuid;
  v_auditoria_id uuid;
  v_stock_antes numeric;
  v_stock_despues numeric;
  v_ahora timestamptz := clock_timestamp();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión.' USING ERRCODE='42501';
  END IF;
  IF NOT public.bc_actor_is_admin() THEN
    RAISE EXCEPTION 'Solo un administrador puede anular una reinversión ya aplicada.' USING ERRCODE='42501';
  END IF;
  IF p_reinversion_id IS NULL THEN
    RAISE EXCEPTION 'Selecciona la reinversión que deseas anular.' USING ERRCODE='22023';
  END IF;
  IF NULLIF(btrim(p_motivo),'') IS NULL OR length(btrim(p_motivo)) < 12 THEN
    RAISE EXCEPTION 'La anulación requiere un motivo claro de al menos 12 caracteres.' USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_reinversion
  FROM public.reinversiones
  WHERE id=p_reinversion_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No existe la reinversión indicada.' USING ERRCODE='23503';
  END IF;

  -- A successful retry is idempotent and returns the same compensation record.
  IF v_reinversion.estado='ANULADA' THEN
    SELECT id INTO v_caja_reversion_id
    FROM public.movimientos_caja
    WHERE referencia_tipo='anulacion_reinversion'
      AND referencia_id=v_reinversion.id;
    IF v_caja_reversion_id IS NULL THEN
      RAISE EXCEPTION 'La reinversión figura anulada, pero falta su compensación de caja. Requiere revisión administrativa.' USING ERRCODE='23514';
    END IF;
    RETURN jsonb_build_object(
      'ok',true,
      'ya_anulada',true,
      'reinversion_id',v_reinversion.id,
      'estado','ANULADA',
      'movimiento_caja_compensatorio_id',v_caja_reversion_id,
      'importe_compensado',v_reinversion.total
    );
  END IF;

  IF v_reinversion.estado <> 'APROBADA' THEN
    RAISE EXCEPTION 'Solo se pueden anular reinversiones que estén APROBADAS.' USING ERRCODE='23514';
  END IF;
  IF v_reinversion.turno_sesion_id IS NULL THEN
    RAISE EXCEPTION 'Esta operación no está vinculada a una Jornada; no se permite usar esta anulación.' USING ERRCODE='23514';
  END IF;

  SELECT s.jornada_programacion_id
    INTO v_programacion_id
  FROM public.turno_sesiones s
  WHERE s.id=v_reinversion.turno_sesion_id
    AND s.almacen_id=v_reinversion.almacen_id
    AND s.bloque='JORNADA';
  IF NOT FOUND OR v_programacion_id IS NULL THEN
    RAISE EXCEPTION 'No se pudo validar la Jornada de la reinversión.' USING ERRCODE='23514';
  END IF;

  SELECT count(*) INTO v_line_count
  FROM public.reinversiones_lineas
  WHERE reinversion_id=v_reinversion.id;
  IF v_line_count <> 1 THEN
    RAISE EXCEPTION 'Esta corrección automática exige una reinversión de una sola línea; no se modificó ningún dato.' USING ERRCODE='23514';
  END IF;

  SELECT rl.id,rl.producto_id,p.nombre AS producto_nombre,
         rl.cantidad_base,rl.costo_total,rl.costo_unitario
    INTO v_line
  FROM public.reinversiones_lineas rl
  JOIN public.productos p ON p.id=rl.producto_id
  WHERE rl.reinversion_id=v_reinversion.id;

  SELECT * INTO v_caja_original
  FROM public.movimientos_caja m
  WHERE m.referencia_tipo='reinversion'
    AND m.referencia_id=v_reinversion.id
  FOR UPDATE;

  IF NOT FOUND
     OR v_caja_original.tipo <> 'REINVERSION'
     OR v_caja_original.direccion <> 'SALIDA'
     OR v_caja_original.monto <> v_reinversion.total THEN
    RAISE EXCEPTION 'No se pudo validar la salida original de caja. No se modificó ningún dato.' USING ERRCODE='23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.movimientos_caja
    WHERE referencia_tipo='anulacion_reinversion'
      AND referencia_id=v_reinversion.id
  ) THEN
    RAISE EXCEPTION 'Ya existe una compensación de caja para esta reinversión. Requiere revisión administrativa.' USING ERRCODE='23514';
  END IF;

  -- Lock the warehouse against a concurrent physical-count audit.
  SELECT a.auditoria_inventario_activa_id
    INTO v_auditoria_id
  FROM public.almacenes a
  WHERE a.id=v_reinversion.almacen_id
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No existe el almacén de la reinversión.' USING ERRCODE='23503';
  END IF;
  IF v_auditoria_id IS NOT NULL THEN
    RAISE EXCEPTION 'El almacén está bloqueado por un conteo físico abierto. No se modificó ningún dato.' USING ERRCODE='55006';
  END IF;

  -- The exact timestamp, owner, product, quantity and unit cost tie this FIFO
  -- lot to this one registered reinvestment. Never guess by product alone.
  SELECT count(*) INTO v_lot_count
  FROM public.lotes_compra l
  WHERE l.producto_id=v_line.producto_id
    AND l.almacen_id=v_reinversion.almacen_id
    AND l.origen='reinversion'
    AND l.usuario_id=v_reinversion.usuario_id
    AND l.fecha_compra=v_reinversion.fecha
    AND l.cantidad_inicial=v_line.cantidad_base
    AND l.costo_unitario=v_line.costo_unitario
    AND l.anulacion_reinversion_id IS NULL;

  IF v_lot_count <> 1 THEN
    RAISE EXCEPTION 'No se identificó un único lote FIFO intacto para esta reinversión. No se modificó ningún dato.' USING ERRCODE='23514';
  END IF;

  SELECT * INTO v_lote
  FROM public.lotes_compra l
  WHERE l.producto_id=v_line.producto_id
    AND l.almacen_id=v_reinversion.almacen_id
    AND l.origen='reinversion'
    AND l.usuario_id=v_reinversion.usuario_id
    AND l.fecha_compra=v_reinversion.fecha
    AND l.cantidad_inicial=v_line.cantidad_base
    AND l.costo_unitario=v_line.costo_unitario
    AND l.anulacion_reinversion_id IS NULL
  FOR UPDATE;

  IF NOT FOUND
     OR v_lote.cantidad_inicial <> v_line.cantidad_base
     OR v_lote.cantidad_restante <> v_line.cantidad_base THEN
    RAISE EXCEPTION 'El lote ya tuvo consumo o no conserva la cantidad completa. No se modificó ningún dato.' USING ERRCODE='23514';
  END IF;

  SELECT st.cantidad INTO v_stock_antes
  FROM public.stock st
  WHERE st.producto_id=v_line.producto_id
    AND st.almacen_id=v_reinversion.almacen_id
  FOR UPDATE;
  IF NOT FOUND OR v_stock_antes < v_line.cantidad_base THEN
    RAISE EXCEPTION 'El stock actual no permite compensar la entrada sin quedar negativo. No se modificó ningún dato.' USING ERRCODE='23514';
  END IF;

  SELECT u.nombre INTO v_nombre
  FROM public.usuarios u
  WHERE u.id=v_uid;
  IF v_nombre IS NULL THEN
    RAISE EXCEPTION 'No se pudo identificar al administrador autenticado.' USING ERRCODE='42501';
  END IF;

  UPDATE public.stock
  SET cantidad=cantidad-v_line.cantidad_base,
      updated_at=v_ahora
  WHERE producto_id=v_line.producto_id
    AND almacen_id=v_reinversion.almacen_id
  RETURNING cantidad INTO v_stock_despues;

  UPDATE public.lotes_compra
  SET cantidad_restante=0,
      anulada_en=v_ahora,
      anulada_por=v_uid,
      anulacion_motivo=btrim(p_motivo),
      anulacion_reinversion_id=v_reinversion.id
  WHERE id=v_lote.id;

  INSERT INTO public.movimientos_caja(
    almacen_id,ciclo_id,sesion_id,turno_id,
    tipo,direccion,monto,referencia_tipo,referencia_id,
    concepto,creado_por,creado_nombre,creado_en
  )
  VALUES(
    v_reinversion.almacen_id,
    v_reinversion.ciclo_id,
    v_reinversion.sesion_id,
    v_reinversion.turno_id,
    'AJUSTE','ENTRADA',v_reinversion.total,
    'anulacion_reinversion',v_reinversion.id,
    'Compensación de caja por anulación de reinversión · '||v_line.producto_nombre,
    v_uid,v_nombre,v_ahora
  )
  RETURNING id INTO v_caja_reversion_id;

  UPDATE public.reinversiones
  SET estado='ANULADA',
      anulada_en=v_ahora,
      anulada_por=v_uid,
      anulacion_motivo=btrim(p_motivo),
      revisado_por=v_uid,
      revisado_nombre=v_nombre,
      comentario_revision=concat_ws(E'\n',
        NULLIF(btrim(comentario_revision),''),
        'ANULACIÓN COMPENSATORIA: '||btrim(p_motivo)),
      fecha_revision=v_ahora
  WHERE id=v_reinversion.id;

  INSERT INTO public.turno_jornada_eventos(
    almacen_id,programacion_id,actor_user_id,tipo,motivo,
    estado_antes,estado_despues
  )
  VALUES(
    v_reinversion.almacen_id,
    v_programacion_id,
    v_uid,
    'REINVERSION_ANULADA',
    btrim(p_motivo),
    jsonb_build_object(
      'reinversion_id',v_reinversion.id,
      'estado','APROBADA',
      'importe',v_reinversion.total,
      'caja_original_id',v_caja_original.id,
      'producto_id',v_line.producto_id,
      'cantidad',v_line.cantidad_base,
      'lote_id',v_lote.id,
      'stock_antes',v_stock_antes
    ),
    jsonb_build_object(
      'reinversion_id',v_reinversion.id,
      'estado','ANULADA',
      'caja_compensatoria_id',v_caja_reversion_id,
      'importe_compensado',v_reinversion.total,
      'lote_anulado_id',v_lote.id,
      'cantidad_retirada',v_line.cantidad_base,
      'stock_despues',v_stock_despues,
      'actor_nombre',v_nombre
    )
  );

  RETURN jsonb_build_object(
    'ok',true,
    'ya_anulada',false,
    'reinversion_id',v_reinversion.id,
    'estado','ANULADA',
    'producto',v_line.producto_nombre,
    'cantidad_anulada',v_line.cantidad_base,
    'importe_compensado',v_reinversion.total,
    'stock_antes',v_stock_antes,
    'stock_despues',v_stock_despues,
    'lote_anulado_id',v_lote.id,
    'caja_original_id',v_caja_original.id,
    'caja_compensatoria_id',v_caja_reversion_id,
    'anulada_por',v_nombre,
    'anulada_en',v_ahora
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.bc7_anular_reinversion_jornada(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_anular_reinversion_jornada(uuid,text) TO authenticated;

COMMENT ON FUNCTION public.bc7_anular_reinversion_jornada(uuid,text) IS
  'Anulación compensatoria y auditada de una reinversión de Jornada: requiere administrador, lote FIFO íntegro, stock suficiente y salida original de caja; conserva el historial y compensa inventario/caja en una sola transacción.';

CREATE OR REPLACE FUNCTION public.calcular_dinero_esperado_turno(p_turno_id uuid)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public','private','pg_temp'
AS $function$
DECLARE
  t record;
  total numeric:=0;
  hasta timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Usuario no autenticado.' USING ERRCODE='42501';
  END IF;
  IF NOT EXISTS(
    SELECT 1
    FROM public.turnos t0
    WHERE t0.id=p_turno_id
      AND (
        public.tiene_permiso('turnos','ver')
        OR t0.creado_por=auth.uid()
        OR EXISTS(
          SELECT 1 FROM public.turno_asignaciones ta
          WHERE ta.turno_id=t0.id
            AND ta.usuario_id=auth.uid()
            AND ta.retirado_at IS NULL
        )
      )
  ) THEN
    RAISE EXCEPTION 'No tenés permiso para consultar este Turno.' USING ERRCODE='42501';
  END IF;

  SELECT * INTO t
  FROM public.turnos
  WHERE id=p_turno_id;
  IF t.id IS NULL THEN RETURN 0; END IF;

  hasta:=coalesce(t.cierre_real,now());

  SELECT coalesce(sum(v.total),0)
    INTO total
  FROM public.ventas v
  WHERE v.fecha>=t.apertura_real
    AND v.fecha<=hasta
    AND v.creado_por=t.usuario_id
    AND (t.almacen_id IS NULL OR v.almacen_id=t.almacen_id);

  total:=total-coalesce((
    SELECT sum(m.monto)
    FROM public.movimientos_caja m
    WHERE m.turno_id=p_turno_id
      AND m.direccion='SALIDA'
      AND NOT (
        m.referencia_tipo='reinversion'
        AND EXISTS(
          SELECT 1 FROM public.reinversiones r
          WHERE r.id=m.referencia_id
            AND r.estado='ANULADA'
        )
      )
  ),0);

  RETURN greatest(total,0);
END;
$function$;

COMMIT;