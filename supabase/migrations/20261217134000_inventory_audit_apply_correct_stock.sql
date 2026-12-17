-- Apply the confirmed physical count to stock without losing FIFO traceability.
-- The RPC is deliberately separate from "finalizar": closing a count unlocks
-- the warehouse; applying the count is an explicit, guarded business action.

BEGIN;

ALTER TABLE public.inventario_auditorias
  ADD COLUMN IF NOT EXISTS stock_aplicado_en timestamptz,
  ADD COLUMN IF NOT EXISTS stock_aplicado_por uuid REFERENCES public.usuarios(id) ON DELETE SET NULL;

ALTER TABLE public.lotes_compra
  DROP CONSTRAINT IF EXISTS lotes_compra_origen_check;

ALTER TABLE public.lotes_compra
  ADD CONSTRAINT lotes_compra_origen_check
  CHECK (origen = ANY (ARRAY[
    'compra'::text,
    'transferencia'::text,
    'reinversion'::text,
    'conversion_mixta'::text,
    'ajuste_auditoria'::text
  ]));

-- One row per FIFO lot touched by an audit application. Negative quantities
-- mean FIFO stock was consumed; positive quantities identify the adjustment lot.
CREATE TABLE IF NOT EXISTS public.inventario_auditoria_ajustes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auditoria_id uuid NOT NULL REFERENCES public.inventario_auditorias(id) ON DELETE RESTRICT,
  linea_id uuid NOT NULL REFERENCES public.inventario_auditoria_lineas(id) ON DELETE RESTRICT,
  producto_id uuid NOT NULL REFERENCES public.productos(id) ON DELETE RESTRICT,
  almacen_id uuid NOT NULL REFERENCES public.almacenes(id) ON DELETE RESTRICT,
  lote_id uuid NOT NULL REFERENCES public.lotes_compra(id) ON DELETE RESTRICT,
  tipo text NOT NULL CHECK (tipo IN ('ENTRADA','SALIDA')),
  cambio_cantidad numeric NOT NULL CHECK (cambio_cantidad <> 0),
  costo_unitario numeric NOT NULL CHECK (costo_unitario >= 0),
  costo_fuente text NOT NULL CHECK (costo_fuente IN (
    'PROMEDIO_FIFO','COSTO_REFERENCIA','ULTIMO_LOTE','SIN_COSTO','FIFO'
  )),
  motivo text,
  creado_por uuid NOT NULL REFERENCES public.usuarios(id) ON DELETE RESTRICT,
  creado_en timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inventario_auditoria_ajustes_lote_unico
    UNIQUE (auditoria_id, linea_id, lote_id)
);

CREATE INDEX IF NOT EXISTS idx_inventario_auditoria_ajustes_auditoria
  ON public.inventario_auditoria_ajustes(auditoria_id, creado_en, id);

ALTER TABLE public.inventario_auditoria_ajustes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.inventario_auditoria_ajustes FROM PUBLIC, anon, authenticated;

-- Keep the existing inventory-audit listing RPC signature unchanged for compatibility.

