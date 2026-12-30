-- Durable record of administrator-approved corrections to mistaken whole-transfer
-- attribution. Transfer, transfer lines, stock and physical receipts are never deleted.
CREATE TABLE IF NOT EXISTS private.bc7_jornada_transfer_exclusions(
 transferencia_id uuid NOT NULL, sesion_anterior_id uuid NOT NULL, fecha_operacion timestamptz NOT NULL,
 motivo text NOT NULL, actor_user_id uuid NOT NULL, idempotency_key uuid NOT NULL,
 vinculo_anterior jsonb NOT NULL, lineas_antes jsonb NOT NULL, lineas_total integer NOT NULL CHECK(lineas_total>0),
 creado_en timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(transferencia_id,sesion_anterior_id)
);
REVOKE ALL ON TABLE private.bc7_jornada_transfer_exclusions FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE private.bc7_jornada_transfer_exclusions ENABLE ROW LEVEL SECURITY;
CREATE OR REPLACE FUNCTION private.bc7_guard_excluded_transfer_link()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM private.bc7_jornada_transfer_exclusions x
   WHERE x.transferencia_id=NEW.transferencia_id AND x.sesion_anterior_id=NEW.turno_sesion_id) THEN
  RAISE EXCEPTION 'Transferencia excluida de esta jornada por correccion administrativa auditada; corresponde a una jornada posterior' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION private.bc7_guard_excluded_transfer_link() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS bc7_guard_excluded_transfer_link ON public.turno_jornada_entradas_vinculadas;
CREATE TRIGGER bc7_guard_excluded_transfer_link BEFORE INSERT OR UPDATE OF transferencia_id,turno_sesion_id
 ON public.turno_jornada_entradas_vinculadas FOR EACH ROW EXECUTE FUNCTION private.bc7_guard_excluded_transfer_link();
-- Administrative end-date correction. Only schedule metadata and audit are written.
-- A shortening is denied when activity exists in removed days or attribution is uncertain.
-- Table locks are taken NOWAIT only by the mutating RPC, in deterministic order.
CREATE OR REPLACE FUNCTION private.bc7_admin_fecha_final_preflight(
 p_sesion_id uuid, p_fin_anterior date, p_fin_nuevo date, p_lock boolean, p_exclusiones uuid[]
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE
 v_s public.turno_sesiones;
 v_p public.turno_jornada_programacion;
 v_t public.turnos;
 v_block jsonb := '[]'::jsonb;
 v_specs jsonb := '{
 "turno_jornada_entregas_diarias":["fecha"],
 "ventas":["fecha"],"compras":["fecha"],"lotes_compra":["fecha_compra"],
 "transferencias":["fecha"],"vales_salida":["fecha"],
 "gastos":["creado_en","fecha_revision"],"reinversiones":["fecha","creado_en","fecha_revision"],
 "bajas":["creado_en","fecha_revision"],"bajas_solicitudes":["creado_en","fecha_revision"],
 "mermas":["creado_en","fecha_revision"],"movimientos_caja":["creado_en"],
 "turno_jornada_cambios_precio":["creado_en","confirmado_en"],"turno_jornada_precio_tramos":["creado_en"],"productos_valores_historial":["effective_at"],"turno_jornada_inventario_correcciones":["creado_en"],"turno_jornada_valores_correcciones":["creado_en"]
 }'::jsonb;
 v_special text[] := ARRAY['turnos','turno_sesiones','turno_jornada_programacion','turno_tramos',
 'turno_asignaciones','turno_jornada_eventos','turno_eventos','turno_jornada_reprogramacion_idempotencia',
 'turno_jornada_inventario_cortes','turno_jornada_inventario_entregas','turno_jornada_inventario_recepciones',
 'turno_jornada_confirmaciones','turno_jornada_conteos_caja','turno_declaraciones','bc_nomina_salarios','turno_jornada_entradas_vinculadas','turno_jornada_entradas_lineas_vinculadas','transferencias_lineas','bc7_transfer_receipt_responses','turno_jornada_rectificaciones_inventario_post_cierre'];
 v_required text[] := ARRAY['turnos','turno_sesiones','turno_jornada_programacion','turno_tramos',
 'turno_asignaciones','turno_jornada_eventos','turno_jornada_reprogramacion_idempotencia',
 'turno_jornada_inventario_cortes','turno_jornada_inventario_entregas','turno_jornada_inventario_recepciones',
 'turno_jornada_confirmaciones','turno_jornada_conteos_caja','turno_declaraciones','bc_nomina_salarios','turno_jornada_entradas_vinculadas','turno_jornada_entradas_lineas_vinculadas','transferencias_lineas','bc7_transfer_receipt_responses','turno_jornada_rectificaciones_inventario_post_cierre'];
 v_link_cols text[] := ARRAY['turno_sesion_id','origen_sesion_id','destino_sesion_id','sucesor_sesion_id',
 'sesion_jornada_id','turno_id','origen_turno_id','destino_turno_id','sucesor_turno_id',
 'programacion_id','jornada_programacion_id','turno_tramo_id','tramo_id'];
 v_tables text[];
 v_table text; v_col text; v_kind text; v_dates jsonb; v_primary boolean;
 v_link text; v_wh text; v_dlink text; v_dwh text; v_expr text; v_q text; v_hit boolean;
 v_actor_col text; v_time_col text; v_attribution text; v_oid regclass; v_tramos uuid[]; v_other_s uuid[]; v_other_t uuid[]; v_other_p uuid[]; v_other_tr uuid[]; v_any_link text; v_bad_link text; v_other_arg int;
 v_shrink boolean; v_choices jsonb:='[]'::jsonb; v_selected uuid[]:=coalesce(p_exclusiones,ARRAY[]::uuid[]); v_valid uuid[]:=ARRAY[]::uuid[];
