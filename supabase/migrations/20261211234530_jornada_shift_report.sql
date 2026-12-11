BEGIN;

-- Read-only, atomic shift report. Same transfer attribution rules as the current
-- inventory settlement (including explicit line-level overrides and exclusions).
CREATE OR REPLACE FUNCTION public.bc7_reporte_turno_jornada(p_turno_sesion_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public','pg_temp'
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_p public.turno_jornada_programacion;
  v_turno public.turnos;
  v_initial public.turno_jornada_inventario_cortes;
  v_final public.turno_jornada_inventario_cortes;
  v_retroactive boolean;
  v_start_at timestamptz;
  v_end_at timestamptz;
  v_check jsonb;
  v_cash jsonb;
  v_finance jsonb;
  v_entries jsonb;
  v_inventory jsonb;
  v_worker text;
  v_warehouse text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Debes iniciar sesión.' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_s FROM public.turno_sesiones WHERE id=p_turno_sesion_id;
  IF NOT FOUND OR v_s.bloque<>'JORNADA' OR v_s.jornada_programacion_id IS NULL THEN
    RAISE EXCEPTION 'Jornada no encontrada.' USING ERRCODE='23503';
  END IF;
  SELECT * INTO v_p FROM public.turno_jornada_programacion WHERE id=v_s.jornada_programacion_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Programación no encontrada.' USING ERRCODE='23503'; END IF;
  IF NOT public.bc_actor_is_admin() AND (
    NOT public.tiene_permiso('turnos','ver') OR v_p.responsable_id IS DISTINCT FROM auth.uid()
    OR NOT EXISTS(SELECT 1 FROM public.turno_asignaciones a
      WHERE a.turno_sesion_id=v_s.id AND a.usuario_id=auth.uid() AND a.retirado_at IS NULL)
  ) THEN RAISE EXCEPTION 'Solo la responsable asignada o ADMIN puede generar el reporte.' USING ERRCODE='42501'; END IF;
  SELECT a.nombre INTO v_warehouse FROM public.almacenes a WHERE a.id=v_s.almacen_id AND a.tipo='minorista';
  IF NOT FOUND OR v_s.estado NOT IN ('EN_CURSO','CERRADA_OPERATIVAMENTE','COMPLETADA') THEN
    RAISE EXCEPTION 'El reporte requiere una Jornada minorista con captura completa.' USING ERRCODE='23514';
  END IF;
  v_check:=public.bc7_estado_confirmaciones_jornada(v_s.id);
  IF EXISTS(SELECT 1 FROM unnest(ARRAY['declaracion_dinero','gastos','reinversiones','bajas','inventario_final']) AS step(key)
    WHERE (v_check->step.key->>'completado') IS DISTINCT FROM 'true') THEN
    RAISE EXCEPTION 'Completa los cinco pasos antes de generar el reporte.' USING ERRCODE='23514';
  END IF;
  SELECT u.nombre INTO v_worker FROM public.usuarios u WHERE u.id=v_p.responsable_id;
  SELECT * INTO v_turno FROM public.turnos WHERE id=v_s.turno_id;
  SELECT * INTO v_initial FROM public.turno_jornada_inventario_cortes
    WHERE turno_sesion_id=v_s.id AND tipo='INICIAL' AND estado='CONFIRMADO';
  SELECT * INTO v_final FROM public.turno_jornada_inventario_cortes
    WHERE turno_sesion_id=v_s.id AND tipo='FINAL' AND estado='CONFIRMADO';
  v_retroactive:=coalesce(v_s.apertura_retroactiva,false);
  v_start_at:=CASE
    WHEN v_retroactive AND v_initial.origen_corte_id IS NOT NULL THEN coalesce(
      (
        SELECT coalesce(
          source_session.corte_operativo_at,
          (
            SELECT max(source_tramo.fin_at)
            FROM public.turno_tramos source_tramo
            WHERE source_tramo.turno_sesion_id=source_session.id
              AND source_tramo.fin_at IS NOT NULL
          ),
          source_cut.confirmado_en
        )
        FROM public.turno_jornada_inventario_cortes source_cut
        JOIN public.turno_sesiones source_session
          ON source_session.id=source_cut.turno_sesion_id
        WHERE source_cut.id=v_initial.origen_corte_id
          AND source_cut.tipo='FINAL'
          AND source_cut.estado='CONFIRMADO'
          AND source_cut.corte_sucesora_origen_id=v_initial.id
      ),
      v_initial.confirmado_en,v_initial.creado_en,v_turno.apertura_real
    )
    ELSE coalesce(v_initial.confirmado_en,v_initial.creado_en,v_turno.apertura_real)
  END;
  v_end_at:=CASE
    WHEN v_s.estado='CERRADA_OPERATIVAMENTE' AND v_s.corte_operativo_at IS NOT NULL
      THEN v_s.corte_operativo_at
    ELSE coalesce(v_final.confirmado_en,v_final.creado_en,now())
  END;
  IF v_initial.id IS NULL OR v_final.id IS NULL OR v_start_at IS NULL OR v_end_at IS NULL THEN
    RAISE EXCEPTION 'No se confirmaron los límites de inventario del turno.' USING ERRCODE='23514';
  END IF;
  v_cash:=public.bc7_entregas_diarias_jornada(v_s.id);
  v_finance:=public.bc7_finanzas_jornada(v_s.id);

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'transferencia_id',t.id,'linea_id',tl.id,'fecha',t.fecha,
    'origen',ao.nombre,'destino',ad.nombre,'producto',p.nombre,
    'cantidad',tl.cantidad,'creado_nombre',u.nombre
  ) ORDER BY t.fecha,t.id,p.nombre,tl.id),'[]'::jsonb) INTO v_entries
  FROM public.transferencias t
  JOIN public.transferencias_lineas tl ON tl.transferencia_id=t.id
  JOIN public.productos p ON p.id=tl.producto_id
  JOIN public.almacenes ao ON ao.id=t.almacen_origen_id
  JOIN public.almacenes ad ON ad.id=t.almacen_destino_id
  LEFT JOIN public.usuarios u ON u.id=t.creado_por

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
        SELECT 1
        FROM public.turno_jornada_entradas_lineas_vinculadas allocated_line
        JOIN public.turno_jornada_entradas_vinculadas allocated_link
          ON allocated_link.id=allocated_line.entrada_vinculada_id
        WHERE allocated_line.transferencia_linea_id=tl.id
          AND allocated_link.turno_sesion_id<>v_s.id
      )
      AND (
        t.fecha<=v_end_at
        OR EXISTS (
          SELECT 1
          FROM public.turno_jornada_entradas_vinculadas linked_override
          JOIN public.turno_jornada_entradas_lineas_vinculadas linked_line
            ON linked_line.entrada_vinculada_id=linked_override.id
          WHERE linked_override.turno_sesion_id=v_s.id
            AND linked_override.transferencia_id=t.id
            AND linked_line.transferencia_linea_id=tl.id
        )
      )
      AND (NOT v_retroactive
        OR (t.fecha AT TIME ZONE coalesce(nullif(v_p.zona_horaria,''),'America/Havana'))::date BETWEEN v_p.fecha AND coalesce(v_p.fecha_fin,v_p.fecha)
        OR EXISTS(
          SELECT 1
          FROM public.turno_jornada_entradas_vinculadas linked
          JOIN public.turno_jornada_entradas_lineas_vinculadas linked_line
            ON linked_line.entrada_vinculada_id=linked.id
          WHERE linked.turno_sesion_id=v_s.id
            AND linked.transferencia_id=t.id
            AND linked_line.transferencia_linea_id=tl.id
        ));

  -- The immutable physical count is reported as captured, including zero lines.
  -- Corrections remain distinguishable; no zero is fabricated for omitted products.
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'producto',p.nombre,'producto_id',l.producto_id,'cantidad',l.cantidad_contada,
    'cantidad_corregida',c.cantidad_corregida
  ) ORDER BY p.nombre,p.id),'[]'::jsonb) INTO v_inventory
  FROM public.turno_jornada_inventario_lineas l
  JOIN public.productos p ON p.id=l.producto_id
  LEFT JOIN public.turno_jornada_inventario_correcciones c
    ON c.turno_sesion_id=v_s.id AND c.tipo='FINAL' AND c.producto_id=l.producto_id AND c.vigente
  WHERE l.corte_id=v_final.id;

  RETURN jsonb_build_object(
    'sesion_id',v_s.id,'responsable',v_worker,'almacen',v_warehouse,
    'fecha_inicio',v_p.fecha,'fecha_fin',coalesce(v_p.fecha_fin,v_p.fecha),
    'checklist',v_check,
    'efectivo',coalesce((SELECT jsonb_agg(e.value ORDER BY e.value->>'fecha',e.value->>'creado_en')
      FROM jsonb_array_elements(v_cash->'entregas') e(value)
      WHERE (e.value->>'fecha')::date BETWEEN v_p.fecha AND coalesce(v_p.fecha_fin,v_p.fecha)),'[]'::jsonb),
    'entradas',v_entries,'reinversiones',v_finance->'reinversiones','gastos',v_finance->'gastos',
    'bajas',coalesce((SELECT jsonb_agg(b.value||jsonb_build_object('tipo','baja')) FROM jsonb_array_elements(v_finance->'bajas') b(value)),'[]'::jsonb)
      ||coalesce((SELECT jsonb_agg(m.value||jsonb_build_object('tipo','merma')) FROM jsonb_array_elements(v_finance->'mermas') m(value)),'[]'::jsonb),
    'inventario_final',v_inventory
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.bc7_reporte_turno_jornada(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_reporte_turno_jornada(uuid) TO authenticated;
COMMIT;
