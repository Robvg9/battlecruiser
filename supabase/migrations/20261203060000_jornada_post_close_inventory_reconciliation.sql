BEGIN;
CREATE TABLE IF NOT EXISTS public.turno_jornada_rectificaciones_inventario_post_cierre (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  turno_id uuid NOT NULL REFERENCES public.turnos(id) ON DELETE RESTRICT,
  turno_sesion_id uuid NOT NULL REFERENCES public.turno_sesiones(id) ON DELETE RESTRICT,
  tipo text NOT NULL CHECK (tipo IN ('INVENTARIO_INICIAL','TRANSFERENCIA_ENTRADA')),
  producto_id uuid NOT NULL REFERENCES public.productos(id) ON DELETE RESTRICT,
  transferencia_linea_id uuid REFERENCES public.transferencias_lineas(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK(version>0),
  cantidad_original numeric(14,3) NOT NULL CHECK(cantidad_original>=0),
  cantidad_corregida numeric(14,3) NOT NULL CHECK(cantidad_corregida>=0),
  motivo text NOT NULL CHECK(length(trim(motivo))>=5),
  fuente_documental text NOT NULL,
  fuente_content_hash text NOT NULL CHECK(fuente_content_hash ~* '^[0-9a-f]{64}$'),
  idempotency_key uuid NOT NULL,
  request_hash text NOT NULL,
  creado_por uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  creado_en timestamptz NOT NULL DEFAULT now(),
  CHECK((tipo='INVENTARIO_INICIAL' AND transferencia_linea_id IS NULL)
    OR (tipo='TRANSFERENCIA_ENTRADA' AND transferencia_linea_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS turno_jornada_rect_inv_dimension_version_uq
  ON public.turno_jornada_rectificaciones_inventario_post_cierre
  (turno_sesion_id,tipo,producto_id,
   coalesce(transferencia_linea_id,'00000000-0000-0000-0000-000000000000'::uuid),version);
CREATE UNIQUE INDEX IF NOT EXISTS turno_jornada_rect_inv_idempotency_uq
  ON public.turno_jornada_rectificaciones_inventario_post_cierre
  (idempotency_key,tipo,producto_id,
   coalesce(transferencia_linea_id,'00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX IF NOT EXISTS turno_jornada_rect_inv_latest_idx
  ON public.turno_jornada_rectificaciones_inventario_post_cierre
  (turno_sesion_id,tipo,producto_id,version DESC,creado_en DESC);

ALTER TABLE public.turno_jornada_rectificaciones_inventario_post_cierre ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.turno_jornada_rectificaciones_inventario_post_cierre FROM PUBLIC,anon,authenticated;
GRANT SELECT ON TABLE public.turno_jornada_rectificaciones_inventario_post_cierre TO authenticated;
DROP POLICY IF EXISTS turno_jornada_rect_inv_read ON public.turno_jornada_rectificaciones_inventario_post_cierre;
CREATE POLICY turno_jornada_rect_inv_read
  ON public.turno_jornada_rectificaciones_inventario_post_cierre
  FOR SELECT TO authenticated
  USING (
    public.bc_actor_is_admin()
    OR EXISTS (
      SELECT 1 FROM public.turno_asignaciones a
      WHERE a.turno_sesion_id=turno_jornada_rectificaciones_inventario_post_cierre.turno_sesion_id
        AND a.usuario_id=auth.uid() AND a.retirado_at IS NULL
    )
  );
CREATE OR REPLACE FUNCTION public.bc7_bloquear_mutacion_rectificacion_inventario_post_cierre()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public','pg_temp'
AS $function$
BEGIN
  RAISE EXCEPTION 'Las rectificaciones de inventario posteriores al cierre son inmutables.'
    USING ERRCODE='42501';
END;
$function$;
DROP TRIGGER IF EXISTS turno_jornada_rect_inv_immutable ON public.turno_jornada_rectificaciones_inventario_post_cierre;
CREATE TRIGGER turno_jornada_rect_inv_immutable BEFORE UPDATE OR DELETE ON public.turno_jornada_rectificaciones_inventario_post_cierre FOR EACH ROW EXECUTE FUNCTION public.bc7_bloquear_mutacion_rectificacion_inventario_post_cierre();
CREATE OR REPLACE FUNCTION public.bc7_registrar_rectificacion_inventario_post_cierre_jornada(
  p_turno_sesion_id uuid,p_rectificaciones jsonb,p_comentario text,
  p_fuente_documental text,p_fuente_content_hash text,p_idempotency_key uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp'
AS $function$
DECLARE
  v_s public.turno_sesiones;
  v_turn public.turnos;
  v_item jsonb;
  v_tipo text;
  v_producto uuid;
  v_linea uuid;
  v_original numeric;
  v_corrected numeric;
  v_current numeric;
  v_version integer;
  v_request_hash text;
  v_existing_count integer;
  v_existing_hash text;
  v_inserted jsonb:='[]'::jsonb;
  v_inserted_id uuid;
  v_count integer:=0;
BEGIN
  IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() THEN
    RAISE EXCEPTION 'Solo ADMIN autenticado puede rectificar cantidades de una Jornada cerrada.'
      USING ERRCODE='42501';
  END IF;
  IF p_turno_sesion_id IS NULL OR p_idempotency_key IS NULL
     OR p_rectificaciones IS NULL OR jsonb_typeof(p_rectificaciones)<>'array'
     OR jsonb_array_length(p_rectificaciones)<1 OR jsonb_array_length(p_rectificaciones)>50 THEN
    RAISE EXCEPTION 'Sesión, clave de idempotencia y entre 1 y 50 rectificaciones son obligatorias.'
      USING ERRCODE='22023';
  END IF;
  IF length(btrim(coalesce(p_comentario,'')))<5 OR p_comentario IS NULL OR length(p_comentario)>1000
     OR length(btrim(coalesce(p_fuente_documental,'')))<1 OR length(p_fuente_documental)>300
     OR coalesce(p_fuente_content_hash,'') !~* '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Motivo, fuente documental y SHA-256 válido son obligatorios.'
      USING ERRCODE='22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rectificaciones) x(value)
    WHERE jsonb_typeof(x.value)<>'object'
      OR coalesce(x.value->>'tipo','') NOT IN ('INVENTARIO_INICIAL','TRANSFERENCIA_ENTRADA')
      OR coalesce(x.value->>'producto_id','') !~* '^[0-9a-f-]{36}$'
      OR coalesce(x.value->>'cantidad_original','') !~ '^([0-9]+([.][0-9]{1,3})?|[.][0-9]{1,3})$'
      OR coalesce(x.value->>'cantidad_corregida','') !~ '^([0-9]+([.][0-9]{1,3})?|[.][0-9]{1,3})$'
      OR (x.value->>'tipo'='INVENTARIO_INICIAL' AND coalesce(x.value->>'transferencia_linea_id','')<>'')
      OR (x.value->>'tipo'='TRANSFERENCIA_ENTRADA'
          AND coalesce(x.value->>'transferencia_linea_id','') !~* '^[0-9a-f-]{36}$')
  ) THEN
    RAISE EXCEPTION 'Cada corrección requiere tipo, producto, cantidades válidas y la línea exacta en las entradas.'
      USING ERRCODE='22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_rectificaciones) x(value)
    GROUP BY x.value->>'tipo',(x.value->>'producto_id')::uuid,
      coalesce(nullif(x.value->>'transferencia_linea_id','')::uuid,'00000000-0000-0000-0000-000000000000'::uuid)
    HAVING count(*)>1
  ) THEN
    RAISE EXCEPTION 'No repitas una misma dimensión de inventario en la solicitud.'
      USING ERRCODE='22023';
  END IF;

  SELECT * INTO v_s FROM public.turno_sesiones
  WHERE id=p_turno_sesion_id AND bloque='JORNADA' FOR UPDATE;
  IF NOT FOUND OR v_s.estado<>'COMPLETADA' THEN
    RAISE EXCEPTION 'La rectificación post-cierre requiere una Jornada completada.'
      USING ERRCODE='23514';
  END IF;
  SELECT * INTO v_turn FROM public.turnos WHERE id=v_s.turno_id FOR UPDATE;
  IF NOT FOUND OR coalesce(v_turn.estado_maestro,v_turn.estado)<>'CERRADO' THEN
    RAISE EXCEPTION 'La rectificación post-cierre requiere un Turno maestro cerrado.'
      USING ERRCODE='23514';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.turno_jornada_inventario_cortes c
      WHERE c.turno_sesion_id=v_s.id AND c.tipo='INICIAL' AND c.estado='CONFIRMADO')
     OR NOT EXISTS(SELECT 1 FROM public.turno_jornada_inventario_cortes c
      WHERE c.turno_sesion_id=v_s.id AND c.tipo='FINAL' AND c.estado='CONFIRMADO') THEN
    RAISE EXCEPTION 'La Jornada debe conservar sus dos cortes confirmados.'
      USING ERRCODE='23514';
  END IF;

  v_request_hash:=md5(p_turno_sesion_id::text||'|'||p_rectificaciones::text||'|'||
    btrim(p_comentario)||'|'||btrim(p_fuente_documental)||'|'||lower(p_fuente_content_hash));
  PERFORM pg_advisory_xact_lock(hashtextextended(auth.uid()::text||':'||p_idempotency_key::text,0));
  SELECT count(*),min(request_hash) INTO v_existing_count,v_existing_hash
  FROM public.turno_jornada_rectificaciones_inventario_post_cierre
  WHERE idempotency_key=p_idempotency_key;
  IF v_existing_count>0 THEN
    IF v_existing_count<>jsonb_array_length(p_rectificaciones) OR v_existing_hash IS DISTINCT FROM v_request_hash THEN
      RAISE EXCEPTION 'La clave de idempotencia ya se utilizó para otra rectificación.'
        USING ERRCODE='23505';
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'tipo',r.tipo,'producto_id',r.producto_id,
      'transferencia_linea_id',r.transferencia_linea_id,'cantidad_original',r.cantidad_original,
      'cantidad_corregida',r.cantidad_corregida,'version',r.version) ORDER BY r.tipo,r.producto_id),'[]'::jsonb)
      INTO v_inserted
    FROM public.turno_jornada_rectificaciones_inventario_post_cierre r
    WHERE r.idempotency_key=p_idempotency_key;
    RETURN jsonb_build_object('ok',true,'idempotente',true,'rectificaciones',v_inserted,
      'cortes_originales_modificados',false,'transferencias_originales_modificadas',false,'stock_global_modificado',false);
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_rectificaciones) LOOP
    v_tipo:=v_item->>'tipo';
    v_producto:=(v_item->>'producto_id')::uuid;
    v_original:=(v_item->>'cantidad_original')::numeric;
    v_corrected:=(v_item->>'cantidad_corregida')::numeric;
    v_linea:=nullif(v_item->>'transferencia_linea_id','')::uuid;
    IF NOT EXISTS(SELECT 1 FROM public.bc7_jornada_productos_corte(v_s.id,'FINAL') f WHERE f.producto_id=v_producto) THEN
      RAISE EXCEPTION 'El producto % no pertenece al conjunto FINAL de la Jornada.',v_producto USING ERRCODE='23503';
    END IF;

    IF v_tipo='INVENTARIO_INICIAL' THEN
      SELECT coalesce(
        (SELECT r.cantidad_corregida FROM public.turno_jornada_rectificaciones_inventario_post_cierre r
         WHERE r.turno_sesion_id=v_s.id AND r.tipo='INVENTARIO_INICIAL' AND r.producto_id=v_producto
         ORDER BY r.version DESC,r.creado_en DESC,r.id DESC LIMIT 1),
        (SELECT coalesce(c.cantidad_corregida,l.cantidad_contada)
         FROM public.turno_jornada_inventario_cortes cut
         JOIN public.turno_jornada_inventario_lineas l ON l.corte_id=cut.id
         LEFT JOIN public.turno_jornada_inventario_correcciones c
           ON c.turno_sesion_id=v_s.id AND c.tipo='INICIAL' AND c.producto_id=l.producto_id AND c.vigente
         WHERE cut.turno_sesion_id=v_s.id AND cut.tipo='INICIAL' AND l.producto_id=v_producto LIMIT 1),
        0
      ) INTO v_current;
      IF abs(v_original-v_current)>0.0001 THEN
        RAISE EXCEPTION 'El inventario inicial efectivo de % cambió: actual %; original solicitado %.',
          v_producto,v_current,v_original USING ERRCODE='40001';
      END IF;
    ELSE
      SELECT coalesce(prior.cantidad_corregida,tl.cantidad)::numeric INTO v_current
      FROM public.transferencias_lineas tl
      JOIN public.transferencias t ON t.id=tl.transferencia_id
      JOIN public.turno_jornada_entradas_lineas_vinculadas link ON link.transferencia_linea_id=tl.id
      JOIN public.turno_jornada_entradas_vinculadas header ON header.id=link.entrada_vinculada_id
      LEFT JOIN LATERAL (
        SELECT r.cantidad_corregida FROM public.turno_jornada_rectificaciones_inventario_post_cierre r
        WHERE r.turno_sesion_id=v_s.id AND r.tipo='TRANSFERENCIA_ENTRADA' AND r.transferencia_linea_id=tl.id
        ORDER BY r.version DESC,r.creado_en DESC,r.id DESC LIMIT 1
      ) prior ON true
      WHERE tl.id=v_linea AND tl.producto_id=v_producto
        AND header.turno_sesion_id=v_s.id AND t.almacen_destino_id=v_s.almacen_id
        AND lower(t.estado)='completada';
      IF v_current IS NULL THEN
        RAISE EXCEPTION 'La línea % no está atribuida exactamente a esta Jornada.',v_linea
          USING ERRCODE='23503';
      END IF;
      IF abs(v_original-v_current)>0.0001 THEN
        RAISE EXCEPTION 'La entrada atribuida % cambió: actual %; original solicitado %.',
          v_linea,v_current,v_original USING ERRCODE='40001';
      END IF;
    END IF;

    IF abs(v_original-v_corrected)<=0.0001 THEN CONTINUE; END IF;
    SELECT coalesce(max(r.version),0)+1 INTO v_version
    FROM public.turno_jornada_rectificaciones_inventario_post_cierre r
    WHERE r.turno_sesion_id=v_s.id AND r.tipo=v_tipo AND r.producto_id=v_producto
      AND r.transferencia_linea_id IS NOT DISTINCT FROM v_linea;
    INSERT INTO public.turno_jornada_rectificaciones_inventario_post_cierre(
      turno_id,turno_sesion_id,tipo,producto_id,transferencia_linea_id,version,
      cantidad_original,cantidad_corregida,motivo,fuente_documental,fuente_content_hash,
      idempotency_key,request_hash,creado_por
    ) VALUES (
      v_turn.id,v_s.id,v_tipo,v_producto,v_linea,v_version,v_original,v_corrected,
      btrim(p_comentario),btrim(p_fuente_documental),lower(p_fuente_content_hash),
      p_idempotency_key,v_request_hash,auth.uid()
    ) RETURNING id INTO v_inserted_id;
    v_inserted:=v_inserted||jsonb_build_array(jsonb_build_object('id',v_inserted_id,'tipo',v_tipo,
      'producto_id',v_producto,'transferencia_linea_id',v_linea,
      'cantidad_original',v_original,'cantidad_corregida',v_corrected,'version',v_version));
    v_count:=v_count+1;
  END LOOP;

  IF v_count=0 THEN RAISE EXCEPTION 'No hay cantidades distintas que rectificar.' USING ERRCODE='22023'; END IF;
  INSERT INTO public.turno_jornada_eventos(
    almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues
  ) VALUES (
    v_s.almacen_id,v_s.jornada_programacion_id,auth.uid(),'RECTIFICACION_POST_CIERRE_INVENTARIO_JORNADA',
    btrim(p_comentario),
    jsonb_build_object('turno_id',v_turn.id,'turno_sesion_id',v_s.id,
      'fuente_documental',btrim(p_fuente_documental),'fuente_content_hash',lower(p_fuente_content_hash)),
    jsonb_build_object('rectificaciones',v_inserted,'productos_rectificados',v_count,
      'cortes_originales_modificados',false,'transferencias_originales_modificadas',false,
      'stock_global_modificado',false,'idempotency_key',p_idempotency_key)
  );
  RETURN jsonb_build_object('ok',true,'idempotente',false,'productos_rectificados',v_count,
    'turno_id',v_turn.id,'turno_sesion_id',v_s.id,'rectificaciones',v_inserted,
    'cortes_originales_modificados',false,'transferencias_originales_modificadas',false,'stock_global_modificado',false);
