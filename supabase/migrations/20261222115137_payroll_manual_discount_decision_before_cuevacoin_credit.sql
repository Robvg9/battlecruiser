-- Require an explicit owner decision before every manual or automatic salary credit.
ALTER TABLE public.bc_nomina_salarios
  ADD COLUMN IF NOT EXISTS decision_descuento text NOT NULL DEFAULT 'PENDIENTE',
  ADD COLUMN IF NOT EXISTS decision_descuento_en timestamptz,
  ADD COLUMN IF NOT EXISTS decision_descuento_por uuid REFERENCES public.usuarios(id);

DO $constraint$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='public.bc_nomina_salarios'::regclass
      AND conname='bc_nomina_salarios_decision_descuento_check'
  ) THEN
    ALTER TABLE public.bc_nomina_salarios
      ADD CONSTRAINT bc_nomina_salarios_decision_descuento_check
      CHECK (decision_descuento IN ('PENDIENTE','CON_DESCUENTO','SIN_DESCUENTO'));
  END IF;
END;
$constraint$;

CREATE TABLE IF NOT EXISTS public.bc_nomina_descuentos_adicionales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  salary_id uuid NOT NULL UNIQUE REFERENCES public.bc_nomina_salarios(id),
  monto numeric(14,2) NOT NULL CHECK (monto > 0),
  idempotency_key uuid NOT NULL UNIQUE,
  creado_por uuid NOT NULL REFERENCES public.usuarios(id),
  creado_en timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.bc_nomina_descuentos_adicionales ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bc_nomina_descuentos_adicionales FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS bc_nomina_descuentos_adicionales_salary_idx
  ON public.bc_nomina_descuentos_adicionales(salary_id, creado_en DESC);

