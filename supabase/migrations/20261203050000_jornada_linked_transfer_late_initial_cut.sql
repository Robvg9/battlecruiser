BEGIN;

-- A linked transfer line is authoritative evidence for this Jornada even when
-- its initial inventory was recorded late. The exception is exact-line only:
-- unlinked lines in the same grouped transfer remain outside the Jornada.
-- Keep period/end-date checks and the other-session allocation guard intact.

DO $patch_linked_opening$
DECLARE
  v_product_set text := pg_get_functiondef(
    'public.bc7_jornada_productos_corte(uuid,text)'::regprocedure
  );
  v_operational_balance text := pg_get_functiondef(
    'public.bc7_jornada_saldos_operativos(uuid)'::regprocedure
  );
  v_settlement text := pg_get_functiondef(
    'public.bc7_liquidacion_inventario_jornada(uuid)'::regprocedure
  );

  v_old_product_set text := $old$
      WHERE t.almacen_destino_id=v_s.almacen_id AND lower(t.estado)='completada'
        AND t.fecha>v_start_at
        AND NOT EXISTS (
$old$;
  v_new_product_set text := $new$
      WHERE t.almacen_destino_id=v_s.almacen_id AND lower(t.estado)='completada'
        AND (
          t.fecha>v_start_at
          OR EXISTS (
            SELECT 1
            FROM public.turno_jornada_entradas_vinculadas linked_start
            JOIN public.turno_jornada_entradas_lineas_vinculadas linked_start_line
              ON linked_start_line.entrada_vinculada_id=linked_start.id
            WHERE linked_start.turno_sesion_id=v_s.id
              AND linked_start.transferencia_id=t.id
              AND linked_start_line.transferencia_linea_id=tl.id
          )
        )
        AND NOT EXISTS (
$new$;

  v_old_balance text := $old$
    WHERE t.almacen_destino_id = v_session.almacen_id
      AND LOWER(t.estado) = 'completada'
      AND t.fecha > v_start_at
      AND t.fecha <= v_end_at
      AND (
$old$;
  v_new_balance text := $new$
    WHERE t.almacen_destino_id = v_session.almacen_id
      AND LOWER(t.estado) = 'completada'
      AND (
        t.fecha > v_start_at
        OR EXISTS (
          SELECT 1
          FROM public.turno_jornada_entradas_vinculadas linked_start
          JOIN public.turno_jornada_entradas_lineas_vinculadas linked_start_line
            ON linked_start_line.entrada_vinculada_id=linked_start.id
          WHERE linked_start.turno_sesion_id=p_turno_sesion_id
            AND linked_start.transferencia_id=t.id
            AND linked_start_line.transferencia_linea_id=tl.id
        )
      )
      AND t.fecha <= v_end_at
      AND (
$new$;

  v_old_settlement text := $old$
    WHERE t.almacen_destino_id=v_s.almacen_id AND lower(t.estado)='completada'
      AND t.fecha>v_start_at
      AND NOT EXISTS (
$old$;
  v_new_settlement text := $new$
    WHERE t.almacen_destino_id=v_s.almacen_id AND lower(t.estado)='completada'
      AND (
        t.fecha>v_start_at
        OR EXISTS (
          SELECT 1
          FROM public.turno_jornada_entradas_vinculadas linked_start
          JOIN public.turno_jornada_entradas_lineas_vinculadas linked_start_line
            ON linked_start_line.entrada_vinculada_id=linked_start.id
          WHERE linked_start.turno_sesion_id=v_s.id
            AND linked_start.transferencia_id=t.id
            AND linked_start_line.transferencia_linea_id=tl.id
        )
      )
      AND NOT EXISTS (
$new$;
BEGIN
  IF position(v_new_product_set IN v_product_set)=0 THEN
    IF position(v_old_product_set IN v_product_set)=0 THEN
      RAISE EXCEPTION 'Linked-opening patch: product-set transfer boundary not found; aborting.';
    END IF;
    v_product_set:=replace(v_product_set,v_old_product_set,v_new_product_set);
    EXECUTE v_product_set;
  END IF;

  IF position(v_new_balance IN v_operational_balance)=0 THEN
    IF position(v_old_balance IN v_operational_balance)=0 THEN
      RAISE EXCEPTION 'Linked-opening patch: operational-balance transfer boundary not found; aborting.';
    END IF;
    v_operational_balance:=replace(v_operational_balance,v_old_balance,v_new_balance);
    EXECUTE v_operational_balance;
  END IF;

  IF position(v_new_settlement IN v_settlement)=0 THEN
    IF position(v_old_settlement IN v_settlement)=0 THEN
      RAISE EXCEPTION 'Linked-opening patch: settlement transfer boundary not found; aborting.';
    END IF;
    v_settlement:=replace(v_settlement,v_old_settlement,v_new_settlement);
    EXECUTE v_settlement;
  END IF;
END
$patch_linked_opening$;

COMMIT;
