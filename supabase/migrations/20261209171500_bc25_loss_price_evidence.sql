-- BC-25: record sale price of every new in-policy loss at registration.
-- No historical backfill, no payroll mutation, no stock or cash movement.
ALTER TABLE public.bajas ADD COLUMN bc_precio_venta_registro numeric,
 ADD COLUMN bc_precio_venta_registrado_en timestamptz,
 ADD COLUMN bc_precio_venta_fuente text,
 ADD CONSTRAINT bc25_baja_precio_evidence_check CHECK (
   (bc_precio_venta_registrado_en IS NULL AND bc_precio_venta_registro IS NULL AND bc_precio_venta_fuente IS NULL)
   OR (bc_precio_venta_registrado_en IS NOT NULL AND
       ((bc_precio_venta_registro>0 AND bc_precio_venta_fuente IN ('CAMBIO_JORNADA','PRECIO_JORNADA','CATALOGO','CATALOGO_FAMILIA'))
        OR (bc_precio_venta_registro IS NULL AND bc_precio_venta_fuente='SIN_PRECIO'))));

CREATE TABLE private.bc25_baja_precio_certificaciones (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 baja_id uuid NOT NULL REFERENCES public.bajas(id) ON DELETE RESTRICT,
 turno_sesion_id uuid NOT NULL REFERENCES public.turno_sesiones(id) ON DELETE RESTRICT,
 precio numeric NOT NULL CHECK(precio>0 AND precio<=9999999999.9999 AND precio=round(precio,4)),
 motivo text NOT NULL CHECK(length(btrim(motivo)) BETWEEN 5 AND 500),
 actor uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
 creado_en timestamptz NOT NULL DEFAULT clock_timestamp(),
 idempotency_key uuid NOT NULL UNIQUE
);
CREATE INDEX bc25_baja_precio_certificaciones_scope ON private.bc25_baja_precio_certificaciones(baja_id,turno_sesion_id,creado_en DESC,id DESC);
ALTER TABLE private.bc25_baja_precio_certificaciones ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.bc25_baja_precio_certificaciones FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.bc25_capture_baja_sale_price() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path TO public,pg_temp AS $f$
DECLARE v_family uuid; v_catalog numeric; v_family_catalog numeric; v_price numeric; v_source text;
BEGIN
 IF TG_OP='UPDATE' THEN
   IF NEW.bc_precio_venta_registro IS DISTINCT FROM OLD.bc_precio_venta_registro
     OR NEW.bc_precio_venta_registrado_en IS DISTINCT FROM OLD.bc_precio_venta_registrado_en
     OR NEW.bc_precio_venta_fuente IS DISTINCT FROM OLD.bc_precio_venta_fuente
     OR (OLD.bc_precio_venta_registrado_en IS NOT NULL AND
       (NEW.producto_id IS DISTINCT FROM OLD.producto_id OR NEW.turno_sesion_id IS DISTINCT FROM OLD.turno_sesion_id OR NEW.almacen_id IS DISTINCT FROM OLD.almacen_id))
   THEN RAISE EXCEPTION 'La evidencia original del precio de una baja es inmutable.' USING ERRCODE='42501'; END IF;
   RETURN NEW;
 END IF;
 -- Never accept caller-supplied price or time as the original evidence.
 NEW.bc_precio_venta_registro:=NULL; NEW.bc_precio_venta_registrado_en:=NULL; NEW.bc_precio_venta_fuente:=NULL;
 IF NOT EXISTS(SELECT 1 FROM public.turno_sesiones s
   JOIN public.turno_jornada_programacion p ON p.id=s.jornada_programacion_id
   JOIN public.bc_payroll_economic_policy ep ON ep.almacen_id=s.almacen_id AND p.fecha>=ep.inicio
   WHERE s.id=NEW.turno_sesion_id AND s.almacen_id=NEW.almacen_id AND s.bloque='JORNADA') THEN RETURN NEW; END IF;
 NEW.bc_precio_venta_registrado_en:=clock_timestamp();
 SELECT coalesce(p.producto_padre_id,p.id),p.precio_normal,parent.precio_normal
 INTO v_family,v_catalog,v_family_catalog FROM public.productos p
 LEFT JOIN public.productos parent ON parent.id=p.producto_padre_id WHERE p.id=NEW.producto_id;
 SELECT c.precio_nuevo INTO v_price FROM public.turno_jornada_cambios_precio c
 WHERE c.turno_sesion_id=NEW.turno_sesion_id AND c.producto_id=NEW.producto_id
 AND c.estado='APLICADO' AND c.confirmado_en<=NEW.bc_precio_venta_registrado_en
 ORDER BY c.confirmado_en DESC,c.id DESC LIMIT 1;
 IF v_price>0 THEN v_source:='CAMBIO_JORNADA';
 ELSE
   SELECT c.precio_venta_unitario INTO v_price FROM public.turno_jornada_valores_correcciones c
   WHERE c.turno_sesion_id=NEW.turno_sesion_id AND c.producto_id=NEW.producto_id AND c.vigente
   ORDER BY c.creado_en DESC,c.id DESC LIMIT 1;
   IF v_price>0 THEN v_source:='PRECIO_JORNADA';
   ELSIF v_catalog>0 THEN v_price:=v_catalog;v_source:='CATALOGO';
   ELSIF v_family_catalog>0 THEN v_price:=v_family_catalog;v_source:='CATALOGO_FAMILIA';
   ELSE v_price:=NULL;v_source:='SIN_PRECIO'; END IF;
 END IF;
 NEW.bc_precio_venta_registro:=v_price; NEW.bc_precio_venta_fuente:=v_source;
 RETURN NEW;
