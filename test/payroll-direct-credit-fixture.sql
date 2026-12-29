CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE SCHEMA IF NOT EXISTS auth;
DO $$ BEGIN
  CREATE ROLE anon NOLOGIN;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  CREATE ROLE authenticated NOLOGIN;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE OR REPLACE FUNCTION auth.uid()
RETURNS uuid
LANGUAGE sql STABLE
AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
$$;

CREATE TABLE public.bc_nomina_salarios(
  id uuid PRIMARY KEY,
  almacen_id uuid NOT NULL,
  turno_id uuid NOT NULL,
  sucesor_turno_id uuid,
  fecha_inicio date NOT NULL,
  fecha_fin date NOT NULL,
  estado text NOT NULL,
  pagado_en timestamptz,
  cuevacoin_transaccion_id uuid,
  decision_descuento text NOT NULL DEFAULT 'PENDIENTE',
  decision_descuento_en timestamptz,
  decision_descuento_por uuid,
  descuentos_aprobados numeric(14,2) NOT NULL DEFAULT 0,
  salario_bruto numeric(14,2) NOT NULL,
  salario_neto numeric(14,2) NOT NULL,
  snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  actualizado_en timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.bc_payroll_economic_policy(almacen_id uuid PRIMARY KEY);

CREATE TABLE public.bc_payroll_economic_resolution(
  salario_id uuid PRIMARY KEY,
  turno_id uuid NOT NULL,
  sucesor_turno_id uuid,
  diferencia numeric(14,2),
  saldo_sucesor numeric(14,2),
  descuento_previo_faltante numeric(14,2) NOT NULL DEFAULT 0,
  compensacion numeric(14,2) NOT NULL DEFAULT 0,
  descuento_automatico numeric(14,2) NOT NULL DEFAULT 0,
  estado text NOT NULL,
  razon text,
  revisado_por uuid,
  motivo_revision text,
  actualizado_en timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.bc_nomina_descuentos_adicionales(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  salary_id uuid NOT NULL UNIQUE,
  monto numeric(14,2) NOT NULL CHECK(monto>0),
  idempotency_key uuid NOT NULL UNIQUE,
  creado_por uuid
);

CREATE TABLE public.bc_payroll_economic_surplus(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  almacen_id uuid NOT NULL,
  turno_id uuid UNIQUE,
  fecha date NOT NULL,
  importe numeric(14,2) NOT NULL,
  reservado_apertura numeric(14,2) NOT NULL DEFAULT 0
);

CREATE TABLE public.bc_payroll_economic_allocation(
  salario_id uuid NOT NULL,
  sobrante_id uuid NOT NULL,
  importe numeric(14,2) NOT NULL
);

CREATE TABLE public.bc_payroll_economic_turn(
  turno_id uuid PRIMARY KEY,
  almacen_id uuid NOT NULL,
  fecha_fin date NOT NULL,
  diferencia numeric(14,2) NOT NULL,
  valido boolean NOT NULL DEFAULT true,
  evidencia jsonb NOT NULL DEFAULT '[]'::jsonb
);

CREATE TABLE public.turno_eventos(
  id bigserial PRIMARY KEY,
  turno_id uuid NOT NULL,
  turno_sesion_id uuid,
  actor_user_id uuid,
  tipo text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE public.bc7_test_preview(
  salary_id uuid PRIMARY KEY,
  estado text NOT NULL DEFAULT 'RESUELTO',
  razon text,
  diferencia numeric(14,2) NOT NULL,
  diferencia_sucesora numeric(14,2) NOT NULL DEFAULT 0,
  sobrante_disponible numeric(14,2) NOT NULL DEFAULT 0,
  cobertura_hasta date NOT NULL
);

CREATE OR REPLACE FUNCTION public.bc7_payroll_assert_admin()
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'admin required' USING ERRCODE='42501';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION public.bc7_payroll_economic_preview(
  p_salary_id uuid,
  p_prior_shortage_discount numeric DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
AS $$
DECLARE p public.bc7_test_preview%ROWTYPE;
BEGIN
  SELECT * INTO p FROM public.bc7_test_preview WHERE salary_id=p_salary_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'preview fixture missing' USING ERRCODE='23503';
  END IF;
  RETURN jsonb_build_object(
    'estado',p.estado,
    'razon',p.razon,
    'diferencia',p.diferencia,
    'diferencia_sucesora',p.diferencia_sucesora,
    'sobrante_disponible',p.sobrante_disponible,
    'cobertura_hasta',p.cobertura_hasta,
    'propuesta',jsonb_build_object('estado',p.estado,'descuento',greatest(p.diferencia-p.sobrante_disponible,0))
  );
END
$$;

CREATE OR REPLACE FUNCTION public.bc7_payroll_confirm_discount_decision(
  p_salary_id uuid,
  p_amount numeric DEFAULT NULL,
  p_idempotency_key uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_salary public.bc_nomina_salarios%ROWTYPE;
  v_diff numeric(14,2);
BEGIN
  PERFORM public.bc7_payroll_assert_admin();
  SELECT * INTO v_salary FROM public.bc_nomina_salarios WHERE id=p_salary_id FOR UPDATE;
  IF v_salary.estado<>'LISTO_PARA_PAGO' OR v_salary.decision_descuento<>'PENDIENTE' THEN
    RAISE EXCEPTION 'salary not ready for discount decision' USING ERRCODE='23514';
  END IF;

  IF p_amount IS NULL THEN
    UPDATE public.bc_nomina_salarios
      SET decision_descuento='SIN_DESCUENTO',decision_descuento_en=now(),
          decision_descuento_por=auth.uid(),actualizado_en=now()
      WHERE id=p_salary_id;
    RETURN jsonb_build_object('ok',true,'decision','SIN_DESCUENTO','descuento',0);
  END IF;

  IF p_amount<=0 OR p_amount>=v_salary.salario_neto OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'invalid manual discount' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.bc_nomina_descuentos_adicionales(salary_id,monto,idempotency_key,creado_por)
  VALUES(p_salary_id,p_amount,p_idempotency_key,auth.uid());

  UPDATE public.bc_nomina_salarios
    SET descuentos_aprobados=round(descuentos_aprobados+p_amount,2),
        salario_neto=round(salario_neto-p_amount,2),
        decision_descuento='CON_DESCUENTO',decision_descuento_en=now(),
        decision_descuento_por=auth.uid(),actualizado_en=now()
    WHERE id=p_salary_id
    RETURNING * INTO v_salary;

  UPDATE public.bc_payroll_economic_turn
    SET diferencia=round(diferencia-p_amount,2)
    WHERE turno_id=v_salary.turno_id
    RETURNING diferencia INTO v_diff;

  IF v_diff<0 THEN
    INSERT INTO public.bc_payroll_economic_surplus(almacen_id,turno_id,fecha,importe,reservado_apertura)
    VALUES(v_salary.almacen_id,v_salary.turno_id,current_date,abs(v_diff),0)
    ON CONFLICT(turno_id) DO UPDATE SET importe=excluded.importe;
  END IF;

  RETURN jsonb_build_object('ok',true,'decision','CON_DESCUENTO','descuento',p_amount,'salario_neto',v_salary.salario_neto);
END
$$;
