-- Receipt feedback is evidence only; it never changes the source transfer or inventory.
CREATE TABLE public.bc7_transfer_receipt_responses (
  link_id uuid PRIMARY KEY REFERENCES public.turno_jornada_entradas_vinculadas(id) ON DELETE RESTRICT,
  responsible_id uuid NOT NULL REFERENCES public.usuarios(id),
  snapshot jsonb NOT NULL,
  received jsonb NOT NULL,
  discrepancy boolean NOT NULL,
  responded_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  reviewed_by uuid REFERENCES public.usuarios(id),
  review_note text
);
ALTER TABLE public.bc7_transfer_receipt_responses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bc7_transfer_receipt_responses FROM PUBLIC,anon,authenticated;

-- Internal view: no direct client access. The receipt uses the already-audited link
-- and the unique assignment in effect when the transfer was registered.
CREATE VIEW public.bc7_transfer_receipt_candidates AS
SELECT l.id AS link_id,s.id AS session_id,p.responsable_id AS responsible_id,
       t.id AS transfer_id,t.fecha AS transfer_at,ao.nombre AS origin,ad.nombre AS destination,
       coalesce(sender.nombre,'Sin registrar') AS sender,
       coalesce(receiver.nombre,'Sin registrar') AS receiver,
       coalesce(resp.nombre,'Responsable') AS responsible,
       coalesce((SELECT jsonb_agg(jsonb_build_object('id',tl.id,'product',pr.nombre,'expected',tl.cantidad)
                     ORDER BY pr.nombre,tl.id)
                 FROM public.transferencias_lineas tl
                 JOIN public.productos pr ON pr.id=tl.producto_id
                 WHERE tl.transferencia_id=t.id),'[]'::jsonb) AS lines
FROM public.turno_jornada_entradas_vinculadas l
JOIN public.transferencias t ON t.id=l.transferencia_id
JOIN public.turno_sesiones s ON s.id=l.turno_sesion_id AND s.almacen_id=t.almacen_destino_id
JOIN public.turno_jornada_programacion p ON p.id=s.jornada_programacion_id
JOIN public.almacenes ao ON ao.id=t.almacen_origen_id
JOIN public.almacenes ad ON ad.id=t.almacen_destino_id AND ad.tipo='minorista'
JOIN public.usuarios resp ON resp.id=p.responsable_id AND resp.activo AND NOT coalesce(resp.archivado,false)
LEFT JOIN public.usuarios sender ON sender.id=t.creado_por
LEFT JOIN public.usuarios receiver ON receiver.id=t.recibido_por
WHERE lower(t.estado)='completada'
AND (s.estado='EN_CURSO' OR l.vinculado_en >= timestamptz '2026-12-13 00:00:00+00')
AND EXISTS(SELECT 1 FROM public.turno_asignaciones x WHERE x.turno_sesion_id=s.id AND x.usuario_id=p.responsable_id
           AND x.asignado_at<=t.fecha AND (x.retirado_at IS NULL OR x.retirado_at>=t.fecha))
AND (SELECT count(DISTINCT x.usuario_id) FROM public.turno_asignaciones x WHERE x.turno_sesion_id=s.id
     AND x.asignado_at<=t.fecha AND (x.retirado_at IS NULL OR x.retirado_at>=t.fecha))=1;
REVOKE ALL ON public.bc7_transfer_receipt_candidates FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.bc7_list_transfer_receipts() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.tiene_permiso('turnos','ver') THEN
    RAISE EXCEPTION 'No puedes consultar recepciones.' USING ERRCODE='42501';
  END IF;
  RETURN coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.transfer_at DESC)
    FROM public.bc7_transfer_receipt_candidates c
    WHERE c.responsible_id=auth.uid() AND jsonb_array_length(c.lines)>0
    AND NOT EXISTS(SELECT 1 FROM public.bc7_transfer_receipt_responses r WHERE r.link_id=c.link_id)),'[]'::jsonb);
END $$;