END $f$;
REVOKE ALL ON FUNCTION public.bc25_capture_baja_sale_price() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER bc25_capture_baja_sale_price BEFORE INSERT OR UPDATE ON public.bajas
FOR EACH ROW EXECUTE FUNCTION public.bc25_capture_baja_sale_price();

-- Only the owner may add a documented price when registration was late or the price was unknown.
-- Price certification is separate from stock, sales price, and payroll; closed master turns are sealed.
CREATE FUNCTION public.bc25_certificar_precio_baja(uuid,uuid,numeric,text,uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public,pg_temp AS $f$
DECLARE
 p_session ALIAS FOR $1; p_baja ALIAS FOR $2; p_precio ALIAS FOR $3; p_motivo ALIAS FOR $4; p_key ALIAS FOR $5;
 v_turn public.turnos%rowtype; v_s public.turno_sesiones%rowtype; v_b public.bajas%rowtype;
 v_old private.bc25_baja_precio_certificaciones%rowtype; v_id uuid;
BEGIN
 PERFORM public.bc7_payroll_assert_admin();
 IF p_session IS NULL OR p_baja IS NULL OR p_key IS NULL OR p_precio IS NULL OR p_precio<=0
 OR p_precio>9999999999.9999 OR p_precio<>round(p_precio,4)
 OR length(btrim(coalesce(p_motivo,''))) NOT BETWEEN 5 AND 500 THEN
   RAISE EXCEPTION 'Precio válido, sesión, baja, motivo y referencia son obligatorios.' USING ERRCODE='22023'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('bc25-baja-cert:'||p_key::text,0));
 SELECT * INTO v_old FROM private.bc25_baja_precio_certificaciones WHERE idempotency_key=p_key;
 IF FOUND THEN
   IF v_old.baja_id<>p_baja OR v_old.turno_sesion_id<>p_session OR v_old.precio<>p_precio
     OR v_old.motivo<>btrim(p_motivo) OR v_old.actor<>auth.uid() THEN RAISE EXCEPTION 'Referencia reutilizada.' USING ERRCODE='23505'; END IF;
   RETURN jsonb_build_object('ok',true,'id',v_old.id,'idempotente',true);
 END IF;
 SELECT * INTO STRICT v_s FROM public.turno_sesiones WHERE id=p_session AND bloque='JORNADA';
 SELECT * INTO STRICT v_turn FROM public.turnos WHERE id=v_s.turno_id FOR UPDATE;
 IF coalesce(v_turn.estado_maestro,v_turn.estado) IN ('CERRADO','CANCELADO') THEN
   RAISE EXCEPTION 'La jornada financiera ya está sellada.' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.turno_jornada_programacion p JOIN public.bc_payroll_economic_policy ep ON ep.almacen_id=p.almacen_id AND p.fecha>=ep.inicio WHERE p.id=v_s.jornada_programacion_id) THEN
   RAISE EXCEPTION 'La jornada no pertenece a la política económica.' USING ERRCODE='23514'; END IF;
 SELECT * INTO STRICT v_b FROM public.bajas WHERE id=p_baja AND almacen_id=v_s.almacen_id AND estado='APROBADA' FOR UPDATE;
 IF NOT (v_b.turno_sesion_id=p_session OR EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision m WHERE m.turno_sesion_id=p_session AND m.movimiento_id=p_baja AND m.tipo_movimiento='BAJA' AND m.clasificacion='ANTES_CORTE'))
 OR EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision m WHERE m.turno_sesion_id=p_session AND m.movimiento_id=p_baja AND m.tipo_movimiento='BAJA' AND m.clasificacion='DESPUES_CORTE') THEN
   RAISE EXCEPTION 'La baja no corresponde al período.' USING ERRCODE='23514'; END IF;
 INSERT INTO private.bc25_baja_precio_certificaciones(baja_id,turno_sesion_id,precio,motivo,actor,idempotency_key)
 VALUES(p_baja,p_session,p_precio,btrim(p_motivo),auth.uid(),p_key) RETURNING id INTO v_id;
 RETURN jsonb_build_object('ok',true,'id',v_id,'idempotente',false);
