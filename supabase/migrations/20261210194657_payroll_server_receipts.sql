-- F-04: a payroll transition is accepted only with a receipt signed by the
-- trusted CuevaCoin bridge after it verifies the completed idempotency row.
-- This uses a dedicated key, separate from the employee archive protocol.
CREATE TABLE private.bc_payroll_bridge_key (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  secret bytea NOT NULL CHECK(octet_length(secret)=32)
);
ALTER TABLE private.bc_payroll_bridge_key ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.bc_payroll_bridge_key FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION private.bc_payroll_assert_receipt(
  p_action text,p_operation_id uuid,p_cc_transaccion_id uuid,p_receipt text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,pg_temp AS $f$
DECLARE
  v_key bytea;
  v_expected bytea;
  v_user_id uuid;
  v_cc_profile_id uuid;
  v_amount numeric;
  v_idempotency_key uuid;
  v_reference text;
  v_cc_type text;
  v_message text;
BEGIN
  PERFORM public.bc7_payroll_assert_admin();
  IF p_action NOT IN ('CREDIT','WITHDRAWAL') OR p_operation_id IS NULL
     OR p_cc_transaccion_id IS NULL OR p_receipt IS NULL
     OR p_receipt !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Confirmación de nómina inválida.' USING ERRCODE='42501';
  END IF;

  IF p_action='CREDIT' THEN
    SELECT n.usuario_id,n.cuevacoin_perfil_id,n.salario_neto,n.idempotency_key,
      n.id::text,'DEPOSITO'
      INTO v_user_id,v_cc_profile_id,v_amount,v_idempotency_key,v_reference,v_cc_type
    FROM public.bc_nomina_salarios n
    WHERE n.id=p_operation_id AND n.estado IN ('PROCESANDO','PAGADO')
      AND (n.estado<>'PAGADO' OR n.cuevacoin_transaccion_id=p_cc_transaccion_id)
    FOR UPDATE;
  ELSE
    SELECT g.beneficiario_usuario_id,g.cuevacoin_perfil_id,g.monto,g.idempotency_key,
      g.id::text,'RETIRO'
      INTO v_user_id,v_cc_profile_id,v_amount,v_idempotency_key,v_reference,v_cc_type
    FROM public.gastos g
    WHERE g.id=p_operation_id AND g.categoria_nomina='SALARIOS'
      AND ((g.estado='PENDIENTE' AND g.cuevacoin_pago_estado IN ('PROCESANDO','REINTENTAR'))
        OR (g.estado='APROBADO' AND g.cuevacoin_pago_estado='APLICADO'
          AND g.cuevacoin_transaccion_id=p_cc_transaccion_id))
    FOR UPDATE;
  END IF;
  IF NOT FOUND OR v_user_id IS NULL OR v_cc_profile_id IS NULL OR v_amount IS NULL
     OR v_amount<=0 OR v_amount<>round(v_amount,2) OR v_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'Operación de nómina incompatible con la confirmación.' USING ERRCODE='23514';
  END IF;

  SELECT secret INTO v_key FROM private.bc_payroll_bridge_key WHERE singleton;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Puente seguro de nómina no configurado.' USING ERRCODE='42501';
  END IF;
  v_message:='bc-cc-payroll-v1|'||p_action||'|'||p_operation_id::text||'|'
    ||auth.uid()::text||'|'||v_cc_profile_id::text||'|'
    ||v_cc_type||'|'||round(v_amount*100)::bigint::text||'|'
    ||v_idempotency_key::text||'|'||v_reference||'|'||p_cc_transaccion_id::text;
  v_expected:=extensions.hmac(convert_to(v_message,'UTF8'),v_key,'sha256');
  IF sha256(v_expected) IS DISTINCT FROM sha256(decode(p_receipt,'hex')) THEN
    RAISE EXCEPTION 'Confirmación de nómina inválida.' USING ERRCODE='42501';
  END IF;
END $f$;
REVOKE ALL ON FUNCTION private.bc_payroll_assert_receipt(text,uuid,uuid,text)
  FROM PUBLIC,anon,authenticated,service_role;

-- Move the old UUID-only finishers out of PostgREST. The wrappers below are
-- the only callable finishers and validate the signed CuevaCoin receipt first.
ALTER FUNCTION public.bc7_payroll_finish_credit(uuid,uuid) SET SCHEMA private;
ALTER FUNCTION public.bc7_payroll_finish_withdrawal(uuid,uuid) SET SCHEMA private;
REVOKE ALL ON FUNCTION private.bc7_payroll_finish_credit(uuid,uuid),
  private.bc7_payroll_finish_withdrawal(uuid,uuid)
  FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.bc7_payroll_finish_credit(
  p_salary_id uuid,p_cc_transaccion_id uuid,p_receipt text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,pg_temp AS $f$
BEGIN
  PERFORM private.bc_payroll_assert_receipt('CREDIT',p_salary_id,p_cc_transaccion_id,p_receipt);
  RETURN private.bc7_payroll_finish_credit(p_salary_id,p_cc_transaccion_id);
END $f$;
REVOKE ALL ON FUNCTION public.bc7_payroll_finish_credit(uuid,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_payroll_finish_credit(uuid,uuid,text) TO authenticated;

CREATE FUNCTION public.bc7_payroll_finish_withdrawal(
  p_gasto_id uuid,p_cc_transaccion_id uuid,p_receipt text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog,pg_temp AS $f$
BEGIN
  PERFORM private.bc_payroll_assert_receipt('WITHDRAWAL',p_gasto_id,p_cc_transaccion_id,p_receipt);
  RETURN private.bc7_payroll_finish_withdrawal(p_gasto_id,p_cc_transaccion_id);
END $f$;
REVOKE ALL ON FUNCTION public.bc7_payroll_finish_withdrawal(uuid,uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_payroll_finish_withdrawal(uuid,uuid,text) TO authenticated;
NOTIFY pgrst,'reload schema';