CREATE FUNCTION public.bc7_respond_transfer_receipt(p_link_id uuid,p_received jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE c public.bc7_transfer_receipt_candidates%ROWTYPE; prior public.bc7_transfer_receipt_responses%ROWTYPE;
        canonical jsonb; is_difference boolean;
BEGIN
  IF auth.uid() IS NULL OR NOT public.tiene_permiso('turnos','ver') THEN
    RAISE EXCEPTION 'No puedes confirmar recepciones.' USING ERRCODE='42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('bc7-transfer-receipt:'||p_link_id::text,0));
  SELECT * INTO prior FROM public.bc7_transfer_receipt_responses WHERE link_id=p_link_id;
  IF FOUND THEN
    IF prior.responsible_id<>auth.uid() THEN RAISE EXCEPTION 'Recepción no asignada.' USING ERRCODE='42501'; END IF;
    RETURN jsonb_build_object('ok',true,'already',true,'discrepancy',prior.discrepancy);
  END IF;
  SELECT * INTO c FROM public.bc7_transfer_receipt_candidates WHERE link_id=p_link_id AND responsible_id=auth.uid();
  IF NOT FOUND THEN RAISE EXCEPTION 'Recepción no asignada.' USING ERRCODE='42501'; END IF;
  IF jsonb_typeof(p_received) IS DISTINCT FROM 'array' OR jsonb_array_length(c.lines)=0
    OR jsonb_array_length(p_received)<>jsonb_array_length(c.lines) THEN
    RAISE EXCEPTION 'Confirma todas las líneas de la transferencia.' USING ERRCODE='22023';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_received) x
      WHERE jsonb_typeof(x) IS DISTINCT FROM 'object' OR jsonb_typeof(x->'actual') IS DISTINCT FROM 'number'
      OR jsonb_typeof(x->'expected') IS DISTINCT FROM 'number' OR x->>'id' IS NULL) THEN
    RAISE EXCEPTION 'Cantidades inválidas.' USING ERRCODE='22023';
  END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_received) x
      WHERE (x->>'actual')::numeric<0 OR (x->>'actual')::numeric>999999999999
         OR round((x->>'actual')::numeric,3)<>(x->>'actual')::numeric)
    OR (SELECT count(DISTINCT x->>'id') FROM jsonb_array_elements(p_received) x)<>jsonb_array_length(c.lines) THEN
    RAISE EXCEPTION 'Cantidades o líneas repetidas inválidas.' USING ERRCODE='22023';
  END IF;
  SELECT jsonb_agg(l||jsonb_build_object('actual',(x->>'actual')::numeric) ORDER BY l->>'id'),
         bool_or((l->>'expected')::numeric<>(x->>'actual')::numeric)
  INTO canonical,is_difference FROM jsonb_array_elements(c.lines) l
  JOIN jsonb_array_elements(p_received) x ON x->>'id'=l->>'id' AND (x->>'expected')::numeric=(l->>'expected')::numeric;
  IF coalesce(jsonb_array_length(canonical),0)<>jsonb_array_length(c.lines) THEN
    RAISE EXCEPTION 'La transferencia cambió. Actualiza antes de confirmar.' USING ERRCODE='23514';
  END IF;
  INSERT INTO public.bc7_transfer_receipt_responses(link_id,responsible_id,snapshot,received,discrepancy)
  VALUES(c.link_id,auth.uid(),to_jsonb(c),canonical,is_difference);
  RETURN jsonb_build_object('ok',true,'discrepancy',is_difference);
END $$;

CREATE FUNCTION public.bc7_list_transfer_discrepancies() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() THEN
    RAISE EXCEPTION 'Solo Administración puede consultar discrepancias.' USING ERRCODE='42501';
  END IF;
  RETURN coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY responded_at DESC)
   FROM public.bc7_transfer_receipt_responses r WHERE discrepancy AND reviewed_at IS NULL),'[]'::jsonb);
END $$;

CREATE FUNCTION public.bc7_review_transfer_discrepancy(p_link_id uuid,p_note text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() THEN
    RAISE EXCEPTION 'Solo Administración puede revisar discrepancias.' USING ERRCODE='42501';
  END IF;
  IF nullif(btrim(p_note),'') IS NULL OR length(p_note)>1000 THEN
    RAISE EXCEPTION 'Escribe el resultado de la revisión.' USING ERRCODE='22023';
  END IF;
  UPDATE public.bc7_transfer_receipt_responses SET reviewed_at=now(),reviewed_by=auth.uid(),review_note=btrim(p_note)
   WHERE link_id=p_link_id AND discrepancy AND reviewed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'La discrepancia ya fue revisada o no existe.' USING ERRCODE='23514'; END IF;
  RETURN jsonb_build_object('ok',true);
END $$;
REVOKE ALL ON FUNCTION public.bc7_list_transfer_receipts(),public.bc7_respond_transfer_receipt(uuid,jsonb),
public.bc7_list_transfer_discrepancies(),public.bc7_review_transfer_discrepancy(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_list_transfer_receipts(),public.bc7_respond_transfer_receipt(uuid,jsonb),
public.bc7_list_transfer_discrepancies(),public.bc7_review_transfer_discrepancy(uuid,text) TO authenticated;