END $f$;
-- Explicit argument names for PostgREST.
ALTER FUNCTION public.bc25_certificar_precio_baja(uuid,uuid,numeric,text,uuid) RENAME TO bc25_certificar_precio_baja_internal;
REVOKE ALL ON FUNCTION public.bc25_certificar_precio_baja_internal(uuid,uuid,numeric,text,uuid) FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.bc25_certificar_precio_baja(p_turno_sesion_id uuid,p_baja_id uuid,p_precio numeric,p_motivo text,p_idempotency_key uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path TO public,pg_temp AS $f$
 SELECT public.bc25_certificar_precio_baja_internal(p_turno_sesion_id,p_baja_id,p_precio,p_motivo,p_idempotency_key)
$f$;
REVOKE ALL ON FUNCTION public.bc25_certificar_precio_baja(uuid,uuid,numeric,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc25_certificar_precio_baja(uuid,uuid,numeric,text,uuid) TO authenticated,service_role;

-- Enrich precisely the same BAJA population used by canonical settlement, not all losses for a product.
DO $patch$
DECLARE d text; anchor text:='  v_complete:=v_initial.id IS NOT NULL'; addition text:=$sql$
  IF EXISTS(SELECT 1 FROM public.bc_payroll_economic_policy ep WHERE ep.almacen_id=v_s.almacen_id AND v_p.fecha>=ep.inicio) THEN
    WITH included AS (
      SELECT CASE WHEN v_is_retail THEN coalesce(p.producto_padre_id,p.id) ELSE p.id END product_id,
        b.id,b.cantidad,coalesce(cert.precio,b.bc_precio_venta_registro) precio,
        CASE WHEN cert.id IS NOT NULL THEN 'CERTIFICADO_ADMIN' ELSE coalesce(b.bc_precio_venta_fuente,'SIN_EVIDENCIA') END fuente,
        cert.id cert_id,cert.motivo, b.bc_precio_venta_registrado_en registrado_en
      FROM public.bajas b JOIN public.productos p ON p.id=b.producto_id
      LEFT JOIN LATERAL (SELECT z.id,z.precio,z.motivo FROM private.bc25_baja_precio_certificaciones z
        WHERE z.baja_id=b.id AND z.turno_sesion_id=v_s.id ORDER BY z.creado_en DESC,z.id DESC LIMIT 1) cert ON true
      WHERE b.almacen_id=v_s.almacen_id AND b.estado='APROBADA'
        AND (b.turno_sesion_id=v_s.id OR EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
          WHERE mr.turno_sesion_id=v_s.id AND mr.tipo_movimiento='BAJA' AND mr.movimiento_id=b.id AND mr.clasificacion='ANTES_CORTE'))
        AND ((coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)>v_start_at
          AND coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)<=v_end_at
          AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr WHERE mr.turno_sesion_id=v_s.id AND mr.tipo_movimiento='BAJA' AND mr.movimiento_id=b.id AND mr.clasificacion='DESPUES_CORTE'))
          OR (coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)>v_start_at AND EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
            WHERE mr.turno_sesion_id=v_s.id AND mr.tipo_movimiento='BAJA' AND mr.movimiento_id=b.id AND mr.clasificacion='ANTES_CORTE')))
    ), evidence AS (
      SELECT product_id,sum(cantidad) cantidad,
       CASE WHEN bool_and(precio IS NOT NULL AND precio>0) THEN sum(round(cantidad*precio,2)) END importe,
       jsonb_agg(jsonb_build_object('id',id,'cantidad',cantidad,'precio',precio,'fuente',fuente,'certificacion_id',cert_id,'motivo',motivo,'registrado_en',registrado_en) ORDER BY id) detalle
      FROM included GROUP BY product_id
    )
    SELECT coalesce(jsonb_agg(x.value||jsonb_build_object(
      'bajas_evidencia_requerida',true,'bajas_cantidad_evidencia',coalesce(e.cantidad,0),
      'bajas_venta_certificada',CASE WHEN e.product_id IS NULL AND (x.value->>'bajas_aprobadas')::numeric=0 THEN 0
       WHEN e.cantidad=(x.value->>'bajas_aprobadas')::numeric THEN e.importe END,
      'bajas_evidencia',coalesce(e.detalle,'[]'::jsonb)) ORDER BY x.value->>'nombre'),'[]'::jsonb) INTO v_lines
    FROM jsonb_array_elements(v_lines) x(value) LEFT JOIN evidence e ON e.product_id=(x.value->>'producto_id')::uuid;
  END IF;