END;
$function$;

REVOKE ALL ON FUNCTION public.bc7_registrar_rectificacion_inventario_post_cierre_jornada(uuid,jsonb,text,text,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_registrar_rectificacion_inventario_post_cierre_jornada(uuid,jsonb,text,text,text,uuid) TO authenticated;


DO $patch_saldos$
DECLARE
  v_def text; v_start integer; v_offset integer; v_end integer; v_block text;
BEGIN
  v_def:=pg_get_functiondef('public.bc7_jornada_saldos_operativos(uuid)'::regprocedure);
  v_start:=strpos(v_def,'initial_rows AS (');
  IF v_start=0 THEN RAISE EXCEPTION 'No se encontró el CTE initial_rows de bc7_jornada_saldos_operativos.'; END IF;
  v_offset:=strpos(substring(v_def from v_start),'movement_rows AS (');
  IF v_offset=0 THEN RAISE EXCEPTION 'No se encontró el CTE movement_rows después de initial_rows.'; END IF;
  v_end:=v_start+v_offset-1;
  v_def:=substring(v_def from 1 for v_start-1)||
    $new_initial_saldos$
initial_rows AS (
    SELECT
      CASE WHEN v_session.almacen_tipo='minorista'
        THEN coalesce(product.producto_padre_id,l.producto_id)
        ELSE l.producto_id END AS producto_id,
      SUM(coalesce(postcut.cantidad_corregida,c.cantidad_corregida,l.cantidad_contada))::numeric AS cantidad
    FROM public.turno_jornada_inventario_lineas l
    LEFT JOIN public.turno_jornada_inventario_correcciones c
      ON c.turno_sesion_id=p_turno_sesion_id AND c.tipo='INICIAL'
     AND c.producto_id=l.producto_id AND c.vigente
    LEFT JOIN LATERAL (
      SELECT r.cantidad_corregida
      FROM public.turno_jornada_rectificaciones_inventario_post_cierre r
      WHERE r.turno_sesion_id=p_turno_sesion_id AND r.tipo='INVENTARIO_INICIAL'
        AND r.producto_id=l.producto_id
      ORDER BY r.version DESC,r.creado_en DESC,r.id DESC LIMIT 1
    ) postcut ON true
    LEFT JOIN public.productos product ON product.id=l.producto_id
    WHERE l.corte_id=v_initial.id
    GROUP BY CASE WHEN v_session.almacen_tipo='minorista'
      THEN coalesce(product.producto_padre_id,l.producto_id)
      ELSE l.producto_id END
    UNION ALL
    SELECT CASE WHEN v_session.almacen_tipo='minorista'
      THEN coalesce(product.producto_padre_id,latest.producto_id)
      ELSE latest.producto_id END,latest.cantidad_corregida::numeric
    FROM (
      SELECT DISTINCT ON (r.producto_id) r.producto_id,r.cantidad_corregida
      FROM public.turno_jornada_rectificaciones_inventario_post_cierre r
      WHERE r.turno_sesion_id=p_turno_sesion_id AND r.tipo='INVENTARIO_INICIAL'
      ORDER BY r.producto_id,r.version DESC,r.creado_en DESC,r.id DESC
    ) latest
    LEFT JOIN public.turno_jornada_inventario_lineas original_line
      ON original_line.corte_id=v_initial.id AND original_line.producto_id=latest.producto_id
    LEFT JOIN public.productos product ON product.id=latest.producto_id
    WHERE original_line.id IS NULL
  ),
  movement_rows AS (
$new_initial_saldos$||
    substring(v_def from v_end+length('movement_rows AS ('));

  v_start:=strpos(v_def,'SELECT tl.producto_id, ''ENTRADA''::text AS tipo');
  IF v_start=0 THEN RAISE EXCEPTION 'No se encontró el bloque de transferencia entrante de bc7_jornada_saldos_operativos.'; END IF;
  v_offset:=strpos(substring(v_def from v_start),'UNION ALL');
  IF v_offset=0 THEN RAISE EXCEPTION 'No se encontró el final del bloque de entrada de transferencias.'; END IF;
  v_end:=v_start+v_offset-2;
  v_block:=substring(v_def from v_start for v_end-v_start+1);
  IF position('tl.cantidad::numeric AS cantidad' in v_block)=0
     OR position('JOIN public.transferencias_lineas tl ON tl.transferencia_id = t.id' in v_block)=0 THEN
    RAISE EXCEPTION 'El bloque de transferencias entrantes no coincide con el contrato esperado.';
  END IF;
  v_block:=replace(v_block,'tl.cantidad::numeric AS cantidad',
    'coalesce(postcut.cantidad_corregida,tl.cantidad)::numeric AS cantidad');
  v_block:=replace(v_block,
    'JOIN public.transferencias_lineas tl ON tl.transferencia_id = t.id',
    'JOIN public.transferencias_lineas tl ON tl.transferencia_id = t.id
    LEFT JOIN LATERAL (
      SELECT r.cantidad_corregida
      FROM public.turno_jornada_rectificaciones_inventario_post_cierre r
      WHERE r.turno_sesion_id=p_turno_sesion_id AND r.tipo=''TRANSFERENCIA_ENTRADA''
        AND r.transferencia_linea_id=tl.id
      ORDER BY r.version DESC,r.creado_en DESC,r.id DESC LIMIT 1
    ) postcut ON true');
  v_def:=substring(v_def from 1 for v_start-1)||v_block||substring(v_def from v_end+1);
  EXECUTE v_def;
END
$patch_saldos$;
DO $patch_liquidacion$
DECLARE
  v_def text; v_start integer; v_offset integer; v_end integer; v_block text;
BEGIN
  v_def:=pg_get_functiondef('public.bc7_liquidacion_inventario_jornada(uuid)'::regprocedure);
  v_start:=strpos(v_def,'initial_lines AS (');
  IF v_start=0 THEN RAISE EXCEPTION 'No se encontró el CTE initial_lines de bc7_liquidacion_inventario_jornada.'; END IF;
  v_offset:=strpos(substring(v_def from v_start),'final_lines AS (');
  IF v_offset=0 THEN RAISE EXCEPTION 'No se encontró el CTE final_lines después de initial_lines.'; END IF;
  v_end:=v_start+v_offset-1;
  v_def:=substring(v_def from 1 for v_start-1)||
    $new_initial_liq$
initial_lines AS (
    SELECT l.producto_id AS product_id,
      coalesce(postcut.cantidad_corregida,c.cantidad_corregida,l.cantidad_contada)::numeric AS qty
    FROM public.turno_jornada_inventario_lineas l
    LEFT JOIN public.turno_jornada_inventario_correcciones c
      ON c.turno_sesion_id=v_s.id AND c.tipo='INICIAL'
      AND c.producto_id=l.producto_id AND c.vigente
    LEFT JOIN LATERAL (
      SELECT r.cantidad_corregida
      FROM public.turno_jornada_rectificaciones_inventario_post_cierre r
      WHERE r.turno_sesion_id=v_s.id AND r.tipo='INVENTARIO_INICIAL'
        AND r.producto_id=l.producto_id
      ORDER BY r.version DESC,r.creado_en DESC,r.id DESC LIMIT 1
    ) postcut ON true
    WHERE l.corte_id=v_initial.id
    UNION ALL
    SELECT latest.producto_id,latest.cantidad_corregida::numeric
    FROM (
      SELECT DISTINCT ON (r.producto_id) r.producto_id,r.cantidad_corregida
      FROM public.turno_jornada_rectificaciones_inventario_post_cierre r
      WHERE r.turno_sesion_id=v_s.id AND r.tipo='INVENTARIO_INICIAL'
      ORDER BY r.producto_id,r.version DESC,r.creado_en DESC,r.id DESC
    ) latest
    WHERE NOT EXISTS (
      SELECT 1 FROM public.turno_jornada_inventario_lineas original_line
      WHERE original_line.corte_id=v_initial.id AND original_line.producto_id=latest.producto_id
    )
  ),
  final_lines AS (
$new_initial_liq$||
    substring(v_def from v_end+length('final_lines AS ('));

  v_start:=strpos(v_def,'SELECT CASE WHEN v_is_retail THEN coalesce(p.producto_padre_id,p.id) ELSE p.id END product_id,');
  IF v_start=0 THEN RAISE EXCEPTION 'No se encontró el inicio del bloque de transferencias entrantes de la liquidación.'; END IF;
  v_offset:=strpos(substring(v_def from v_start),'UNION ALL');
  IF v_offset=0 THEN RAISE EXCEPTION 'No se encontró el final del bloque de entrada en la liquidación.'; END IF;
  v_end:=v_start+v_offset-2;
  v_block:=substring(v_def from v_start for v_end-v_start+1);
  IF position('tl.cantidad::numeric qty' in v_block)=0
     OR position('JOIN public.productos p ON p.id=tl.producto_id' in v_block)=0 THEN
    RAISE EXCEPTION 'El bloque de transferencias entrantes de liquidación no coincide con el contrato esperado.';
  END IF;
  v_block:=replace(v_block,'tl.cantidad::numeric qty',
    'coalesce(postcut.cantidad_corregida,tl.cantidad)::numeric qty');
  v_block:=replace(v_block,'JOIN public.productos p ON p.id=tl.producto_id',
    'JOIN public.productos p ON p.id=tl.producto_id
    LEFT JOIN LATERAL (
      SELECT r.cantidad_corregida
      FROM public.turno_jornada_rectificaciones_inventario_post_cierre r
      WHERE r.turno_sesion_id=v_s.id AND r.tipo=''TRANSFERENCIA_ENTRADA''
        AND r.transferencia_linea_id=tl.id
      ORDER BY r.version DESC,r.creado_en DESC,r.id DESC LIMIT 1
    ) postcut ON true');
  v_def:=substring(v_def from 1 for v_start-1)||v_block||substring(v_def from v_end+1);
  EXECUTE v_def;
END
$patch_liquidacion$;
DO $patch_revision_view$
DECLARE v_def text; v_old text; v_new text;
BEGIN
  v_def:=pg_get_functiondef('public.bc7_obtener_revision_jornada_rectificada(uuid)'::regprocedure);
  v_old:=$old$    v_sessions := v_sessions || jsonb_build_array($old$;
  v_new:=$new$
    v_liq := v_liq || jsonb_build_object(
      'rectificaciones_inventario_post_cierre',coalesce((
        SELECT jsonb_agg(jsonb_build_object(
          'id',r.id,'tipo',r.tipo,'producto_id',r.producto_id,
          'transferencia_linea_id',r.transferencia_linea_id,
          'cantidad_original',r.cantidad_original,'cantidad_corregida',r.cantidad_corregida,
          'version',r.version,'motivo',r.motivo,'fuente_documental',r.fuente_documental,
          'fuente_content_hash',r.fuente_content_hash,'creado_en',r.creado_en
        ) ORDER BY r.creado_en,r.id)
        FROM public.turno_jornada_rectificaciones_inventario_post_cierre r
        WHERE r.turno_sesion_id=v_session_id
      ),'[]'::jsonb),
      'rectificacion_inventario_fuentes',coalesce((
        SELECT string_agg(DISTINCT r.fuente_documental||' ['||r.fuente_content_hash||']', ', '
                          ORDER BY r.fuente_documental||' ['||r.fuente_content_hash||']')
        FROM public.turno_jornada_rectificaciones_inventario_post_cierre r
        WHERE r.turno_sesion_id=v_session_id
      ),'')
    );
    v_sessions := v_sessions || jsonb_build_array(
$new$;
  IF strpos(v_def,v_old)=0 THEN
    RAISE EXCEPTION 'No se encontró el ensamblado de sesiones en bc7_obtener_revision_jornada_rectificada.';
  END IF;
  v_def:=replace(v_def,v_old,v_new);
  EXECUTE v_def;
END
$patch_revision_view$;
DO $patch_revision_difference$
DECLARE v_def text; v_old text; v_new text;
BEGIN
  v_def:=pg_get_functiondef('public.bc7_obtener_revision_jornada_rectificada(uuid)'::regprocedure);
  v_old:=$old$round((v_liq->>'dinero_recogido_total')::numeric-v_expected,2)$old$;
  v_new:=$new$round(v_expected-(v_liq->>'dinero_recogido_total')::numeric,2)$new$;
  IF strpos(v_def,v_old)>0 THEN
    v_def:=replace(v_def,v_old,v_new);
    EXECUTE v_def;
  ELSE
    RAISE NOTICE 'Rectified review already uses the standard expected-minus-received cash sign or has no duplicate cash formula.';
  END IF;
END
$patch_revision_difference$;

COMMIT;