CREATE OR REPLACE FUNCTION public.inventario_auditoria_aplicar(p_auditoria_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_auditoria public.inventario_auditorias%ROWTYPE;
  v_almacen public.almacenes%ROWTYPE;
  v_linea record;
  v_lote record;
  v_lote_total numeric;
  v_restante numeric;
  v_tomar numeric;
  v_objetivo numeric;
  v_faltante numeric;
  v_costo numeric;
  v_costo_fuente text;
  v_lote_nuevo uuid;
  v_productos_ajustados integer := 0;
  v_lotes_ajustados integer := 0;
  v_ahora timestamptz;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Sesión no autenticada' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_auditoria
  FROM public.inventario_auditorias
  WHERE id = p_auditoria_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'La auditoría no existe.';
  END IF;

  IF v_auditoria.creado_por <> v_uid
    AND NOT public.bc_actor_is_admin()
    AND NOT public.tiene_permiso('auditoria','editar_any') THEN
    RAISE EXCEPTION 'Solo quien inició el conteo o un responsable autorizado puede aplicar el stock.'
      USING ERRCODE = '42501';
  END IF;

  -- The audit row lock also makes a repeated click idempotent, after authorization.
  IF v_auditoria.stock_aplicado_en IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', true,
      'ya_aplicado', true,
      'auditoria_id', p_auditoria_id,
      'stock_aplicado_en', v_auditoria.stock_aplicado_en
    );
  END IF;

  IF v_auditoria.estado <> 'COMPLETADA_CON_DIFERENCIAS' THEN
    RAISE EXCEPTION 'Solo se puede aplicar una auditoría finalizada con diferencias.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.inventario_auditoria_lineas l
    WHERE l.auditoria_id = p_auditoria_id
      AND (
        l.cantidad_fisica IS NULL
        OR l.cantidad_fisica < 0
        OR (
          l.cantidad_fisica IS DISTINCT FROM l.cantidad_sistema
          AND coalesce(btrim(l.motivo),'') = ''
        )
      )
  ) THEN
    RAISE EXCEPTION 'La auditoría tiene productos sin contar o diferencias sin motivo.';
  END IF;

  -- Lock FIFO lots first, in a stable order. NOWAIT avoids deadlocks with
  -- active sales/transfers that already hold a lot; the user can retry.
  PERFORM lc.id
  FROM public.lotes_compra lc
  JOIN public.inventario_auditoria_lineas l
    ON l.producto_id = lc.producto_id
  WHERE l.auditoria_id = p_auditoria_id
    AND lc.almacen_id = v_auditoria.almacen_id
    AND lc.cantidad_restante > 0
  ORDER BY lc.producto_id, lc.fecha_compra, lc.id
  FOR UPDATE OF lc NOWAIT;

  -- Serialize against stock writers and a new audit opening. Acquiring this
  -- lock after FIFO lots matches the stock-operation lock order.
  SELECT * INTO v_almacen
  FROM public.almacenes
  WHERE id = v_auditoria.almacen_id
  FOR UPDATE NOWAIT;

  IF NOT FOUND OR v_almacen.activo IS NOT TRUE OR v_almacen.tipo <> 'almacenamiento' THEN
    RAISE EXCEPTION 'El almacén ya no está disponible para aplicar esta auditoría.';
  END IF;

  IF v_almacen.auditoria_inventario_activa_id IS NOT NULL THEN
    RAISE EXCEPTION 'Hay otro conteo físico abierto en este almacén. Ciérralo antes de aplicar el ajuste.';
  END IF;

  -- New active products were not part of the snapshot and therefore were not counted.
  IF EXISTS (
    SELECT 1
    FROM public.productos p
    WHERE p.activo = true
      AND p.archivado_at IS NULL
      AND (coalesce(p.inventario_mixto,false) = false OR p.producto_padre_id IS NOT NULL)
      AND NOT EXISTS (
        SELECT 1
        FROM public.inventario_auditoria_lineas l
        WHERE l.auditoria_id = p_auditoria_id
          AND l.producto_id = p.id
      )
  ) THEN
    RAISE EXCEPTION 'El catálogo cambió después de este conteo. Hay productos nuevos sin contar; inicia una auditoría nueva.';
  END IF;

  PERFORM s.id
  FROM public.stock s
  JOIN public.inventario_auditoria_lineas l
    ON l.producto_id = s.producto_id
  WHERE l.auditoria_id = p_auditoria_id
    AND s.almacen_id = v_auditoria.almacen_id
  ORDER BY s.producto_id
  FOR UPDATE OF s NOWAIT;

  -- Never overwrite sales, purchases or transfers made after the snapshot.
  IF EXISTS (
    SELECT 1
    FROM public.inventario_auditoria_lineas l
    LEFT JOIN public.stock s
      ON s.producto_id = l.producto_id
     AND s.almacen_id = v_auditoria.almacen_id
    WHERE l.auditoria_id = p_auditoria_id
      AND coalesce(s.cantidad,0) IS DISTINCT FROM l.cantidad_sistema
  ) THEN
    RAISE EXCEPTION 'El stock cambió después de este conteo. No se aplicó ningún ajuste; realiza una nueva auditoría para no sobrescribir movimientos posteriores.';
  END IF;

  FOR v_linea IN
    SELECT l.id, l.producto_id, l.producto_nombre, l.cantidad_sistema,
           l.cantidad_fisica, l.motivo
    FROM public.inventario_auditoria_lineas l
    WHERE l.auditoria_id = p_auditoria_id
      AND l.cantidad_fisica IS DISTINCT FROM l.cantidad_sistema
    ORDER BY l.producto_id
  LOOP
    v_objetivo := v_linea.cantidad_fisica;

    SELECT coalesce(sum(lc.cantidad_restante),0)
    INTO v_lote_total
    FROM public.lotes_compra lc
    WHERE lc.producto_id = v_linea.producto_id
      AND lc.almacen_id = v_auditoria.almacen_id;

    IF v_lote_total > v_objetivo THEN
      -- Reduce existing lots using FIFO until their total equals the physical count.
      v_restante := v_lote_total - v_objetivo;

      FOR v_lote IN
        SELECT lc.id, lc.cantidad_restante, lc.costo_unitario
        FROM public.lotes_compra lc
        WHERE lc.producto_id = v_linea.producto_id
          AND lc.almacen_id = v_auditoria.almacen_id
          AND lc.cantidad_restante > 0
        ORDER BY lc.fecha_compra, lc.id
        FOR UPDATE OF lc
      LOOP
        EXIT WHEN v_restante <= 0;
        v_tomar := least(v_restante, v_lote.cantidad_restante);

        UPDATE public.lotes_compra
        SET cantidad_restante = cantidad_restante - v_tomar
        WHERE id = v_lote.id;

        INSERT INTO public.inventario_auditoria_ajustes(
          auditoria_id, linea_id, producto_id, almacen_id, lote_id,
          tipo, cambio_cantidad, costo_unitario, costo_fuente, motivo, creado_por
        )
        VALUES (
          p_auditoria_id, v_linea.id, v_linea.producto_id, v_auditoria.almacen_id,
          v_lote.id, 'SALIDA', -v_tomar, v_lote.costo_unitario,
          'FIFO', v_linea.motivo, v_uid
        );

        v_restante := v_restante - v_tomar;
        v_lotes_ajustados := v_lotes_ajustados + 1;
      END LOOP;

      IF v_restante > 0.0000001 THEN
        RAISE EXCEPTION 'No se pudo reconciliar el FIFO de %.', v_linea.producto_nombre;
      END IF;

    ELSIF v_lote_total < v_objetivo THEN
      -- Positive corrections need a FIFO lot so future sales remain costable.
      v_faltante := v_objetivo - v_lote_total;

      IF v_lote_total > 0 THEN
        SELECT sum(lc.cantidad_restante * lc.costo_unitario) /
               nullif(sum(lc.cantidad_restante),0)
        INTO v_costo
        FROM public.lotes_compra lc
        WHERE lc.producto_id = v_linea.producto_id
          AND lc.almacen_id = v_auditoria.almacen_id
          AND lc.cantidad_restante > 0;
        v_costo_fuente := 'PROMEDIO_FIFO';
      ELSE
        SELECT p.costo_unitario_referencia
        INTO v_costo
        FROM public.productos p
        WHERE p.id = v_linea.producto_id;

        IF v_costo IS NOT NULL THEN
          v_costo_fuente := 'COSTO_REFERENCIA';
        ELSE
          SELECT lc.costo_unitario
          INTO v_costo
          FROM public.lotes_compra lc
          WHERE lc.producto_id = v_linea.producto_id
            AND lc.almacen_id = v_auditoria.almacen_id
          ORDER BY lc.fecha_compra DESC, lc.id DESC
          LIMIT 1;

          IF v_costo IS NOT NULL THEN
            v_costo_fuente := 'ULTIMO_LOTE';
          ELSE
            v_costo := 0;
            v_costo_fuente := 'SIN_COSTO';
          END IF;
        END IF;
      END IF;

      INSERT INTO public.lotes_compra(
        producto_id, almacen_id, cantidad_inicial, cantidad_restante,
        costo_unitario, fecha_compra, origen, usuario_id, compra_id
      )
      VALUES (
        v_linea.producto_id, v_auditoria.almacen_id, v_faltante, v_faltante,
        coalesce(v_costo,0), now(), 'ajuste_auditoria', v_uid, NULL
      )
      RETURNING id INTO v_lote_nuevo;

      INSERT INTO public.inventario_auditoria_ajustes(
        auditoria_id, linea_id, producto_id, almacen_id, lote_id,
        tipo, cambio_cantidad, costo_unitario, costo_fuente, motivo, creado_por
      )
      VALUES (
        p_auditoria_id, v_linea.id, v_linea.producto_id, v_auditoria.almacen_id,
        v_lote_nuevo, 'ENTRADA', v_faltante, coalesce(v_costo,0),
        v_costo_fuente, v_linea.motivo, v_uid
      );

      v_lotes_ajustados := v_lotes_ajustados + 1;
    END IF;

    -- Set stock to the confirmed physical quantity, not merely add a delta.
    -- The scoped flag is the existing production bypass for stock-minimum checks.
    PERFORM set_config('app.bc_purchase_stock_write','on',true);
    INSERT INTO public.stock(producto_id, almacen_id, cantidad, minimo)
    VALUES (v_linea.producto_id, v_auditoria.almacen_id, v_objetivo, 0)
    ON CONFLICT (producto_id, almacen_id)
    DO UPDATE SET
      cantidad = EXCLUDED.cantidad,
      updated_at = now();
    PERFORM set_config('app.bc_purchase_stock_write','off',true);

    v_productos_ajustados := v_productos_ajustados + 1;
  END LOOP;

  v_ahora := now();
  UPDATE public.inventario_auditorias
  SET stock_aplicado_en = v_ahora,
      stock_aplicado_por = v_uid
  WHERE id = p_auditoria_id;

  RETURN jsonb_build_object(
    'ok', true,
    'ya_aplicado', false,
    'auditoria_id', p_auditoria_id,
    'productos_ajustados', v_productos_ajustados,
    'lotes_ajustados', v_lotes_ajustados,
    'stock_aplicado_en', v_ahora
  );
