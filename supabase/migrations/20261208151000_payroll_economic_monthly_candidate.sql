-- Candidate: monthly economic settlement with opt-in cutover and durable allocations.
-- No historical payment backfill. New policies are inactive until explicit ADMIN activation.
CREATE TABLE public.bc_payroll_economic_policy (
  almacen_id uuid PRIMARY KEY REFERENCES public.almacenes(id),
  inicio date NOT NULL,
  saldo_inicial numeric(14,2) NOT NULL,
  motivo text NOT NULL CHECK (length(btrim(motivo)) >= 5),
  actor uuid NOT NULL,
  creado_en timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.bc_payroll_economic_turn (
  turno_id uuid PRIMARY KEY REFERENCES public.turnos(id),
  almacen_id uuid NOT NULL REFERENCES public.bc_payroll_economic_policy(almacen_id),
  fecha_inicio date NOT NULL, fecha_fin date NOT NULL,
  diferencia numeric(14,2),
  valido boolean NOT NULL,
  evidencia jsonb NOT NULL,
  creado_en timestamptz NOT NULL DEFAULT now(),
  CHECK (fecha_fin>=fecha_inicio),
  CHECK (NOT valido OR diferencia IS NOT NULL)
);
CREATE TABLE public.bc_payroll_economic_surplus (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  almacen_id uuid NOT NULL REFERENCES public.bc_payroll_economic_policy(almacen_id),
  turno_id uuid UNIQUE REFERENCES public.bc_payroll_economic_turn(turno_id),
  fecha date NOT NULL,
  importe numeric(14,2) NOT NULL CHECK (importe>0),
  reservado_apertura numeric(14,2) NOT NULL DEFAULT 0 CHECK(reservado_apertura>=0 AND reservado_apertura<=importe),
  creado_en timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX bc_payroll_economic_one_opening_surplus
  ON public.bc_payroll_economic_surplus(almacen_id) WHERE turno_id IS NULL;
CREATE TABLE public.bc_payroll_economic_resolution (
  salario_id uuid PRIMARY KEY REFERENCES public.bc_nomina_salarios(id),
  turno_id uuid NOT NULL REFERENCES public.turnos(id),
  sucesor_turno_id uuid NOT NULL REFERENCES public.turnos(id),
  diferencia numeric(14,2), saldo_sucesor numeric(14,2),
  descuento_previo_faltante numeric(14,2) NOT NULL DEFAULT 0 CHECK(descuento_previo_faltante>=0),
  compensacion numeric(14,2) NOT NULL DEFAULT 0 CHECK(compensacion>=0),
  descuento_automatico numeric(14,2) NOT NULL DEFAULT 0 CHECK(descuento_automatico>=0),
  estado text NOT NULL CHECK(estado IN ('REVISION','RESUELTO')),
  razon text NOT NULL,
  revisado_por uuid, motivo_revision text,
  actualizado_en timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.bc_payroll_economic_allocation (
  salario_id uuid NOT NULL REFERENCES public.bc_payroll_economic_resolution(salario_id),
  sobrante_id uuid NOT NULL REFERENCES public.bc_payroll_economic_surplus(id),
  importe numeric(14,2) NOT NULL CHECK(importe>0),
  creado_en timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(salario_id,sobrante_id)
);
CREATE INDEX bc_payroll_economic_alloc_source ON public.bc_payroll_economic_allocation(sobrante_id);
CREATE INDEX bc_payroll_economic_turn_store_date ON public.bc_payroll_economic_turn(almacen_id,fecha_fin,turno_id);
CREATE INDEX bc_payroll_economic_surplus_store_date ON public.bc_payroll_economic_surplus(almacen_id,fecha,id);
ALTER TABLE public.bc_payroll_economic_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bc_payroll_economic_turn ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bc_payroll_economic_surplus ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bc_payroll_economic_resolution ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bc_payroll_economic_allocation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bc_payroll_economic_policy,public.bc_payroll_economic_turn,
 public.bc_payroll_economic_surplus,public.bc_payroll_economic_resolution,public.bc_payroll_economic_allocation
 FROM PUBLIC,anon,authenticated;

-- Pure calculation: signed balance and a finite, unspent surplus pool.
-- A zero payout is a review, not a fake CuevaCoin transaction.
CREATE FUNCTION public.bc7_payroll_economic_plan(
 p_difference numeric,p_successor_difference numeric,p_available numeric,p_salary_net numeric,
 p_prior_shortage_discount numeric,p_review_no_surplus boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SET search_path TO 'pg_catalog','pg_temp' AS $plan$
DECLARE v_need numeric;v_used numeric;v_discount numeric;v_reason text;
BEGIN
 IF p_difference IS NULL OR p_successor_difference IS NULL OR p_available IS NULL
   OR p_salary_net IS NULL OR p_prior_shortage_discount IS NULL
   OR p_available<0 OR p_salary_net<0 OR p_prior_shortage_discount<0
   OR p_prior_shortage_discount>greatest(p_difference,0) THEN
   RETURN jsonb_build_object('estado','REVISION','razon','EVIDENCIA_INCOMPLETA');
 END IF;
 v_need:=greatest(p_difference-p_prior_shortage_discount,0);
 v_used:=least(v_need,p_available);v_discount:=round(v_need-v_used,2);
 v_reason:=CASE
   WHEN p_difference>0 AND p_successor_difference>=0 AND NOT coalesce(p_review_no_surplus,false)
     THEN 'SUCESOR_SIN_SOBRANTE'
   WHEN v_discount>p_salary_net THEN 'FALTANTE_SUPERA_SALARIO'
   WHEN v_need>0 AND v_used=0 AND NOT coalesce(p_review_no_surplus,false) THEN 'SOBRANTE_NO_DISPONIBLE'
   WHEN p_salary_net-v_discount=0 THEN 'SALARIO_CERO_REQUIERE_LIQUIDACION'
   ELSE 'COMPENSACION_CALCULADA' END;
 RETURN jsonb_build_object('estado',CASE WHEN v_reason='COMPENSACION_CALCULADA' THEN 'RESUELTO' ELSE 'REVISION' END,
   'razon',v_reason,'faltante',v_need,'compensacion',v_used,'descuento',v_discount,
   'neto',CASE WHEN v_reason='COMPENSACION_CALCULADA' THEN round(p_salary_net-v_discount,2) ELSE NULL END);
END $plan$;
REVOKE ALL ON FUNCTION public.bc7_payroll_economic_plan(numeric,numeric,numeric,numeric,numeric,boolean) FROM PUBLIC,anon,authenticated;

-- Explicit future cutover: cannot retroactively apply the new policy to frozen salaries.
CREATE FUNCTION public.bc7_payroll_economic_activate(p_almacen_id uuid,p_inicio date,p_saldo_inicial numeric,p_motivo text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $activate$
BEGIN
 PERFORM public.bc7_payroll_assert_admin();
 IF p_almacen_id IS NULL OR p_inicio IS NULL OR p_saldo_inicial IS NULL OR length(btrim(coalesce(p_motivo,'')))<5
    OR p_inicio < (now() AT TIME ZONE 'America/Havana')::date THEN
   RAISE EXCEPTION 'Se requiere fecha de inicio no retroactiva, saldo firmado y motivo.' USING ERRCODE='23514';
 END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('bc-payroll-econ:'||p_almacen_id::text,0));
 IF EXISTS(SELECT 1 FROM public.bc_nomina_salarios n WHERE n.almacen_id=p_almacen_id AND n.fecha_fin>=p_inicio)
 OR EXISTS(SELECT 1 FROM public.bc_payroll_economic_policy c WHERE c.almacen_id=p_almacen_id) THEN
   RAISE EXCEPTION 'No se puede activar sobre salarios ya congelados ni reemplazar la política existente.' USING ERRCODE='23514';
 END IF;
 IF EXISTS(SELECT 1 FROM public.turno_jornada_programacion p WHERE p.almacen_id=p_almacen_id
   AND p.trabaja AND p.estado<>'CANCELADA' GROUP BY p.turno_id
   HAVING min(p.fecha)<p_inicio AND max(coalesce(p.fecha_fin,p.fecha))>=p_inicio) THEN
   RAISE EXCEPTION 'La fecha de activación no puede dividir un turno.' USING ERRCODE='23514';
 END IF;
 INSERT INTO public.bc_payroll_economic_policy(almacen_id,inicio,saldo_inicial,motivo,actor)
 VALUES(p_almacen_id,p_inicio,round(p_saldo_inicial,2),btrim(p_motivo),auth.uid());
 IF p_saldo_inicial<0 THEN
   INSERT INTO public.bc_payroll_economic_surplus(almacen_id,fecha,importe)
   VALUES(p_almacen_id,p_inicio,round(-p_saldo_inicial,2));
 END IF;
 RETURN jsonb_build_object('ok',true,'inicio',p_inicio,'saldo_inicial',round(p_saldo_inicial,2));
END $activate$;
REVOKE ALL ON FUNCTION public.bc7_payroll_economic_activate(uuid,date,numeric,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_payroll_economic_activate(uuid,date,numeric,text) TO authenticated;

-- Freeze authoritative approved cash evidence, not a fresh calculation or mutable catalog.
CREATE FUNCTION public.bc7_payroll_economic_capture(p_turno_id uuid)
RETURNS void LANGUAGE plpgsql SET search_path TO 'public','pg_temp' AS $capture$
DECLARE t public.turnos%ROWTYPE;c public.bc_payroll_economic_policy%ROWTYPE;
 v_start date;v_end date;v_rows integer;v_sessions integer;v_expected integer;v_difference numeric;v_reserved numeric;
 v_valid boolean;v_evidence jsonb;
BEGIN
 SELECT * INTO t FROM public.turnos WHERE id=p_turno_id AND dias_turno IS NOT NULL
    AND coalesce(estado_maestro,estado)='CERRADO';
 IF NOT FOUND THEN RETURN; END IF;
 SELECT * INTO c FROM public.bc_payroll_economic_policy WHERE almacen_id=t.almacen_id;
 IF NOT FOUND THEN RETURN; END IF;
 IF EXISTS(SELECT 1 FROM public.bc_payroll_economic_turn WHERE turno_id=t.id) THEN RETURN; END IF;
 SELECT min(fecha_inicio),max(fecha_fin),count(*) INTO v_start,v_end,v_rows
 FROM public.bc_nomina_salarios WHERE turno_id=t.id;
 IF v_rows=0 OR v_start IS NULL OR v_end IS NULL OR v_start<c.inicio THEN RETURN; END IF;
 SELECT count(*) INTO v_expected FROM public.turno_sesiones
 WHERE turno_id=t.id AND bloque='JORNADA' AND estado='COMPLETADA';
 SELECT count(DISTINCT s->>'id'),
  coalesce(bool_and(jsonb_typeof(s->'liquidacion'->'diferencia') IS NOT DISTINCT FROM 'number'
     AND s->'liquidacion'->>'calculable' IS NOT DISTINCT FROM 'true'),false),
  sum(CASE WHEN jsonb_typeof(s->'liquidacion'->'diferencia')='number'
    THEN (s->'liquidacion'->>'diferencia')::numeric END),
  coalesce(jsonb_agg(jsonb_build_object('salario_id',n.id,'sesion_id',s->>'id','diferencia',s->'liquidacion'->'diferencia')
    ORDER BY s->>'fecha',s->>'id'),'[]'::jsonb)
 INTO v_sessions,v_valid,v_difference,v_evidence
 FROM public.bc_nomina_salarios n
 CROSS JOIN LATERAL jsonb_array_elements(coalesce(n.snapshot->'sesiones','[]'::jsonb)) s
 WHERE n.turno_id=t.id;
 -- Do not assign a whole-turn shortage to multiple employees or double count a session.
 v_valid:=coalesce(v_valid,false) AND v_rows=1 AND v_sessions>0 AND v_sessions=v_expected
   AND jsonb_array_length(v_evidence)=v_sessions
   AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(v_evidence) e WHERE NOT EXISTS(
     SELECT 1 FROM public.turno_sesiones z WHERE z.turno_id=t.id AND z.almacen_id=t.almacen_id
       AND z.bloque='JORNADA' AND z.estado='COMPLETADA' AND z.id::text=e->>'sesion_id'));
 INSERT INTO public.bc_payroll_economic_turn(turno_id,almacen_id,fecha_inicio,fecha_fin,diferencia,valido,evidencia)
 VALUES(t.id,t.almacen_id,v_start,v_end,CASE WHEN v_valid THEN round(v_difference,2) END,v_valid,v_evidence);
 IF v_valid AND v_difference<0 THEN
   SELECT least(round(-v_difference,2),greatest(c.saldo_inicial-coalesce(sum(reservado_apertura),0),0)) INTO v_reserved
     FROM public.bc_payroll_economic_surplus WHERE almacen_id=t.almacen_id;
   INSERT INTO public.bc_payroll_economic_surplus(almacen_id,turno_id,fecha,importe,reservado_apertura)
   VALUES(t.almacen_id,t.id,v_end,round(-v_difference,2),v_reserved);
 END IF;
END $capture$;
REVOKE ALL ON FUNCTION public.bc7_payroll_economic_capture(uuid) FROM PUBLIC,anon,authenticated;

-- Called only under a same-warehouse transaction lock. Allocation and wage changes
-- commit together; no payment request is sent here. Retried calls cannot spend twice.
CREATE FUNCTION public.bc7_payroll_economic_resolve(p_salary_id uuid,p_review boolean DEFAULT false,
 p_prior_shortage_discount numeric DEFAULT 0,p_motivo text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path TO 'public','pg_temp' AS $resolve$
DECLARE n public.bc_nomina_salarios%ROWTYPE;a public.bc_payroll_economic_turn%ROWTYPE;
 b public.bc_payroll_economic_turn%ROWTYPE;r public.bc_payroll_economic_resolution%ROWTYPE;
 v_available numeric;v_plan jsonb;v_remaining numeric;v_take numeric;v_item record;v_reason text;
 v_comp numeric;v_discount numeric;
BEGIN
 SELECT * INTO n FROM public.bc_nomina_salarios WHERE id=p_salary_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Salario inexistente.' USING ERRCODE='23503'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('bc-payroll-econ:'||n.almacen_id::text,0));
 SELECT * INTO n FROM public.bc_nomina_salarios WHERE id=p_salary_id FOR UPDATE;
 IF n.estado IN ('PAGADO','PROCESANDO') OR n.sucesor_turno_id IS NULL THEN
   RAISE EXCEPTION 'Salario pagado, en proceso o sin sucesión validada.' USING ERRCODE='23514';
 END IF;
 SELECT * INTO r FROM public.bc_payroll_economic_resolution WHERE salario_id=n.id;
 IF FOUND AND r.estado='RESUELTO' THEN RETURN to_jsonb(r); END IF;
 IF NOT p_review AND FOUND AND r.razon<>'REVISION_ANTERIOR_PENDIENTE' THEN RETURN to_jsonb(r); END IF;
 SELECT * INTO a FROM public.bc_payroll_economic_turn WHERE turno_id=n.turno_id;
 SELECT * INTO b FROM public.bc_payroll_economic_turn WHERE turno_id=n.sucesor_turno_id;
 IF p_review AND length(btrim(coalesce(p_motivo,'')))<5 THEN
   RAISE EXCEPTION 'Se requiere motivo de revisión.' USING ERRCODE='23514';
 END IF;
 IF p_prior_shortage_discount IS NULL OR p_prior_shortage_discount<0
 OR p_prior_shortage_discount>n.descuentos_aprobados
 OR (NOT p_review AND p_prior_shortage_discount<>0) THEN
   RAISE EXCEPTION 'Descuento previo no válido.' USING ERRCODE='23514';
 END IF;
 IF NOT coalesce(a.valido,false) OR NOT coalesce(b.valido,false) OR a.almacen_id IS DISTINCT FROM n.almacen_id
 OR b.almacen_id IS DISTINCT FROM n.almacen_id OR b.fecha_inicio<=a.fecha_fin
 OR n.salario_neto IS NULL OR n.salario_bruto<n.descuentos_aprobados THEN
   v_reason:='EVIDENCIA_INCOMPLETA';
 ELSIF public.bc7_payroll_economic_has_gap(n.almacen_id,
   (SELECT inicio FROM public.bc_payroll_economic_policy WHERE almacen_id=n.almacen_id),a.fecha_inicio) THEN
   v_reason:='EVIDENCIA_ANTERIOR_INCOMPLETA';
 ELSIF EXISTS(SELECT 1 FROM public.bc_nomina_salarios earlier
   JOIN public.bc_payroll_economic_turn et ON et.turno_id=earlier.turno_id
   LEFT JOIN public.bc_payroll_economic_resolution er ON er.salario_id=earlier.id
   WHERE earlier.almacen_id=n.almacen_id AND et.fecha_fin<a.fecha_inicio
     AND earlier.estado NOT IN ('PAGADO','PROCESANDO','LISTO_PARA_PAGO')
     AND (er.estado IS DISTINCT FROM 'RESUELTO')) THEN
   v_reason:='REVISION_ANTERIOR_PENDIENTE';
 ELSIF a.diferencia>0 AND n.descuentos_aprobados>0 AND NOT p_review THEN
   v_reason:='DESCUENTOS_PREVIOS_REQUIEREN_CLASIFICACION';
 ELSE
   SELECT coalesce(sum(s.importe-s.reservado_apertura-coalesce(x.usado,0)),0) INTO v_available
   FROM public.bc_payroll_economic_surplus s
   LEFT JOIN LATERAL (SELECT sum(l.importe) usado FROM public.bc_payroll_economic_allocation l WHERE l.sobrante_id=s.id) x ON true
   WHERE s.almacen_id=n.almacen_id AND s.fecha<=b.fecha_fin;
   v_plan:=public.bc7_payroll_economic_plan(a.diferencia,b.diferencia,v_available,n.salario_neto,p_prior_shortage_discount,p_review);
   v_reason:=v_plan->>'razon';
 END IF;
 IF coalesce(v_plan->>'estado','REVISION')<>'RESUELTO' THEN
   INSERT INTO public.bc_payroll_economic_resolution(salario_id,turno_id,sucesor_turno_id,diferencia,saldo_sucesor,estado,razon,revisado_por,motivo_revision)
   VALUES(n.id,n.turno_id,n.sucesor_turno_id,a.diferencia,b.diferencia,'REVISION',v_reason,
     CASE WHEN p_review THEN auth.uid() END,p_motivo)
   ON CONFLICT(salario_id) DO UPDATE SET razon=excluded.razon,revisado_por=excluded.revisado_por,
     motivo_revision=excluded.motivo_revision,actualizado_en=now() WHERE bc_payroll_economic_resolution.estado='REVISION';
   UPDATE public.bc_nomina_salarios SET estado='REVISION_MANUAL',actualizado_en=now() WHERE id=n.id;
   RETURN jsonb_build_object('estado','REVISION','razon',v_reason,'propuesta',v_plan);
 END IF;
 v_comp:=(v_plan->>'compensacion')::numeric;v_discount:=(v_plan->>'descuento')::numeric;
 INSERT INTO public.bc_payroll_economic_resolution(salario_id,turno_id,sucesor_turno_id,diferencia,saldo_sucesor,
   descuento_previo_faltante,compensacion,descuento_automatico,estado,razon,revisado_por,motivo_revision)
 VALUES(n.id,n.turno_id,n.sucesor_turno_id,a.diferencia,b.diferencia,p_prior_shortage_discount,v_comp,v_discount,'RESUELTO',v_reason,
   CASE WHEN p_review THEN auth.uid() END,p_motivo)
 ON CONFLICT(salario_id) DO UPDATE SET descuento_previo_faltante=excluded.descuento_previo_faltante,
   compensacion=excluded.compensacion,descuento_automatico=excluded.descuento_automatico,
   estado='RESUELTO',razon=excluded.razon,revisado_por=excluded.revisado_por,motivo_revision=excluded.motivo_revision,actualizado_en=now()
 WHERE bc_payroll_economic_resolution.estado='REVISION';
 v_remaining:=v_comp;
 -- Oldest eligible credit first, including the explicitly confirmed opening surplus.
 FOR v_item IN SELECT s.id,s.importe-s.reservado_apertura-coalesce((SELECT sum(l.importe) FROM public.bc_payroll_economic_allocation l WHERE l.sobrante_id=s.id),0) disponible
   FROM public.bc_payroll_economic_surplus s WHERE s.almacen_id=n.almacen_id AND s.fecha<=b.fecha_fin
   ORDER BY s.fecha,s.turno_id NULLS FIRST,s.id
 LOOP
   EXIT WHEN v_remaining<=0;
   v_take:=least(v_remaining,v_item.disponible);
   IF v_take>0 THEN
     INSERT INTO public.bc_payroll_economic_allocation(salario_id,sobrante_id,importe) VALUES(n.id,v_item.id,v_take);
     v_remaining:=v_remaining-v_take;
   END IF;
 END LOOP;
 IF v_remaining<>0 THEN RAISE EXCEPTION 'No se pudo conciliar el saldo disponible.' USING ERRCODE='23514'; END IF;
 UPDATE public.bc_nomina_salarios SET descuentos_aprobados=descuentos_aprobados+v_discount,
   salario_neto=(v_plan->>'neto')::numeric,estado='LISTO_PARA_PAGO',actualizado_en=now(),
   snapshot=snapshot||jsonb_build_object('compensacion_faltantes',v_plan||jsonb_build_object('sucesor_turno_id',b.turno_id,
     'descuento_previo_faltante',p_prior_shortage_discount,'revisado_por',CASE WHEN p_review THEN auth.uid() END,'motivo_revision',p_motivo))
 WHERE id=n.id;
 RETURN v_plan;
END $resolve$;
REVOKE ALL ON FUNCTION public.bc7_payroll_economic_resolve(uuid,boolean,numeric,text) FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.bc7_payroll_economic_review(p_salary_id uuid,p_prior_shortage_discount numeric,p_motivo text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $review$
DECLARE v_result jsonb;v_next jsonb;v_store uuid;v_salary record;
BEGIN
 PERFORM public.bc7_payroll_assert_admin();
 IF NOT EXISTS(SELECT 1 FROM public.bc_payroll_economic_resolution r WHERE r.salario_id=p_salary_id AND r.estado='REVISION') THEN
   RAISE EXCEPTION 'No existe una revisión económica pendiente.' USING ERRCODE='23514';
 END IF;
 v_result:=public.bc7_payroll_economic_resolve(p_salary_id,true,p_prior_shortage_discount,p_motivo);
 IF v_result->>'estado'='RESUELTO' THEN
   SELECT almacen_id INTO v_store FROM public.bc_nomina_salarios WHERE id=p_salary_id;
   FOR v_salary IN SELECT n.id FROM public.bc_nomina_salarios n
      JOIN public.bc_payroll_economic_resolution r ON r.salario_id=n.id
      WHERE n.almacen_id=v_store AND n.estado='REVISION_MANUAL' AND r.estado='REVISION'
        AND r.razon='REVISION_ANTERIOR_PENDIENTE'
      ORDER BY n.fecha_inicio,n.id
   LOOP
     v_next:=public.bc7_payroll_economic_resolve(v_salary.id,false,0,NULL);
     EXIT WHEN v_next->>'estado'<>'RESUELTO';
   END LOOP;
 END IF;
 RETURN v_result;
END $review$;
REVOKE ALL ON FUNCTION public.bc7_payroll_economic_review(uuid,numeric,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_payroll_economic_review(uuid,numeric,text) TO authenticated;

-- Retain the existing physical-handover validation verbatim. The old release and
-- new economic decision occur in the SAME transaction, before any external credit.
ALTER FUNCTION public.bc7_payroll_unlock_predecessor(uuid) RENAME TO bc7_payroll_unlock_predecessor_before_economic;
REVOKE ALL ON FUNCTION public.bc7_payroll_unlock_predecessor_before_economic(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.bc7_payroll_unlock_predecessor(p_successor_turn_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $unlock$
DECLARE v_store uuid;v_count integer;n record;
BEGIN
 PERFORM public.bc7_payroll_assert_admin();
 SELECT almacen_id INTO v_store FROM public.turnos WHERE id=p_successor_turn_id;
 IF v_store IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended('bc-payroll-econ:'||v_store::text,0)); END IF;
 v_count:=public.bc7_payroll_unlock_predecessor_before_economic(p_successor_turn_id);
 IF NOT EXISTS(SELECT 1 FROM public.bc_payroll_economic_policy WHERE almacen_id=v_store) THEN RETURN v_count; END IF;
 PERFORM public.bc7_payroll_economic_capture(p_successor_turn_id);
 FOR n IN SELECT s.id,s.turno_id FROM public.bc_nomina_salarios s
   JOIN public.bc_payroll_economic_policy c ON c.almacen_id=s.almacen_id AND s.fecha_inicio>=c.inicio
   WHERE s.sucesor_turno_id=p_successor_turn_id AND s.estado IN ('LISTO_PARA_PAGO','REVISION_MANUAL')
     AND NOT EXISTS(SELECT 1 FROM public.bc_payroll_economic_resolution r WHERE r.salario_id=s.id)
   ORDER BY s.fecha_inicio,s.id
 LOOP
   PERFORM public.bc7_payroll_economic_capture(n.turno_id);
   PERFORM public.bc7_payroll_economic_resolve(n.id,false,0,NULL);
 END LOOP;
 RETURN v_count;
END $unlock$;
REVOKE ALL ON FUNCTION public.bc7_payroll_unlock_predecessor(uuid) FROM PUBLIC,anon,authenticated;
-- Existing internal trigger executes as its owner. No direct browser call is needed.

-- Defense in depth: old and new clients/Edge worker both reach this RPC.
ALTER FUNCTION public.bc7_payroll_begin_credit(uuid) RENAME TO bc7_payroll_begin_credit_before_economic;
REVOKE ALL ON FUNCTION public.bc7_payroll_begin_credit_before_economic(uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.bc7_payroll_begin_credit(p_salary_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $credit$
DECLARE n public.bc_nomina_salarios%ROWTYPE;v_mapping uuid;
BEGIN
 PERFORM public.bc7_payroll_assert_admin();
 SELECT * INTO n FROM public.bc_nomina_salarios WHERE id=p_salary_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Pago salarial no encontrado.' USING ERRCODE='23503'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('bc-payroll-econ:'||n.almacen_id::text,0));
 SELECT * INTO n FROM public.bc_nomina_salarios WHERE id=p_salary_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Pago salarial no encontrado.' USING ERRCODE='23503'; END IF;
 IF n.estado<>'PAGADO' AND EXISTS(SELECT 1 FROM public.bc_payroll_economic_policy c
   WHERE c.almacen_id=n.almacen_id AND n.fecha_inicio>=c.inicio)
   AND NOT EXISTS(SELECT 1 FROM public.bc_payroll_economic_resolution r WHERE r.salario_id=n.id AND r.estado='RESUELTO') THEN
   RAISE EXCEPTION 'Compensación económica pendiente; no se puede acreditar.' USING ERRCODE='23514';
 END IF;
 -- Freeze the payee from the first credit attempt. A changed or missing link
 -- must be reconciled by an administrator; never reuse a key for a new payee.
 IF n.estado IN ('LISTO_PARA_PAGO','PROCESANDO') THEN
   SELECT cc_perfil_id INTO v_mapping FROM public.bc_cuevacoin_vinculos
     WHERE bc_usuario_id=n.usuario_id AND activo FOR SHARE;
   IF v_mapping IS NULL THEN
     RAISE EXCEPTION 'Falta confirmar el vínculo CuevaCoin.' USING ERRCODE='23514';
   END IF;
   IF (n.estado='PROCESANDO' AND n.cuevacoin_perfil_id IS NULL)
     OR (n.cuevacoin_perfil_id IS NOT NULL AND n.cuevacoin_perfil_id IS DISTINCT FROM v_mapping) THEN
     RAISE EXCEPTION 'Beneficiario salarial cambió o no está certificado; conciliar el intento original antes de reintentar.' USING ERRCODE='23514';
   END IF;
 END IF;
 RETURN public.bc7_payroll_begin_credit_before_economic(p_salary_id);
END $credit$;
REVOKE ALL ON FUNCTION public.bc7_payroll_begin_credit(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_payroll_begin_credit(uuid) TO authenticated,service_role;

-- A missing frozen turn is not a zero difference.
CREATE FUNCTION public.bc7_payroll_economic_has_gap(p_store uuid,p_start date,p_before date)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public','pg_temp' AS $gap$
 SELECT EXISTS(SELECT 1 FROM public.turnos t
 JOIN public.turno_sesiones j ON j.turno_id=t.id AND j.bloque='JORNADA' AND j.estado='COMPLETADA'
 JOIN public.turno_jornada_programacion p ON p.turno_id=t.id AND p.trabaja AND p.estado<>'CANCELADA'
 LEFT JOIN public.bc_payroll_economic_turn et ON et.turno_id=t.id
 WHERE t.almacen_id=p_store AND t.dias_turno IS NOT NULL AND coalesce(t.estado_maestro,t.estado)='CERRADO'
 GROUP BY t.id,et.valido HAVING min(p.fecha)>=p_start AND max(coalesce(p.fecha_fin,p.fecha))<p_before AND NOT coalesce(et.valido,false));
$gap$;
REVOKE ALL ON FUNCTION public.bc7_payroll_economic_has_gap(uuid,date,date) FROM PUBLIC,anon,authenticated;

-- Admin-only monthly report. Turn belongs to month of its final operating date;
-- payments remain separately dated. Null clean profit is never presented as zero.
CREATE FUNCTION public.bc7_payroll_economic_month(p_mes date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $month$
DECLARE v_month date;v_next date;v_rows jsonb;v_policies jsonb;v_summary jsonb;v_eligible jsonb;v_coverage jsonb;
BEGIN
 PERFORM public.bc7_payroll_assert_admin();
 IF p_mes IS NULL THEN RAISE EXCEPTION 'Mes requerido.' USING ERRCODE='23514'; END IF;
 v_month:=date_trunc('month',p_mes)::date;v_next:=(v_month+interval '1 month')::date;
 SELECT coalesce(jsonb_agg(jsonb_build_object(
   'salario_id',n.id,'turno_id',n.turno_id,'almacen_id',n.almacen_id,'almacen',a.nombre,
   'dependienta',u.nombre,'fecha_inicio',n.fecha_inicio,'fecha_fin',n.fecha_fin,'salario_bruto',n.salario_bruto,
   'descuentos',n.descuentos_aprobados,'salario_neto',n.salario_neto,
   'neto_certificado',CASE WHEN n.estado IN ('LISTO_PARA_PAGO','PROCESANDO','PAGADO') THEN n.salario_neto END,
   'estado',n.estado,'pagado_en',n.pagado_en,
   'transaccion_id',n.cuevacoin_transaccion_id,'diferencia',q.diferencia,'ganancia_limpia',q.ganancia,
   'bajas_costo_estimado',q.bajas_costo,'compensacion',r.compensacion,'descuento_automatico',r.descuento_automatico,
   'descuento_previo_faltante',r.descuento_previo_faltante,'revision',r.razon,'sucesor_turno_id',n.sucesor_turno_id,
   'fuentes_compensacion',coalesce((SELECT jsonb_agg(jsonb_build_object('turno_id',s.turno_id,'fecha',s.fecha,'importe',l.importe) ORDER BY s.fecha,s.id)
      FROM public.bc_payroll_economic_allocation l JOIN public.bc_payroll_economic_surplus s ON s.id=l.sobrante_id WHERE l.salario_id=n.id),'[]'::jsonb)
 ) ORDER BY n.fecha_fin,n.turno_id,n.id),'[]'::jsonb) INTO v_rows
 FROM public.bc_nomina_salarios n JOIN public.almacenes a ON a.id=n.almacen_id JOIN public.usuarios u ON u.id=n.usuario_id
 LEFT JOIN public.bc_payroll_economic_resolution r ON r.salario_id=n.id
 LEFT JOIN LATERAL (
   SELECT CASE WHEN count(*)>0 AND bool_and(jsonb_typeof(s->'liquidacion'->'diferencia') IS NOT DISTINCT FROM 'number') THEN sum((s->'liquidacion'->>'diferencia')::numeric) END diferencia,
    CASE WHEN count(*)>0 AND bool_and(jsonb_typeof(s->'liquidacion'->'ganancia_limpia') IS NOT DISTINCT FROM 'number') THEN sum((s->'liquidacion'->>'ganancia_limpia')::numeric) END ganancia,
    CASE WHEN count(*)>0 AND bool_and(bl.completo) THEN sum(bl.costo) END bajas_costo
   FROM jsonb_array_elements(coalesce(n.snapshot->'sesiones','[]'::jsonb)) s
   LEFT JOIN LATERAL (
     SELECT count(*)>0 AND coalesce(bool_and(jsonb_typeof(l->'bajas_aprobadas') IS NOT DISTINCT FROM 'number' AND
       ((l->>'bajas_aprobadas')::numeric=0 OR jsonb_typeof(l->'costo_unitario_estimado') IS NOT DISTINCT FROM 'number')),false) completo,
       sum(CASE WHEN jsonb_typeof(l->'bajas_aprobadas')='number' AND (l->>'bajas_aprobadas')::numeric=0 THEN 0
         WHEN jsonb_typeof(l->'bajas_aprobadas')='number' AND jsonb_typeof(l->'costo_unitario_estimado')='number'
         THEN (l->>'bajas_aprobadas')::numeric*(l->>'costo_unitario_estimado')::numeric END) costo
     FROM jsonb_array_elements(coalesce(s->'liquidacion'->'lineas','[]'::jsonb)) l
   ) bl ON true
 ) q ON true
 WHERE n.fecha_fin>=v_month AND n.fecha_fin<v_next;
 SELECT coalesce(jsonb_agg(jsonb_build_object('almacen_id',c.almacen_id,'almacen',a.nombre,'inicio',c.inicio,'saldo_inicial',c.saldo_inicial,
  'saldo_apertura',CASE WHEN v_month>=c.inicio AND NOT public.bc7_payroll_economic_has_gap(c.almacen_id,c.inicio,v_month) THEN c.saldo_inicial+
    coalesce((SELECT sum(t.diferencia) FROM public.bc_payroll_economic_turn t WHERE t.almacen_id=c.almacen_id AND t.fecha_fin<v_month),0)-
    coalesce((SELECT sum(r.descuento_previo_faltante+r.descuento_automatico) FROM public.bc_payroll_economic_resolution r
      JOIN public.bc_payroll_economic_turn t ON t.turno_id=r.turno_id WHERE t.almacen_id=c.almacen_id AND t.fecha_fin<v_month AND r.estado='RESUELTO'),0) END,
  'saldo_cierre',CASE WHEN c.inicio<v_next AND NOT public.bc7_payroll_economic_has_gap(c.almacen_id,c.inicio,v_next) AND NOT EXISTS(SELECT 1 FROM public.bc_payroll_economic_turn t
      WHERE t.almacen_id=c.almacen_id AND t.fecha_fin<v_next AND NOT t.valido) THEN c.saldo_inicial+
    coalesce((SELECT sum(t.diferencia) FROM public.bc_payroll_economic_turn t WHERE t.almacen_id=c.almacen_id AND t.fecha_fin<v_next),0)-
    coalesce((SELECT sum(r.descuento_previo_faltante+r.descuento_automatico) FROM public.bc_payroll_economic_resolution r
      JOIN public.bc_payroll_economic_turn t ON t.turno_id=r.turno_id WHERE t.almacen_id=c.almacen_id AND t.fecha_fin<v_next AND r.estado='RESUELTO'),0) END,
  'sobrante_disponible',coalesce((SELECT sum(s.importe-s.reservado_apertura-coalesce((SELECT sum(l.importe) FROM public.bc_payroll_economic_allocation l WHERE l.sobrante_id=s.id),0))
    FROM public.bc_payroll_economic_surplus s WHERE s.almacen_id=c.almacen_id AND s.fecha<v_next),0)
 ) ORDER BY a.nombre),'[]'::jsonb) INTO v_policies
 FROM public.bc_payroll_economic_policy c JOIN public.almacenes a ON a.id=c.almacen_id WHERE c.inicio<v_next;
 SELECT jsonb_build_object('jornadas',count(DISTINCT x->>'turno_id'),'salarios',count(*),
   'salario_bruto',coalesce(sum((x->>'salario_bruto')::numeric),0),'descuentos',coalesce(sum((x->>'descuentos')::numeric),0),
   'salario_neto',CASE WHEN bool_and(x->>'salario_neto' IS NOT NULL) THEN sum((x->>'salario_neto')::numeric) END,
   'pagados',count(*) FILTER(WHERE x->>'estado'='PAGADO'),
   'salario_pagado',coalesce(sum((x->>'salario_neto')::numeric) FILTER(WHERE x->>'estado'='PAGADO'),0),
   'neto_listo',coalesce(sum((x->>'neto_certificado')::numeric) FILTER(WHERE x->>'estado' IN ('LISTO_PARA_PAGO','PROCESANDO')),0),
   'salarios_retenidos',count(*) FILTER(WHERE x->>'estado' IN ('RETENIDO','REVISION_MANUAL')),
   'neto_retenido_provisional',coalesce(sum((x->>'salario_neto')::numeric) FILTER(WHERE x->>'estado' IN ('RETENIDO','REVISION_MANUAL')),0),
   'descuentos_automaticos',coalesce(sum((x->>'descuento_automatico')::numeric),0),
   'ganancia_limpia',CASE WHEN count(*)>0 AND bool_and(x->>'ganancia_limpia' IS NOT NULL) THEN sum((x->>'ganancia_limpia')::numeric) END,
   'bajas_costo_estimado',CASE WHEN count(*)>0 AND bool_and(x->>'bajas_costo_estimado' IS NOT NULL) THEN sum((x->>'bajas_costo_estimado')::numeric) END,
   'diferencia',CASE WHEN count(*)>0 AND bool_and(x->>'diferencia' IS NOT NULL) THEN sum((x->>'diferencia')::numeric) END)
 INTO v_summary FROM jsonb_array_elements(v_rows) x;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'nombre',a.nombre,
   'inicio_minimo',greatest((now() AT TIME ZONE 'America/Havana')::date,
    coalesce((SELECT max(n.fecha_fin)+1 FROM public.bc_nomina_salarios n WHERE n.almacen_id=a.id),(now() AT TIME ZONE 'America/Havana')::date))) ORDER BY a.nombre),'[]'::jsonb)
 INTO v_eligible FROM public.almacenes a WHERE a.activo AND NOT EXISTS(
   SELECT 1 FROM public.bc_payroll_economic_policy c WHERE c.almacen_id=a.id);
 -- Coverage includes approved closed turns, not merely frozen wage rows.
 WITH closed AS (
   SELECT t.id,max(coalesce(p.fecha_fin,p.fecha)) fecha_fin
   FROM public.turnos t JOIN public.turno_jornada_programacion p ON p.turno_id=t.id
   WHERE t.dias_turno IS NOT NULL AND coalesce(t.estado_maestro,t.estado)='CERRADO'
     AND p.trabaja AND p.estado<>'CANCELADA'
     AND EXISTS(SELECT 1 FROM public.turno_sesiones j WHERE j.turno_id=t.id AND j.bloque='JORNADA' AND j.estado='COMPLETADA')
   GROUP BY t.id
 ), covered AS (
   SELECT c.id,EXISTS(SELECT 1 FROM public.bc_nomina_salarios n WHERE n.turno_id=c.id AND n.fecha_fin>=v_month AND n.fecha_fin<v_next) congelado
   FROM closed c WHERE c.fecha_fin>=v_month AND c.fecha_fin<v_next
 )
 SELECT jsonb_build_object('turnos_aprobados',count(*),'turnos_sin_nomina',count(*) FILTER(WHERE NOT congelado),
    'turnos_con_nomina',count(*) FILTER(WHERE congelado)) INTO v_coverage FROM covered;
 RETURN jsonb_build_object('mes',v_month,'filas',v_rows,'resumen',v_summary,'cobertura',v_coverage,'almacenes',v_policies,'almacenes_configurables',v_eligible,'criterio_mes','fecha_fin_turno','criterio_saldo','recalculado_con_resoluciones_actuales');
END $month$;
REVOKE ALL ON FUNCTION public.bc7_payroll_economic_month(date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_payroll_economic_month(date) TO authenticated;

-- Serialize activation and wage snapshot/settlement for the same warehouse.
CREATE OR REPLACE FUNCTION public.bc7_payroll_on_turn_approved()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $approve$
BEGIN
 IF NEW.dias_turno IS NOT NULL
   AND coalesce(NEW.estado_maestro,NEW.estado)='CERRADO'
   AND coalesce(OLD.estado_maestro,OLD.estado) IS DISTINCT FROM 'CERRADO'
   AND EXISTS(SELECT 1 FROM public.turno_sesiones s WHERE s.turno_id=NEW.id AND s.bloque='JORNADA') THEN
   PERFORM pg_advisory_xact_lock(hashtextextended('bc-payroll-econ:'||NEW.almacen_id::text,0));
   PERFORM public.bc7_payroll_snapshot_turn(NEW.id);
   PERFORM public.bc7_payroll_unlock_predecessor(NEW.id);
 END IF;
 RETURN NEW;
END $approve$;
REVOKE ALL ON FUNCTION public.bc7_payroll_on_turn_approved() FROM PUBLIC,anon,authenticated;

-- Preserve the first payroll expense request, including the original wallet destination.
-- Keep the same permission checks and lock order as the canonical Jornada expense RPC.
CREATE OR REPLACE FUNCTION public.bc7_payroll_registrar_gasto_jornada(
 p_turno_sesion_id uuid,p_categoria text,p_beneficiario_usuario_id uuid,
 p_concepto text,p_monto numeric,p_descripcion text,p_idempotency_key uuid
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_temp' AS $expense$
DECLARE
 v_category text:=upper(coalesce(p_categoria,'OTROS'));
 v_uid uuid:=auth.uid();v_id uuid;v_prior uuid;v_existing public.gastos%ROWTYPE;
 v_mapping public.bc_cuevacoin_vinculos%ROWTYPE;
BEGIN
 IF v_uid IS NULL OR NOT public.tiene_permiso('gastos','crear') THEN
   RAISE EXCEPTION 'No tienes permiso para registrar gastos.' USING ERRCODE='42501';
 END IF;
 IF v_category NOT IN ('OTROS','SALARIOS','UTILES_DE_LA_CAFETERIA') OR p_idempotency_key IS NULL
    OR p_concepto IS NULL OR btrim(p_concepto)='' OR p_monto IS NULL OR p_monto<=0 THEN
   RAISE EXCEPTION 'Datos de gasto inválidos.' USING ERRCODE='22023';
 END IF;
 IF (v_category='SALARIOS' AND p_beneficiario_usuario_id IS NULL)
    OR (v_category<>'SALARIOS' AND p_beneficiario_usuario_id IS NOT NULL) THEN
   RAISE EXCEPTION 'Solo SALARIOS requiere beneficiario.' USING ERRCODE='22023';
 END IF;
 PERFORM public.bc7_validar_tramo_responsable_jornada(p_turno_sesion_id);
 PERFORM public.bc7_validar_bloque_abierto_jornada(p_turno_sesion_id,'gastos',p_idempotency_key);
 PERFORM pg_advisory_xact_lock(hashtextextended(v_uid::text||':'||p_idempotency_key::text,0));
 SELECT id INTO v_prior FROM public.gastos WHERE idempotency_key=p_idempotency_key AND creado_por=v_uid LIMIT 1 FOR UPDATE;
 v_id:=public.bc7_registrar_gasto_jornada(p_turno_sesion_id,p_concepto,p_monto,p_descripcion,p_idempotency_key);
 SELECT * INTO STRICT v_existing FROM public.gastos WHERE id=v_id FOR UPDATE;
 IF v_existing.concepto IS DISTINCT FROM btrim(p_concepto)
    OR v_existing.monto IS DISTINCT FROM p_monto
    OR v_existing.descripcion IS DISTINCT FROM nullif(btrim(coalesce(p_descripcion,'')),'') THEN
   RAISE EXCEPTION 'La clave pertenece a un gasto con otros datos.' USING ERRCODE='23505';
 END IF;
 IF v_prior IS NOT NULL THEN
   IF v_existing.id IS DISTINCT FROM v_prior OR v_existing.categoria_nomina IS DISTINCT FROM v_category
      OR v_existing.beneficiario_usuario_id IS DISTINCT FROM p_beneficiario_usuario_id THEN
     RAISE EXCEPTION 'La clave pertenece a otro tipo de gasto o beneficiario; requiere revisión.' USING ERRCODE='23505';
   END IF;
   -- Exact replay: do not touch state, wallet mapping, timestamp or receipt.
   RETURN v_id;
 END IF;
 IF v_existing.categoria_nomina<>'LEGACY' OR v_existing.estado<>'PENDIENTE' THEN
   RAISE EXCEPTION 'El gasto no es un registro nuevo pendiente.' USING ERRCODE='23514';
 END IF;
 IF v_category='SALARIOS' THEN
   SELECT * INTO v_mapping FROM public.bc_cuevacoin_vinculos
    WHERE bc_usuario_id=p_beneficiario_usuario_id AND activo FOR SHARE;
   IF NOT FOUND THEN RAISE EXCEPTION 'La persona aún no tiene una cuenta CuevaCoin confirmada.' USING ERRCODE='23514'; END IF;
 END IF;
 PERFORM set_config('bc.payroll_internal_write','1',true);
 UPDATE public.gastos SET categoria_nomina=v_category,beneficiario_usuario_id=p_beneficiario_usuario_id,
   cuevacoin_perfil_id=CASE WHEN v_category='SALARIOS' THEN v_mapping.cc_perfil_id END,
   cuevacoin_pago_estado=CASE WHEN v_category='SALARIOS' THEN 'PENDIENTE' ELSE 'NO_APLICA' END
 WHERE id=v_id;
 RETURN v_id;
END $expense$;
REVOKE ALL ON FUNCTION public.bc7_payroll_registrar_gasto_jornada(uuid,text,uuid,text,numeric,text,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_payroll_registrar_gasto_jornada(uuid,text,uuid,text,numeric,text,uuid) TO authenticated;