BEGIN
 IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() THEN
   RAISE EXCEPTION 'Solo Administracion puede corregir la fecha final' USING ERRCODE='42501';
 END IF;
 IF p_sesion_id IS NULL OR p_fin_anterior IS NULL OR p_fin_nuevo IS NULL OR p_fin_anterior=p_fin_nuevo THEN
   RAISE EXCEPTION 'Selecciona una fecha final diferente' USING ERRCODE='22023';
 END IF;
 v_shrink := p_fin_nuevo < p_fin_anterior;
 -- Do not silently skip a known business table. An incomplete schema is a hard stop.
 FOR v_table IN SELECT DISTINCT n FROM unnest(v_required || ARRAY(SELECT jsonb_object_keys(v_specs))) n ORDER BY n LOOP
   IF to_regclass(format('public.%I',v_table)) IS NULL THEN
     v_block := v_block || jsonb_build_array('Esquema no verificable: '||v_table);
   END IF;
 END LOOP;
 IF jsonb_array_length(v_block)>0 THEN
   RETURN jsonb_build_object('permitido',false,'bloqueos',v_block);
 END IF;
 -- Discover additional directly linked operational tables; unknown attribution blocks, never guesses.
 SELECT array_agg(DISTINCT q.t ORDER BY q.t) INTO v_tables FROM (
   SELECT unnest(v_required) t UNION SELECT jsonb_object_keys(v_specs)
   UNION SELECT c.relname::text FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   JOIN pg_attribute a ON a.attrelid=c.oid
   WHERE n.nspname='public' AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped
     AND a.attname=ANY(v_link_cols) AND a.atttypid='uuid'::regtype
 ) q;
 IF p_lock THEN
   FOREACH v_table IN ARRAY v_tables LOOP
     EXECUTE format('LOCK TABLE public.%I IN SHARE ROW EXCLUSIVE MODE NOWAIT',v_table);
   END LOOP;
 END IF;
 SELECT * INTO v_s FROM public.turno_sesiones WHERE id=p_sesion_id;
 IF NOT FOUND OR v_s.bloque IS DISTINCT FROM 'JORNADA' OR v_s.jornada_programacion_id IS NULL THEN
   RAISE EXCEPTION 'La sesion no corresponde a una jornada programada';
 END IF;
 SELECT * INTO v_p FROM public.turno_jornada_programacion WHERE id=v_s.jornada_programacion_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Programacion no encontrada'; END IF;
 SELECT * INTO v_t FROM public.turnos WHERE id=v_s.turno_id;
 IF NOT FOUND OR v_t.estado IS DISTINCT FROM 'ABIERTO'
    OR v_t.estado_maestro IS DISTINCT FROM 'EN_CURSO' OR v_t.cierre_real IS NOT NULL
    OR v_p.estado IS DISTINCT FROM 'PROGRAMADA' OR v_p.trabaja IS DISTINCT FROM true
    OR v_p.turno_id IS DISTINCT FROM v_s.turno_id OR v_p.almacen_id IS DISTINCT FROM v_s.almacen_id
    OR v_p.fecha IS DISTINCT FROM v_t.fecha OR v_s.fecha IS DISTINCT FROM v_p.fecha
    OR (SELECT count(*) FROM public.turno_jornada_programacion WHERE turno_id=v_t.id)<>1
    OR (SELECT count(*) FROM public.turno_sesiones WHERE turno_id=v_t.id)<>1
    OR v_t.dias_turno IS DISTINCT FROM (coalesce(v_p.fecha_fin,v_p.fecha)-v_p.fecha+1) THEN
   RAISE EXCEPTION 'Solo jornadas continuas, abiertas y no liquidadas';
 END IF;
 IF coalesce(v_p.fecha_fin,v_p.fecha) IS DISTINCT FROM p_fin_anterior THEN
   RAISE EXCEPTION 'El periodo cambio. Actualiza la jornada';
 END IF;
 IF p_fin_nuevo<v_p.fecha OR p_fin_nuevo-v_p.fecha+1>31 THEN
   RAISE EXCEPTION 'El periodo debe conservar el inicio y tener entre 1 y 31 dias';
 END IF;
 IF v_s.estado NOT IN ('EN_CURSO','CERRADA_OPERATIVAMENTE') OR v_s.cierre_forzado IS DISTINCT FROM false
    OR (v_s.estado='CERRADA_OPERATIVAMENTE' AND v_s.cierre_operativo_origen IS DISTINCT FROM 'AUTO_HORA_FIN') THEN
   v_block := v_block || jsonb_build_array('Cierre manual, forzado o estado no modificable');
 END IF;
 -- Never reopen a closed tranche; if extending a closed period would require a reopen, deny.
 IF NOT v_shrink AND v_s.estado='CERRADA_OPERATIVAMENTE'
    AND (p_fin_nuevo+v_p.hora_fin_prevista) AT TIME ZONE v_p.zona_horaria > clock_timestamp() THEN
   v_block := v_block || jsonb_build_array('Ampliacion futura requeriria reabrir una jornada cerrada');
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.turno_jornada_inventario_cortes
               WHERE turno_sesion_id=v_s.id AND tipo='INICIAL' AND estado='CONFIRMADO') THEN
   v_block := v_block || jsonb_build_array('Falta inventario inicial confirmado');
 END IF;
 IF EXISTS(SELECT 1 FROM public.turno_jornada_inventario_cortes WHERE turno_sesion_id=v_s.id AND tipo<>'INICIAL')
 OR EXISTS(SELECT 1 FROM public.turno_declaraciones WHERE turno_sesion_id=v_s.id)
 OR EXISTS(SELECT 1 FROM public.turno_jornada_conteos_caja WHERE turno_sesion_id=v_s.id)
 OR EXISTS(SELECT 1 FROM public.bc_nomina_salarios WHERE turno_id=v_t.id)
 OR EXISTS(SELECT 1 FROM public.turno_jornada_inventario_entregas WHERE origen_sesion_id=v_s.id)
 OR (NOT v_shrink AND EXISTS(SELECT 1 FROM public.turno_jornada_confirmaciones WHERE turno_sesion_id=v_s.id
      AND (gastos_completado OR reinversiones_completado OR bajas_completado))) THEN
   v_block := v_block || jsonb_build_array('Evidencias de cierre, caja final, nomina, entrega o revision final incompatible con ampliacion');
 END IF;
 IF EXISTS(SELECT 1 FROM public.turno_jornada_programacion q WHERE q.id<>v_p.id
     AND q.trabaja AND q.estado='PROGRAMADA'
     AND (q.almacen_id=v_p.almacen_id OR q.responsable_id=v_p.responsable_id)
     AND q.fecha<=p_fin_nuevo AND coalesce(q.fecha_fin,q.fecha)>=v_p.fecha) THEN
   v_block := v_block || jsonb_build_array('Conflicto con otra jornada del almacen o responsable');
 END IF;
 IF cardinality(v_selected)<> (SELECT count(DISTINCT id) FROM unnest(v_selected) id)
    OR cardinality(v_selected)>100 OR (NOT v_shrink AND cardinality(v_selected)>0) THEN
   RAISE EXCEPTION 'Seleccion de transferencias invalida' USING ERRCODE='22023';
 END IF;
 IF NOT v_shrink AND EXISTS(SELECT 1 FROM private.bc7_jornada_transfer_exclusions x
   WHERE x.sesion_anterior_id=v_s.id AND (x.fecha_operacion AT TIME ZONE v_p.zona_horaria)::date<=p_fin_nuevo) THEN
   v_block:=v_block||jsonb_build_array('La ampliacion incluye una transferencia excluida administrativamente; requiere revision');
 END IF;
 IF v_shrink THEN
   -- Only an incoming, completed whole-transfer auto-link with NO received or
   -- explicitly attributed lines, final physical evidence or rectification is eligible.
   SELECT coalesce(array_agg(t.id),ARRAY[]::uuid[]),coalesce(jsonb_agg(jsonb_build_object(
     'transferencia_id',t.id,'vinculo_id',e.id,'fecha',t.fecha,'fecha_local',to_char(t.fecha AT TIME ZONE v_p.zona_horaria,'YYYY-MM-DD HH24:MI'),'origen',(SELECT a.nombre FROM public.almacenes a WHERE a.id=t.almacen_origen_id),'destino',(SELECT a.nombre FROM public.almacenes a WHERE a.id=t.almacen_destino_id),'lineas',n.lineas,'detalle',n.detalle) ORDER BY t.fecha,t.id),'[]'::jsonb)
   INTO v_valid,v_choices
   FROM public.turno_jornada_entradas_vinculadas e
   JOIN public.transferencias t ON t.id=e.transferencia_id
   CROSS JOIN LATERAL (SELECT count(*)::integer lineas,jsonb_agg(jsonb_build_object('producto',coalesce(pr.nombre,'Producto sin nombre'),'cantidad',l.cantidad) ORDER BY l.id) detalle FROM public.transferencias_lineas l LEFT JOIN public.productos pr ON pr.id=l.producto_id WHERE l.transferencia_id=t.id) n
   WHERE e.turno_sesion_id=v_s.id AND t.almacen_destino_id=v_s.almacen_id
     AND t.almacen_origen_id IS DISTINCT FROM v_s.almacen_id AND lower(t.estado)='completada'
     AND (t.fecha AT TIME ZONE v_p.zona_horaria)::date>p_fin_nuevo
     AND (t.fecha AT TIME ZONE v_p.zona_horaria)::date<=p_fin_anterior AND n.lineas>0
     AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_entradas_vinculadas z WHERE z.transferencia_id=t.id AND z.id<>e.id)
     AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_entradas_lineas_vinculadas ll JOIN public.transferencias_lineas l ON l.id=ll.transferencia_linea_id WHERE l.transferencia_id=t.id)
     AND NOT EXISTS(SELECT 1 FROM public.bc7_transfer_receipt_responses rr WHERE rr.link_id=e.id)
     AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_rectificaciones_inventario_post_cierre q JOIN public.transferencias_lineas l ON l.id=q.transferencia_linea_id WHERE l.transferencia_id=t.id);
   IF NOT v_selected<@v_valid THEN
     v_block:=v_block||jsonb_build_array('Una transferencia seleccionada no cumple las condiciones de correccion; actualiza la revision');
   END IF;
   -- An incoming starting-inventory delivery is safe only if its destination day remains in range
   -- and its receipt is not unresolved or performed during an excluded day.
   IF EXISTS(SELECT 1 FROM public.turno_jornada_inventario_entregas e WHERE e.destino_sesion_id=v_s.id
       AND (e.fecha_destino>p_fin_nuevo OR e.estado IS DISTINCT FROM 'ACEPTADA'
         OR EXISTS(SELECT 1 FROM public.turno_jornada_inventario_recepciones r WHERE r.entrega_id=e.id
           AND (r.recibido_en IS NULL OR (r.recibido_en AT TIME ZONE v_p.zona_horaria)::date>p_fin_nuevo)))) THEN
     v_block := v_block || jsonb_build_array('Recepcion de inventario vinculada o no atribuible con certeza');
   END IF;
   SELECT coalesce(array_agg(id),ARRAY[]::uuid[]) INTO v_tramos FROM public.turno_tramos WHERE turno_sesion_id=v_s.id;
   -- Only verifiable successor links exclude records from the warehouse fallback.
   SELECT coalesce(array_agg(DISTINCT q.id),ARRAY[]::uuid[]),
          coalesce(array_agg(DISTINCT q.turno_id),ARRAY[]::uuid[])
     INTO v_other_p,v_other_t FROM public.turno_jornada_programacion q
     WHERE q.id<>v_p.id AND q.almacen_id=v_p.almacen_id AND q.trabaja
       AND q.estado='PROGRAMADA' AND q.fecha>p_fin_nuevo AND q.fecha<=p_fin_anterior;
   SELECT coalesce(array_agg(id),ARRAY[]::uuid[]) INTO v_other_s FROM public.turno_sesiones
     WHERE jornada_programacion_id=ANY(v_other_p) AND turno_id=ANY(v_other_t) AND almacen_id=v_p.almacen_id;
   SELECT coalesce(array_agg(id),ARRAY[]::uuid[]) INTO v_other_tr FROM public.turno_tramos
     WHERE turno_sesion_id=ANY(v_other_s) AND turno_id=ANY(v_other_t);
   FOREACH v_table IN ARRAY v_tables LOOP
     IF v_table=ANY(v_special) THEN CONTINUE; END IF;
     v_attribution:='false';
     v_oid := to_regclass(format('public.%I',v_table));
     v_link := ''; v_wh := ''; v_any_link:=''; v_bad_link:='';
     FOR v_col IN SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid=v_oid AND a.attnum>0
           AND NOT a.attisdropped AND a.atttypid='uuid'::regtype ORDER BY a.attname LOOP
       v_other_arg:=NULL;
       IF v_col IN ('turno_sesion_id','origen_sesion_id','destino_sesion_id','sucesor_sesion_id','sesion_jornada_id') THEN
         v_link := concat_ws(' OR ',nullif(v_link,''),format('t.%I=$1',v_col)); v_other_arg:=9;
       ELSIF v_col IN ('turno_id','origen_turno_id','destino_turno_id','sucesor_turno_id') THEN
         v_link := concat_ws(' OR ',nullif(v_link,''),format('t.%I=$2',v_col)); v_other_arg:=10;
       ELSIF v_col IN ('programacion_id','jornada_programacion_id') THEN
         v_link := concat_ws(' OR ',nullif(v_link,''),format('t.%I=$3',v_col)); v_other_arg:=11;
       ELSIF v_col IN ('turno_tramo_id','tramo_id') THEN
         v_link := concat_ws(' OR ',nullif(v_link,''),format('t.%I=ANY($5)',v_col)); v_other_arg:=12;
       ELSIF v_col IN ('almacen_id','almacen_origen_id','almacen_destino_id') THEN
         v_wh := concat_ws(' OR ',nullif(v_wh,''),format('t.%I=$4',v_col));
       END IF;
       IF v_other_arg IS NOT NULL THEN
         v_any_link:=concat_ws(' OR ',nullif(v_any_link,''),format('t.%I IS NOT NULL',v_col));
         v_bad_link:=concat_ws(' OR ',nullif(v_bad_link,''),format('(t.%I IS NOT NULL AND NOT (t.%I=ANY($%s)))',v_col,v_col,v_other_arg));
       END IF;
     END LOOP;
     IF v_specs ? v_table THEN
       IF v_link='' AND v_wh='' THEN
         v_block := v_block || jsonb_build_array('Atribucion no verificable: '||v_table); CONTINUE;
       END IF;
       v_dates:=v_specs->v_table; v_primary:=true; v_dlink:=''; v_dwh:='';
       FOR v_col IN SELECT jsonb_array_elements_text(v_dates) LOOP
         SELECT a.atttypid::regtype::text INTO v_kind FROM pg_attribute a WHERE a.attrelid=v_oid
           AND a.attnum>0 AND NOT a.attisdropped AND a.attname=v_col;
         IF NOT FOUND OR v_kind NOT IN ('date','timestamp with time zone','timestamp without time zone') THEN
           IF v_primary THEN v_block:=v_block||jsonb_build_array('Fecha no verificable: '||v_table); END IF;
           v_primary:=false; CONTINUE;
         END IF;
         v_expr := CASE WHEN v_kind='timestamp with time zone' THEN format('(t.%I AT TIME ZONE $8)::date',v_col)
                        ELSE format('t.%I::date',v_col) END;
         v_dlink:=concat_ws(' OR ',nullif(v_dlink,''),format('%s>$6',v_expr));
         v_dwh:=concat_ws(' OR ',nullif(v_dwh,''),format('(%s>$6 AND %s<=$7)',v_expr,v_expr));
         IF v_primary THEN
           v_dlink:=concat_ws(' OR ',v_dlink,format('t.%I IS NULL',v_col));
           v_dwh:=concat_ws(' OR ',v_dwh,format('t.%I IS NULL',v_col));
         END IF;
         v_primary:=false;
       END LOOP;
       -- Legacy purchase/lots/outgoing transfers/vouchers use the same exact worker
       -- and tranche interval as the existing audited movement ledger.
       v_actor_col:=CASE v_table WHEN 'compras' THEN 'usuario_id' WHEN 'lotes_compra' THEN 'usuario_id'
          WHEN 'vales_salida' THEN 'creado_por' WHEN 'transferencias' THEN 'creado_por' ELSE NULL END;
       v_time_col:=CASE WHEN v_table='lotes_compra' THEN 'fecha_compra' ELSE 'fecha' END;
       IF v_actor_col IS NOT NULL THEN
         v_attribution:=format('(EXISTS(SELECT 1 FROM public.turno_tramos tr WHERE tr.turno_sesion_id=ANY($9) AND tr.usuario_id=t.%I AND t.%I>=tr.inicio_at AND (tr.fin_at IS NULL OR t.%I<tr.fin_at)) AND NOT EXISTS(SELECT 1 FROM public.turno_tramos tr WHERE tr.turno_sesion_id=$1 AND tr.usuario_id=t.%I AND t.%I>=tr.inicio_at AND (tr.fin_at IS NULL OR t.%I<tr.fin_at)))',v_actor_col,v_time_col,v_time_col,v_actor_col,v_time_col,v_time_col);
         IF v_table='transferencias' THEN
           v_attribution:='((t.almacen_origen_id=$4 AND '||v_attribution||') OR (t.almacen_destino_id=$4 AND t.almacen_origen_id IS DISTINCT FROM $4 AND EXISTS(SELECT 1 FROM public.transferencias_lineas l WHERE l.transferencia_id=t.id) AND NOT EXISTS(SELECT 1 FROM public.transferencias_lineas l WHERE l.transferencia_id=t.id AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_entradas_lineas_vinculadas ll JOIN public.turno_jornada_entradas_vinculadas e ON e.id=ll.entrada_vinculada_id WHERE ll.transferencia_linea_id=l.id AND e.transferencia_id=t.id AND e.turno_sesion_id=ANY($9))) AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_entradas_vinculadas e WHERE e.transferencia_id=t.id AND e.turno_sesion_id=$1)))';
         END IF;
         -- Explicit target or dangling identifiers take precedence over inferred ownership.
         IF v_any_link<>'' THEN v_attribution:='(NOT ('||v_any_link||') AND '||v_attribution||')'; END IF;
       END IF;
       IF v_table='bajas_solicitudes' THEN
         v_attribution:='(EXISTS(SELECT 1 FROM public.bajas b WHERE b.solicitud_id=t.id) AND NOT EXISTS(SELECT 1 FROM public.bajas b WHERE b.solicitud_id=t.id AND (b.turno_sesion_id IS NULL OR NOT (b.turno_sesion_id=ANY($9)) OR (b.turno_tramo_id IS NOT NULL AND NOT (b.turno_tramo_id=ANY($12))))))';
       END IF;
       IF v_table='transferencias' THEN
         -- A transfer explicitly linked to the old Jornada cannot be excluded by a successor link.
         v_link:=concat_ws(' OR ',nullif(v_link,''),'EXISTS(SELECT 1 FROM public.turno_jornada_entradas_vinculadas e WHERE e.transferencia_id=t.id AND e.turno_sesion_id=$1)');
       END IF;
       IF v_dlink='' OR v_dwh='' THEN CONTINUE; END IF;
       v_q:=format('SELECT EXISTS(SELECT 1 FROM public.%I t WHERE (%s) OR (%s))',v_table,
         CASE WHEN v_link='' THEN 'false' ELSE '('||v_link||') AND ('||v_dlink||')' END,
         CASE WHEN v_wh='' THEN 'false' ELSE '('||v_wh||') AND ('||v_dwh||') AND ('||
           CASE WHEN v_any_link='' THEN 'true' ELSE 'NOT (('||v_any_link||') AND NOT ('||v_bad_link||'))' END||') AND NOT COALESCE(('||v_attribution||'),false)' END);
     ELSE
       -- Unknown linked business records: cannot prove their day, so fail closed.
       IF v_link='' THEN CONTINUE; END IF;
       v_q:=format('SELECT EXISTS(SELECT 1 FROM public.%I t WHERE %s)',v_table,v_link);
     END IF;
     IF v_table='transferencias' THEN
       v_q:=replace(v_q,'SELECT EXISTS(SELECT 1 FROM public.transferencias t WHERE ','SELECT EXISTS(SELECT 1 FROM public.transferencias t WHERE NOT (t.id=ANY($13)) AND (');
       v_q:=v_q||')';
     END IF;
     EXECUTE v_q INTO v_hit USING v_s.id,v_t.id,v_p.id,v_p.almacen_id,v_tramos,p_fin_nuevo,p_fin_anterior,v_p.zona_horaria,v_other_s,v_other_t,v_other_p,v_other_tr,CASE WHEN v_selected<@v_valid THEN v_selected ELSE ARRAY[]::uuid[] END;
     IF v_hit THEN v_block:=v_block||jsonb_build_array('Actividad o atribucion incierta: '||v_table); END IF;
   END LOOP;
 END IF;
 RETURN jsonb_build_object('permitido',jsonb_array_length(v_block)=0,'bloqueos',v_block,
   'fecha_inicio',v_p.fecha,'fin_anterior',p_fin_anterior,'fin_nuevo',p_fin_nuevo,
   'dias_excluidos',CASE WHEN v_shrink THEN p_fin_anterior-p_fin_nuevo ELSE 0 END,
   'sesion_id',v_s.id,'exclusiones_disponibles',v_choices,'exclusiones_seleccionadas',to_jsonb(v_selected));