EXCEPTION
  WHEN lock_not_available THEN
    RAISE EXCEPTION 'Hay movimientos de inventario en curso. No se modificó el stock; vuelve a intentarlo cuando terminen.'
      USING ERRCODE = '55P03';
END;
$function$;

CREATE OR REPLACE FUNCTION public.inventario_auditoria_aplicacion_estado(p_auditoria_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT (
    public.bc_actor_is_admin()
    OR public.tiene_permiso('auditoria','ver')
    OR public.tiene_permiso('auditoria','crear')
    OR public.tiene_permiso('auditoria','editar_any')
  ) THEN
    RAISE EXCEPTION 'Sin permiso para consultar el estado de aplicación de esta auditoría'
      USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'creado_por', a.creado_por,
    'stock_aplicado_en', a.stock_aplicado_en
  )
  INTO v_result
  FROM public.inventario_auditorias a
  WHERE a.id = p_auditoria_id;

  IF v_result IS NULL THEN
    RAISE EXCEPTION 'La auditoría no existe.';
  END IF;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.inventario_auditoria_ajustes_detalle(p_auditoria_id uuid)
RETURNS TABLE(
  producto text,
  tipo text,
  cambio_cantidad numeric,
  costo_unitario numeric,
  costo_fuente text,
  lote_id uuid,
  fecha_lote timestamptz,
  motivo text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT (
    public.bc_actor_is_admin()
    OR public.tiene_permiso('auditoria','ver')
    OR public.tiene_permiso('auditoria','crear')
    OR public.tiene_permiso('auditoria','editar_any')
  ) THEN
    RAISE EXCEPTION 'Sin permiso para consultar los ajustes de inventario'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    l.producto_nombre,
    aj.tipo,
    aj.cambio_cantidad,
    aj.costo_unitario,
    aj.costo_fuente,
    aj.lote_id,
    lc.fecha_compra,
    aj.motivo
  FROM public.inventario_auditoria_ajustes aj
  JOIN public.inventario_auditoria_lineas l ON l.id = aj.linea_id
  JOIN public.lotes_compra lc ON lc.id = aj.lote_id
  WHERE aj.auditoria_id = p_auditoria_id
  ORDER BY lower(l.producto_nombre), aj.creado_en, aj.id;
END;
$function$;

REVOKE ALL ON FUNCTION public.inventario_auditoria_aplicar(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.inventario_auditoria_aplicacion_estado(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.inventario_auditoria_ajustes_detalle(uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.inventario_auditoria_aplicar(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.inventario_auditoria_aplicacion_estado(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.inventario_auditoria_ajustes_detalle(uuid) TO authenticated;

COMMENT ON TABLE public.inventario_auditoria_ajustes IS
  'Trazabilidad inmutable de cada lote FIFO tocado al aplicar una auditoría física.';

COMMENT ON COLUMN public.inventario_auditorias.stock_aplicado_en IS
  'Instante en que las cantidades físicas confirmadas se aplicaron al stock y a los lotes FIFO.';

NOTIFY pgrst, 'reload schema';

COMMIT;

[executed on device: RobVG (7fc1d67d-0831-4090-bf04-864439b0447e)]