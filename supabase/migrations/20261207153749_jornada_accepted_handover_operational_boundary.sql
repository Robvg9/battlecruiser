-- Align the inventory movement window with a confirmed accepted handover; preserve exact-line attribution and other-session guards.
DO $patch$
DECLARE
  signature text;
  definition text;
  old_clause constant text := 'AND source_cut.corte_sucesora_origen_id=v_initial.id';
  new_clause constant text := $new$
AND (
  source_cut.corte_sucesora_origen_id=v_initial.id
  OR (
    source_cut.corte_sucesora_origen_id IS NULL
    AND source_session.corte_operativo_at IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.turno_jornada_inventario_entregas handover
      JOIN public.turno_jornada_inventario_recepciones receipt
        ON receipt.entrega_id=handover.id AND receipt.estado='ACEPTADA'
      JOIN public.turno_sesiones destination
        ON destination.id=handover.destino_sesion_id
      WHERE handover.origen_corte_id=source_cut.id
        AND handover.origen_sesion_id=source_session.id
        AND handover.destino_sesion_id=v_initial.turno_sesion_id
        AND handover.estado='ACEPTADA'
        AND handover.almacen_id=source_session.almacen_id
        AND destination.almacen_id=source_session.almacen_id
        AND destination.fecha>source_session.fecha
        AND source_session.corte_operativo_at<=v_initial.confirmado_en
    )
  )
)
$new$;
BEGIN
  FOREACH signature IN ARRAY ARRAY[
    'public.bc7_jornada_productos_corte(uuid,text)',
    'public.bc7_jornada_saldos_operativos(uuid)',
    'public.bc7_liquidacion_inventario_jornada(uuid)'
  ] LOOP
    definition := pg_get_functiondef(signature::regprocedure);
    IF position(new_clause IN definition)>0 THEN CONTINUE; END IF;
    IF (length(definition)-length(replace(definition,old_clause,'')))<>length(old_clause) THEN
      RAISE EXCEPTION 'Unexpected boundary in %, aborting',signature;
    END IF;
    EXECUTE replace(definition,old_clause,new_clause);
  END LOOP;
END
$patch$;;
