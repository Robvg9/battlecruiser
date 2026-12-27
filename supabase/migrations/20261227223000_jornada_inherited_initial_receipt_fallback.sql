BEGIN;

-- A successor created before the physical-receipt gate can already have an
-- immutable automatic INITIAL inherited from the predecessor FINAL. Recognize
-- that exact auditable relationship when the predecessor is operationally
-- closed, while preserving the requirement for a confirmed source FINAL.
-- This does not accept a receipt, update stock, or alter historical cuts.
DO $patch$
DECLARE
  v_definition text;
  v_old_current text := $old_current$
     OR (v_old.estado<>'COMPLETADA' AND NOT (
      v_old.estado='CERRADA_OPERATIVAMENTE' AND v_old.corte_operativo_at IS NOT NULL
      AND v_new.inicial_diferido_de IS NOT DISTINCT FROM v_old.id
      AND v_new.almacen_id=v_old.almacen_id)) THEN
$old_current$;
  v_old_legacy text := $old_legacy$
     OR v_old.estado<>'COMPLETADA' THEN
$old_legacy$;
  v_new_condition text := $new_condition$
     OR (v_old.estado<>'COMPLETADA' AND NOT (
       v_old.estado='CERRADA_OPERATIVAMENTE'
       AND v_old.corte_operativo_at IS NOT NULL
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
       AND v_new.almacen_id=v_old.almacen_id
     )) THEN
$new_condition$;
BEGIN
  SELECT pg_get_functiondef(
    'public._bc7_rectificar_final_anterior_desde_recepcion(uuid,uuid,uuid)'::regprocedure
  ) INTO v_definition;

  IF position(v_old_current IN v_definition) > 0 THEN
    IF length(v_definition) - length(replace(v_definition,v_old_current,'')) <> length(v_old_current) THEN
      RAISE EXCEPTION 'Duplicate current predecessor receipt boundary; migration stopped safely.';
    END IF;
    v_definition:=replace(v_definition,v_old_current,v_new_condition);
  ELSIF position(v_old_legacy IN v_definition) > 0 THEN
    IF length(v_definition) - length(replace(v_definition,v_old_legacy,'')) <> length(v_old_legacy) THEN
      RAISE EXCEPTION 'Duplicate legacy predecessor receipt boundary; migration stopped safely.';
    END IF;
    v_definition:=replace(v_definition,v_old_legacy,v_new_condition);
  ELSE
    RAISE EXCEPTION 'Unexpected predecessor receipt boundary; migration stopped safely.';
  END IF;

  EXECUTE v_definition;
END
$patch$;

COMMENT ON FUNCTION public._bc7_rectificar_final_anterior_desde_recepcion(uuid,uuid,uuid) IS
  'Requires a confirmed predecessor FINAL and same-store successor; recognizes an explicit delayed-predecessor marker or a legacy confirmed INITIAL that records that exact FINAL as origin and has an inherited timestamp. Never edits historical stock or bypasses physical receipt.';

COMMIT;