$sql$;
BEGIN
 SELECT pg_get_functiondef('public.bc7_liquidacion_inventario_jornada(uuid)'::regprocedure) INTO d;
 IF (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'BC25 loss settlement anchor drift';END IF;
 EXECUTE replace(d,anchor,addition||anchor);
END $patch$;

DO $patch$
DECLARE d text; anchor text:='     IF v_qty=0 THEN CONTINUE; END IF;'; addition text:=$sql$
     IF v_line->>'bajas_evidencia_requerida'='true' THEN
       IF jsonb_typeof(v_line->'bajas_cantidad_evidencia') IS DISTINCT FROM 'number'
       OR (v_line->>'bajas_cantidad_evidencia')::numeric IS DISTINCT FROM v_qty
       OR jsonb_typeof(v_line->'bajas_venta_certificada') IS DISTINCT FROM 'number'
       OR (v_line->>'bajas_venta_certificada')::numeric<0
       OR (v_qty>0 AND (v_line->>'bajas_venta_certificada')::numeric<=0) THEN
          v_missing:=v_missing+1;CONTINUE;
       END IF;
       v_bajas:=v_bajas+(v_line->>'bajas_venta_certificada')::numeric;
       CONTINUE;
     END IF;
$sql$;
BEGIN
 SELECT pg_get_functiondef('public.bc7_management_profit(jsonb,numeric,numeric,numeric)'::regprocedure) INTO d;
 IF (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'BC25 profit helper anchor drift';END IF;
 EXECUTE replace(d,anchor,addition||anchor);
END $patch$;

-- Rectified history is explicitly a view; recompute its management figure, never modify a frozen snapshot.
DO $patch$
DECLARE d text; anchor text:='    v_sessions := v_sessions || jsonb_build_array('; addition text:=$sql$
    IF v_liq->>'criterio_ganancia'='DEVENGO_BAJAS_VENTA_V1' THEN
      v_liq:=v_liq||public.bc7_management_profit(v_liq,(v_liq->>'gastos_operativos_aprobados')::numeric,
        (v_liq->>'retiros_salarios_aprobados')::numeric,(v_liq->>'gastos_sin_clasificar')::numeric);
    END IF;
$sql$;
BEGIN
 SELECT pg_get_functiondef('public.bc7_obtener_revision_jornada_rectificada(uuid)'::regprocedure) INTO d;
 IF (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'BC25 rectified report anchor drift';END IF;
 EXECUTE replace(d,anchor,addition||anchor);
END $patch$;

-- Do not freeze an incomplete *new* management report: the owner can correct evidence before approval.
DO $patch$
DECLARE d text; anchor text:='    IF jsonb_array_length(v_sessions)=0 THEN CONTINUE; END IF;'; addition text:=$sql$
    IF NOT EXISTS(SELECT 1 FROM public.bc_nomina_salarios n WHERE n.turno_id=p_turno_id AND n.usuario_id=v_user_id)
    AND EXISTS(SELECT 1 FROM jsonb_array_elements(v_sessions) x(value)
      JOIN public.bc_payroll_economic_policy ep ON ep.almacen_id=v_turn.almacen_id AND (x.value->>'fecha')::date>=ep.inicio
      WHERE x.value->'liquidacion'->>'ganancia_limpia_estado' IS DISTINCT FROM 'COMPLETA'
        OR jsonb_typeof(x.value->'liquidacion'->'ganancia_limpia') IS DISTINCT FROM 'number') THEN
      RAISE EXCEPTION 'Ganancia limpia pendiente: revisa costos, precios de bajas o clasificación de gastos antes de aprobar.' USING ERRCODE='23514';
    END IF;
$sql$;
BEGIN
 SELECT pg_get_functiondef('public.bc7_payroll_snapshot_turn(uuid)'::regprocedure) INTO d;
 IF (length(d)-length(replace(d,anchor,'')))/length(anchor)<>1 THEN RAISE EXCEPTION 'BC25 snapshot anchor drift';END IF;
 EXECUTE replace(d,anchor,anchor||addition);
END $patch$;