CREATE OR REPLACE FUNCTION public.bc7_payroll_confirm_discount_decision(
  p_salary_id uuid,
  p_amount numeric DEFAULT NULL,
  p_idempotency_key uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_store_id uuid;
  v_salary public.bc_nomina_salarios%ROWTYPE;
  v_existing public.bc_nomina_descuentos_adicionales%ROWTYPE;
  v_discount_id uuid;
  v_old_net numeric(14,2);
  v_new_net numeric(14,2);
  v_new_discount_total numeric(14,2);
  v_actor uuid := auth.uid();
BEGIN
  PERFORM public.bc7_payroll_assert_admin();

  IF p_salary_id IS NULL THEN
    RAISE EXCEPTION 'Selecciona el salario que vas a preparar.'
      USING ERRCODE='22023';
  END IF;

  SELECT n.almacen_id
  INTO v_store_id
  FROM public.bc_nomina_salarios n
  WHERE n.id=p_salary_id;

  IF v_store_id IS NULL THEN
    RAISE EXCEPTION 'Salario no encontrado.'
      USING ERRCODE='23503';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('bc-payroll-econ:'||v_store_id::text,0));

  SELECT *
  INTO v_salary
  FROM public.bc_nomina_salarios n
  WHERE n.id=p_salary_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Salario no encontrado.'
      USING ERRCODE='23503';
  END IF;

  IF v_salary.estado <> 'LISTO_PARA_PAGO' THEN
    RAISE EXCEPTION 'Solo puedes decidir el descuento antes de iniciar el pago en CuevaCoin.'
      USING ERRCODE='23514';
  END IF;

  -- Safe replay after a lost response: the exact same key, salary and amount
  -- returns the already committed discount rather than applying it twice.
  IF p_amount IS NOT NULL AND p_idempotency_key IS NOT NULL THEN
    SELECT *
    INTO v_existing
    FROM public.bc_nomina_descuentos_adicionales d
    WHERE d.idempotency_key=p_idempotency_key
    FOR UPDATE;

    IF FOUND THEN
      IF v_existing.salary_id IS DISTINCT FROM p_salary_id
         OR v_existing.monto IS DISTINCT FROM round(p_amount,2) THEN
        RAISE EXCEPTION 'La referencia ya se utilizó con otros datos.'
          USING ERRCODE='23505';
      END IF;

      RETURN jsonb_build_object(
        'ok',true,'repetido',true,'decision','CON_DESCUENTO',
        'descuento',v_existing.monto,
        'salario_neto',v_salary.salario_neto,
        'id',v_existing.id
      );
    END IF;
  END IF;

  IF v_salary.decision_descuento <> 'PENDIENTE' THEN
    IF p_amount IS NULL AND v_salary.decision_descuento='SIN_DESCUENTO' THEN
      RETURN jsonb_build_object(
        'ok',true,'repetido',true,'decision','SIN_DESCUENTO',
        'salario_neto',v_salary.salario_neto
      );
    END IF;
    RAISE EXCEPTION 'La decisión sobre este salario ya fue registrada.'
      USING ERRCODE='23514';
  END IF;

  IF p_amount IS NULL THEN
    IF p_idempotency_key IS NOT NULL THEN
      RAISE EXCEPTION 'No se necesita una referencia para continuar sin descuento.'
        USING ERRCODE='22023';
    END IF;

    UPDATE public.bc_nomina_salarios
    SET decision_descuento='SIN_DESCUENTO',
        decision_descuento_en=now(),
        decision_descuento_por=v_actor,
        snapshot=snapshot || jsonb_build_object(
          'decision_descuento','SIN_DESCUENTO',
          'decision_descuento_en',now()
        ),
        actualizado_en=now()
    WHERE id=p_salary_id;

    INSERT INTO public.turno_eventos(
      turno_id, turno_sesion_id, actor_user_id, tipo, payload
    ) VALUES (
      v_salary.turno_id,
      v_salary.sucesor_sesion_id,
      v_actor,
      'NOMINA_DESCUENTO_CONFIRMADO_SIN_APLICAR',
      jsonb_build_object(
        'salary_id',p_salary_id,
        'salario_neto',v_salary.salario_neto,
        'decision','SIN_DESCUENTO'
      )
    );

    RETURN jsonb_build_object(
      'ok',true,'decision','SIN_DESCUENTO',
      'descuento',0,'salario_neto',v_salary.salario_neto
    );
  END IF;

  IF p_amount <= 0
     OR p_amount <> round(p_amount,2)
     OR p_amount >= v_salary.salario_neto
     OR v_salary.salario_neto IS NULL
     OR v_salary.salario_neto <= 0
     OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'Introduce un descuento positivo, con hasta dos decimales, inferior al salario neto.'
      USING ERRCODE='22023';
  END IF;

  v_old_net:=v_salary.salario_neto;
  v_new_net:=round(v_old_net-p_amount,2);
  v_new_discount_total:=round(v_salary.descuentos_aprobados+p_amount,2);

  INSERT INTO public.bc_nomina_descuentos_adicionales(
    salary_id,monto,idempotency_key,creado_por
  ) VALUES (
    p_salary_id,round(p_amount,2),p_idempotency_key,v_actor
  )
  RETURNING id INTO v_discount_id;

  UPDATE public.bc_nomina_salarios
  SET descuentos_aprobados=v_new_discount_total,
      salario_neto=v_new_net,
      decision_descuento='CON_DESCUENTO',
      decision_descuento_en=now(),
      decision_descuento_por=v_actor,
      snapshot=snapshot || jsonb_build_object(
        'descuentos_aprobados',v_new_discount_total,
        'salario_neto',v_new_net,
        'descuento_adicional',jsonb_build_object(
          'id',v_discount_id,
          'monto',round(p_amount,2),
          'creado_en',now()
        ),
        'decision_descuento','CON_DESCUENTO',
        'decision_descuento_en',now()
      ),
      actualizado_en=now()
  WHERE id=p_salary_id;

  INSERT INTO public.turno_eventos(
    turno_id, turno_sesion_id, actor_user_id, tipo, payload
  ) VALUES (
    v_salary.turno_id,
    v_salary.sucesor_sesion_id,
    v_actor,
    'NOMINA_DESCUENTO_ADICIONAL_APLICADO',
    jsonb_build_object(
      'salary_id',p_salary_id,
      'descuento_id',v_discount_id,
      'monto',round(p_amount,2),
      'salario_neto_anterior',v_old_net,
      'salario_neto_nuevo',v_new_net,
      'decision','CON_DESCUENTO'
    )
  );

  RETURN jsonb_build_object(
    'ok',true,'decision','CON_DESCUENTO',
    'descuento',round(p_amount,2),
    'salario_neto_anterior',v_old_net,
    'salario_neto',v_new_net,
    'id',v_discount_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.bc7_payroll_confirm_discount_decision(uuid,numeric,uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bc7_payroll_confirm_discount_decision(uuid,numeric,uuid)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.bc7_payroll_list_salaries()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_result jsonb;
BEGIN
  PERFORM public.bc7_payroll_assert_admin();
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id',n.id,'turno_id',n.turno_id,'almacen_id',n.almacen_id,'almacen_nombre',a.nombre,
    'usuario_id',n.usuario_id,'empleado_nombre',u.nombre,'fecha_inicio',n.fecha_inicio,
    'fecha_fin',n.fecha_fin,'ventas_total',n.ventas_total,'porcentaje_resumen',n.porcentaje_resumen,
    'salario_bruto',n.salario_bruto,'descuentos_aprobados',n.descuentos_aprobados,
    'salario_neto',n.salario_neto,'estado',n.estado,'snapshot',n.snapshot,
    'decision_descuento',n.decision_descuento,
    'decision_descuento_en',n.decision_descuento_en,
    'descuento_adicional_monto',d.monto,
    'descuento_adicional_en',d.creado_en,
    'sucesor_turno_id',n.sucesor_turno_id,'sucesor_sesion_id',n.sucesor_sesion_id,
    'validado_en',n.validado_en,'cc_vinculado',m.cc_perfil_id IS NOT NULL AND m.activo,
    'cc_perfil_id',m.cc_perfil_id,'cuevacoin_transaccion_id',n.cuevacoin_transaccion_id,
    'pagado_en',n.pagado_en,'ultimo_error',n.ultimo_error,
    'sucesor_almacen',sa.nombre,'sucesor_empleado',su.nombre,'sucesor_fecha',sp.fecha
  ) ORDER BY n.creado_en DESC,n.fecha_inicio DESC),'[]'::jsonb)
  INTO v_result
  FROM public.bc_nomina_salarios n
  JOIN public.usuarios u ON u.id=n.usuario_id
  JOIN public.almacenes a ON a.id=n.almacen_id
  LEFT JOIN public.bc_cuevacoin_vinculos m ON m.bc_usuario_id=n.usuario_id AND m.activo
  LEFT JOIN public.turnos st ON st.id=n.sucesor_turno_id
  LEFT JOIN public.almacenes sa ON sa.id=st.almacen_id
  LEFT JOIN public.turno_sesiones ss ON ss.id=n.sucesor_sesion_id
  LEFT JOIN public.turno_jornada_programacion sp ON sp.id=ss.jornada_programacion_id
  LEFT JOIN public.usuarios su ON su.id=sp.responsable_id
  LEFT JOIN public.bc_nomina_descuentos_adicionales d ON d.salary_id=n.id;
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.bc7_payroll_begin_credit(p_salary_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE n public.bc_nomina_salarios%ROWTYPE;v_mapping uuid;
BEGIN
 PERFORM public.bc7_payroll_assert_admin();
 SELECT * INTO n FROM public.bc_nomina_salarios WHERE id=p_salary_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Pago salarial no encontrado.' USING ERRCODE='23503'; END IF;

 PERFORM pg_advisory_xact_lock(hashtextextended('bc-payroll-econ:'||n.almacen_id::text,0));
 SELECT * INTO n FROM public.bc_nomina_salarios WHERE id=p_salary_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Pago salarial no encontrado.' USING ERRCODE='23503'; END IF;

 IF n.estado IN ('LISTO_PARA_PAGO','PROCESANDO')
    AND n.decision_descuento='PENDIENTE' THEN
   RAISE EXCEPTION 'Antes de acreditar, decide si aplicarás un descuento o continuarás sin descuento.'
     USING ERRCODE='23514';
 END IF;

 IF n.estado<>'PAGADO' AND EXISTS(
   SELECT 1 FROM public.bc_payroll_economic_policy c
   WHERE c.almacen_id=n.almacen_id AND n.fecha_inicio>=c.inicio
 ) AND NOT EXISTS(
   SELECT 1 FROM public.bc_payroll_economic_resolution r
   WHERE r.salario_id=n.id AND r.estado='RESUELTO'
 ) THEN
   RAISE EXCEPTION 'Compensación económica pendiente; no se puede acreditar.'
     USING ERRCODE='23514';
 END IF;

 IF n.estado IN ('LISTO_PARA_PAGO','PROCESANDO') THEN
   SELECT cc_perfil_id INTO v_mapping
   FROM public.bc_cuevacoin_vinculos
   WHERE bc_usuario_id=n.usuario_id AND activo
   FOR SHARE;

   IF v_mapping IS NULL THEN
     RAISE EXCEPTION 'Falta confirmar el vínculo CuevaCoin.' USING ERRCODE='23514';
   END IF;

   IF (n.estado='PROCESANDO' AND n.cuevacoin_perfil_id IS NULL)
      OR (n.cuevacoin_perfil_id IS NOT NULL AND n.cuevacoin_perfil_id IS DISTINCT FROM v_mapping) THEN
     RAISE EXCEPTION 'Beneficiario salarial cambió o no está certificado; concilia el intento original antes de reintentar.'
       USING ERRCODE='23514';
   END IF;
 END IF;

 RETURN public.bc7_payroll_begin_credit_before_economic(p_salary_id);
END;
$function$;

REVOKE ALL ON FUNCTION public.bc7_payroll_confirm_discount_decision(uuid,numeric,uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bc7_payroll_confirm_discount_decision(uuid,numeric,uuid)
  TO authenticated;