END;
$$;
REVOKE ALL ON FUNCTION private.bc7_admin_fecha_final_preflight(uuid,date,date,boolean,uuid[]) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.bc7_admin_previsualizar_fecha_final_jornada(
 p_sesion_id uuid,p_fin_anterior date,p_fin_nuevo date,p_exclusiones uuid[] DEFAULT ARRAY[]::uuid[]
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
BEGIN
 RETURN private.bc7_admin_fecha_final_preflight(p_sesion_id,p_fin_anterior,p_fin_nuevo,false,p_exclusiones);
END;
$$;
REVOKE ALL ON FUNCTION public.bc7_admin_previsualizar_fecha_final_jornada(uuid,date,date,uuid[]) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.bc7_admin_previsualizar_fecha_final_jornada(uuid,date,date,uuid[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.bc7_admin_corregir_fecha_final_jornada(
 p_sesion_id uuid,p_fin_anterior date,p_fin_nuevo date,p_motivo text,p_idempotency_key uuid,p_exclusiones uuid[] DEFAULT ARRAY[]::uuid[]
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE
 v_actor uuid:=auth.uid(); v_motivo text:=nullif(btrim(coalesce(p_motivo,'')),'');
 v_s public.turno_sesiones; v_p public.turno_jornada_programacion; v_t public.turnos;
 v_request jsonb; v_existing jsonb; v_result jsonb; v_check jsonb; v_selected uuid[]:=coalesce(p_exclusiones,ARRAY[]::uuid[]); v_detached jsonb:='[]'::jsonb; v_expected integer;
BEGIN
 IF v_actor IS NULL OR NOT public.bc_actor_is_admin() THEN RAISE EXCEPTION 'Solo Administracion puede corregir la fecha final' USING ERRCODE='42501'; END IF;
 IF p_sesion_id IS NULL OR p_fin_anterior IS NULL OR p_fin_nuevo IS NULL OR p_idempotency_key IS NULL
    OR v_motivo IS NULL OR length(v_motivo) NOT BETWEEN 5 AND 1000 THEN RAISE EXCEPTION 'Fecha, motivo e identificador obligatorios'; END IF;
 v_request:=jsonb_build_object('accion','CORREGIR_FIN','sesion',p_sesion_id,'fin_anterior',p_fin_anterior,'fin_nuevo',p_fin_nuevo,'motivo',v_motivo,'exclusiones',to_jsonb(v_selected));
 PERFORM pg_advisory_xact_lock(hashtextextended('jornada-correccion:'||v_actor::text||':'||p_idempotency_key::text,0));
 SELECT payload,resultado INTO v_existing,v_result FROM public.turno_jornada_reprogramacion_idempotencia
 WHERE actor_user_id=v_actor AND idempotency_key=p_idempotency_key;
 IF FOUND THEN
  IF v_existing IS DISTINCT FROM v_request THEN RAISE EXCEPTION 'Identificador reutilizado con otros datos'; END IF;
  RETURN v_result;
 END IF;
 -- The same checks are repeated under write-excluding locks in this transaction.
 v_check:=private.bc7_admin_fecha_final_preflight(p_sesion_id,p_fin_anterior,p_fin_nuevo,true,v_selected);
 IF coalesce((v_check->>'permitido')::boolean,false) IS DISTINCT FROM true THEN
  RAISE EXCEPTION 'No se puede corregir: %',v_check->'bloqueos' USING ERRCODE='23514';
 END IF;
 SELECT * INTO STRICT v_s FROM public.turno_sesiones WHERE id=p_sesion_id;
 SELECT * INTO STRICT v_p FROM public.turno_jornada_programacion WHERE id=v_s.jornada_programacion_id;
 SELECT * INTO STRICT v_t FROM public.turnos WHERE id=v_s.turno_id;
 -- The exact wrong association is archived before removal. No product, quantity,
 -- transfer, inventory movement, receipt or financial record is changed.
 IF cardinality(v_selected)>0 THEN
  INSERT INTO private.bc7_jornada_transfer_exclusions(transferencia_id,sesion_anterior_id,fecha_operacion,motivo,actor_user_id,idempotency_key,vinculo_anterior,lineas_antes,lineas_total)
  SELECT t.id,v_s.id,t.fecha,v_motivo,v_actor,p_idempotency_key,to_jsonb(e),(SELECT jsonb_agg(to_jsonb(l) ORDER BY l.id) FROM public.transferencias_lineas l WHERE l.transferencia_id=t.id),
    (SELECT count(*) FROM public.transferencias_lineas l WHERE l.transferencia_id=t.id)
  FROM public.turno_jornada_entradas_vinculadas e JOIN public.transferencias t ON t.id=e.transferencia_id
  WHERE e.turno_sesion_id=v_s.id AND e.transferencia_id=ANY(v_selected);
  GET DIAGNOSTICS v_expected=ROW_COUNT;
  IF v_expected<>cardinality(v_selected) THEN RAISE EXCEPTION 'El vinculo cambio durante la correccion'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('transferencia_id',x.transferencia_id,'lineas',x.lineas_total,'estado','PENDIENTE_JORNADA_SIGUIENTE')),'[]'::jsonb)
    INTO v_detached FROM private.bc7_jornada_transfer_exclusions x WHERE x.sesion_anterior_id=v_s.id AND x.transferencia_id=ANY(v_selected);
  DELETE FROM public.turno_jornada_entradas_vinculadas WHERE turno_sesion_id=v_s.id AND transferencia_id=ANY(v_selected);
  GET DIAGNOSTICS v_expected=ROW_COUNT;
  IF v_expected<>cardinality(v_selected) THEN RAISE EXCEPTION 'No se pudo retirar el vinculo exacto'; END IF;
 END IF;
 UPDATE public.turno_jornada_programacion SET fecha_fin=p_fin_nuevo,actualizado_en=clock_timestamp(),actualizado_por=v_actor WHERE id=v_p.id;
 UPDATE public.turnos SET dias_turno=p_fin_nuevo-v_p.fecha+1,actualizado_en=clock_timestamp() WHERE id=v_t.id;
 -- No change to sessions, tranches, cuts, operations or historical records.
 v_result:=v_check||jsonb_build_object('accion','CORREGIR_FIN','fecha_fin',p_fin_nuevo,'dias_turno',p_fin_nuevo-v_p.fecha+1,'reabierta',false,'cierre_operativo_conservado',true,'transferencias_pendientes',v_detached);
 INSERT INTO public.turno_jornada_eventos(almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues)
 VALUES(v_p.almacen_id,v_p.id,v_actor,'JORNADA_FIN_AMPLIADO',v_motivo,
 jsonb_build_object('programacion',to_jsonb(v_p),'turno',to_jsonb(v_t),'sesion',to_jsonb(v_s)),v_result);
 INSERT INTO public.turno_jornada_reprogramacion_idempotencia(actor_user_id,idempotency_key,turno_id,payload,resultado)
 VALUES(v_actor,p_idempotency_key,v_t.id,v_request,v_result);
 RETURN v_result;
END;
$$;
REVOKE ALL ON FUNCTION public.bc7_admin_corregir_fecha_final_jornada(uuid,date,date,text,uuid,uuid[]) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.bc7_admin_corregir_fecha_final_jornada(uuid,date,date,text,uuid,uuid[]) TO authenticated;

-- Preserve canonical pending-line behavior, excluding only the exact old session
-- whose incorrect link the administrator explicitly corrected.
CREATE OR REPLACE FUNCTION public.bc7_transferencias_pendientes_vinculo_jornada(p_turno_sesion_id uuid)
 RETURNS TABLE(transferencia_id uuid, fecha_registro timestamp with time zone, almacen_origen text, almacen_destino text, producto text, cantidad numeric, lineas_total integer, transferencia_linea_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_p public.turno_jornada_programacion;
  v_period_start timestamptz;
  v_period_end timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión.' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_s
  FROM public.turno_sesiones
  WHERE id=p_turno_sesion_id;
  IF NOT FOUND OR v_s.bloque<>'JORNADA' OR v_s.jornada_programacion_id IS NULL THEN
    RAISE EXCEPTION 'La sesión no corresponde a una Jornada.' USING ERRCODE='23503';
  END IF;
  IF NOT public.bc_actor_is_admin() AND (
    NOT public.tiene_permiso('turnos','ver')
    OR NOT EXISTS(
      SELECT 1 FROM public.turno_asignaciones a
      WHERE a.turno_sesion_id=v_s.id
        AND a.usuario_id=auth.uid()
        AND a.retirado_at IS NULL
    )
  ) THEN
    RAISE EXCEPTION 'Solo la responsable asignada o ADMIN puede consultar transferencias pendientes de atribución.' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_p
  FROM public.turno_jornada_programacion
  WHERE id=v_s.jornada_programacion_id;
  v_period_start:=(
    (v_p.fecha::timestamp+v_p.hora_inicio_prevista)
    AT TIME ZONE coalesce(nullif(v_p.zona_horaria,''),'America/Havana')
  );
  v_period_end:=(
    (coalesce(v_p.fecha_fin,v_p.fecha)::timestamp+v_p.hora_fin_prevista)
    AT TIME ZONE coalesce(nullif(v_p.zona_horaria,''),'America/Havana')
  );

  RETURN QUERY
  SELECT
    t.id,
    t.fecha,
    ao.nombre::text,
    ad.nombre::text,
    p.nombre::text,
    tl.cantidad,
    count(*) OVER(PARTITION BY t.id)::integer,
    tl.id
  FROM public.transferencias t
  JOIN public.transferencias_lineas tl ON tl.transferencia_id=t.id
  JOIN public.productos p ON p.id=tl.producto_id
  JOIN public.almacenes ao ON ao.id=t.almacen_origen_id
  JOIN public.almacenes ad ON ad.id=t.almacen_destino_id
  WHERE t.almacen_destino_id=v_s.almacen_id
    AND NOT EXISTS(SELECT 1 FROM private.bc7_jornada_transfer_exclusions x WHERE x.transferencia_id=t.id AND x.sesion_anterior_id=v_s.id)
    AND lower(t.estado)='completada'
    AND t.fecha<=now()
    AND (
      -- Preserve the existing ADMIN path for transfers received after the
      -- scheduled period, with their actual date and exact line evidence.
      t.fecha>v_period_end
      OR (
        -- A sealed operational cut may precede the scheduled end date after a
        -- retroactive extension. Include only in-period lines received by the
        -- assigned responsible; the audited link RPC applies the same checks.
        v_s.estado='CERRADA_OPERATIVAMENTE'
        AND v_s.corte_operativo_at IS NOT NULL
        AND t.fecha>v_s.corte_operativo_at
        AND t.fecha>v_period_start
        AND t.fecha<=v_period_end
        AND t.recibido_por IS NOT DISTINCT FROM v_p.responsable_id
      )
    )
    AND NOT EXISTS(
      SELECT 1
      FROM public.turno_jornada_entradas_lineas_vinculadas linked_line
      WHERE linked_line.transferencia_linea_id=tl.id
    )
  ORDER BY t.fecha,t.id,p.nombre;
END;
$function$;
-- Read-only list for the later Jornada. It is intentionally NOT a stock movement
-- or automatic receipt: an administrator must review the correct inventory baseline.
CREATE OR REPLACE FUNCTION public.bc7_admin_entradas_reclasificadas_pendientes(p_sesion_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
DECLARE v_result jsonb;
BEGIN
 IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() THEN RAISE EXCEPTION 'Solo Administracion' USING ERRCODE='42501'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('transferencia_id',t.id,'fecha',t.fecha,'lineas',x.lineas_total,'estado','PENDIENTE_REVISION_INVENTARIO')),'[]'::jsonb)
 INTO v_result FROM public.turno_sesiones s
 JOIN public.turno_jornada_programacion p ON p.id=s.jornada_programacion_id
 JOIN public.transferencias t ON t.almacen_destino_id=s.almacen_id
 JOIN private.bc7_jornada_transfer_exclusions x ON x.transferencia_id=t.id
 WHERE s.id=p_sesion_id AND s.id<>x.sesion_anterior_id
 AND p.estado='PROGRAMADA' AND p.trabaja
 AND (t.fecha AT TIME ZONE p.zona_horaria)::date BETWEEN p.fecha AND coalesce(p.fecha_fin,p.fecha)
 AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_entradas_vinculadas e WHERE e.transferencia_id=t.id);
 RETURN v_result;
END; $$;
REVOKE ALL ON FUNCTION public.bc7_admin_entradas_reclasificadas_pendientes(uuid) FROM PUBLIC,anon,service_role;
GRANT EXECUTE ON FUNCTION public.bc7_admin_entradas_reclasificadas_pendientes(uuid) TO authenticated;
