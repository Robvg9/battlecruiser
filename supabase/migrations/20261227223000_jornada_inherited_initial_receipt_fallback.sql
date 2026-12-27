BEGIN;

-- A successor created before the physical-receipt gate can already have an
-- immutable automatic INITIAL inherited from the predecessor FINAL. The
-- physical-receipt workflow must recognize that exact, auditable relationship
-- when the predecessor is operationally closed (not marked COMPLETADA).
-- This does not accept the receipt or write stock; it only permits the receipt
-- RPC to finish its existing validation and physical-receipt workflow.
DO $patch$
DECLARE
  v_definition text;
  v_old text := $old$
      AND v_new.inicial_diferido_de IS NOT DISTINCT FROM v_old.id
      AND v_new.almacen_id=v_old.almacen_id)) THEN
$old$;
  v_new text := $new$
      AND (
        v_new.inicial_diferido_de IS NOT DISTINCT FROM v_old.id
        OR EXISTS (
          SELECT 1
          FROM public.turno_jornada_inventario_cortes inherited_initial
          WHERE inherited_initial.turno_sesion_id = v_new.id
            AND inherited_initial.tipo = 'INICIAL'
            AND inherited_initial.estado = 'CONFIRMADO'
            AND inherited_initial.origen_corte_id = v_source.id
            AND inherited_initial.inicio_heredado_at IS NOT NULL
        )
      )
      AND v_new.almacen_id=v_old.almacen_id)) THEN
$new$;
BEGIN
  SELECT pg_get_functiondef(
    'public._bc7_rectificar_final_anterior_desde_recepcion(uuid,uuid,uuid)'::regprocedure
  ) INTO v_definition;

  IF position(v_old IN v_definition) = 0
     OR length(v_definition) - length(replace(v_definition, v_old, '')) <> length(v_old) THEN
    RAISE EXCEPTION 'Unexpected predecessor receipt boundary; migration stopped safely.';
  END IF;

  EXECUTE replace(v_definition, v_old, v_new);
END
$patch$;

COMMENT ON FUNCTION public._bc7_rectificar_final_anterior_desde_recepcion(uuid,uuid,uuid) IS
  'Requires a confirmed predecessor FINAL and same-store successor; also recognizes a legacy confirmed INITIAL only when it records that exact FINAL as origin and has an inherited timestamp. Never edits historical stock or bypasses physical receipt.';

COMMIT;
