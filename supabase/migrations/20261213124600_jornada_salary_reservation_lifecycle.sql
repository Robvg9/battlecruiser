-- Separate reservation from administrative approval. Only the server can confirm a receipt.
ALTER TABLE public.gastos DROP CONSTRAINT gastos_cuevacoin_pago_estado_check;
ALTER TABLE public.gastos ADD CONSTRAINT gastos_cuevacoin_pago_estado_check CHECK(cuevacoin_pago_estado IN
 ('NO_APLICA','PENDIENTE','PROCESANDO','REINTENTAR','RESERVADO','APLICADO'));
ALTER TABLE public.gastos ADD COLUMN cuevacoin_reembolso_transaccion_id uuid;

CREATE FUNCTION public.bc7_payroll_guard_salary_lifecycle() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
 IF OLD.categoria_nomina='SALARIOS' THEN
  IF ROW(OLD.monto,OLD.concepto,OLD.descripcion,OLD.idempotency_key,OLD.categoria_nomina,OLD.beneficiario_usuario_id,OLD.cuevacoin_perfil_id,OLD.creado_por,OLD.turno_sesion_id)
     IS DISTINCT FROM ROW(NEW.monto,NEW.concepto,NEW.descripcion,NEW.idempotency_key,NEW.categoria_nomina,NEW.beneficiario_usuario_id,NEW.cuevacoin_perfil_id,NEW.creado_por,NEW.turno_sesion_id) THEN
   RAISE EXCEPTION 'No cambies un retiro salarial; recházalo y registra otro.' USING ERRCODE='23514';
  END IF;
  IF ((OLD.estado='PENDIENTE' AND NEW.estado='RECHAZADO') OR NEW.cuevacoin_reembolso_transaccion_id IS DISTINCT FROM OLD.cuevacoin_reembolso_transaccion_id)
    AND current_setting('bc.payroll_rejection_verified',true) IS DISTINCT FROM '1' THEN
   RAISE EXCEPTION 'Rechaza desde Nómina para comprobar y devolver el saldo reservado.' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER bc7_payroll_guard_salary_lifecycle BEFORE UPDATE ON public.gastos FOR EACH ROW EXECUTE FUNCTION public.bc7_payroll_guard_salary_lifecycle();

CREATE FUNCTION public.bc7_payroll_prepare_reservation(p_gasto_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE g public.gastos%ROWTYPE;
BEGIN
 IF auth.uid() IS NULL OR NOT public.tiene_permiso('gastos','crear') THEN RAISE EXCEPTION 'Sin permiso para retiros.' USING ERRCODE='42501'; END IF;
 SELECT * INTO g FROM public.gastos WHERE id=p_gasto_id AND creado_por=auth.uid() AND categoria_nomina='SALARIOS';
 IF NOT FOUND THEN RAISE EXCEPTION 'Retiro no asignado.' USING ERRCODE='42501'; END IF;
 IF g.estado='PENDIENTE' THEN PERFORM public.bc7_validar_tramo_responsable_jornada(g.turno_sesion_id); END IF;
 SELECT * INTO g FROM public.gastos WHERE id=p_gasto_id AND creado_por=auth.uid() AND categoria_nomina='SALARIOS' FOR UPDATE;
 IF NOT FOUND OR g.estado NOT IN ('PENDIENTE','APROBADO') THEN RAISE EXCEPTION 'Retiro no disponible.' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.bc_cuevacoin_vinculos m WHERE m.bc_usuario_id=g.beneficiario_usuario_id AND m.cc_perfil_id=g.cuevacoin_perfil_id AND m.activo) THEN
  RAISE EXCEPTION 'El vínculo CuevaCoin cambió.' USING ERRCODE='23514';
 END IF;
 IF g.estado='PENDIENTE' AND g.cuevacoin_pago_estado NOT IN ('PENDIENTE','PROCESANDO','REINTENTAR','RESERVADO') THEN RAISE EXCEPTION 'Retiro no pendiente.' USING ERRCODE='23514'; END IF;
 IF g.estado='PENDIENTE' AND g.cuevacoin_pago_estado<>'RESERVADO' THEN
  PERFORM set_config('bc.payroll_internal_write','1',true);
  UPDATE public.gastos SET cuevacoin_pago_estado='PROCESANDO',cuevacoin_intento_at=now() WHERE id=g.id;
 END IF;
 RETURN jsonb_build_object('ok',true,'id',g.id,'cc_perfil_id',g.cuevacoin_perfil_id,'monto',g.monto,
  'idempotency_key',g.idempotency_key,'motivo','Retiro de salario acumulado · '||g.concepto);
END $$;

CREATE FUNCTION public.bc7_payroll_confirm_reservation_service(p_gasto_id uuid,p_actor uuid,p_cc_tx uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE g public.gastos%ROWTYPE;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Solo el servicio seguro.' USING ERRCODE='42501'; END IF;
 IF p_cc_tx IS NULL OR p_actor IS NULL THEN RAISE EXCEPTION 'Falta comprobante.' USING ERRCODE='22023'; END IF;
 SELECT * INTO g FROM public.gastos WHERE id=p_gasto_id AND creado_por=p_actor AND categoria_nomina='SALARIOS' FOR UPDATE;
 IF NOT FOUND OR g.estado NOT IN ('PENDIENTE','APROBADO') OR (g.cuevacoin_transaccion_id IS NOT NULL AND g.cuevacoin_transaccion_id<>p_cc_tx) THEN
  RAISE EXCEPTION 'Retiro o comprobante no coinciden.' USING ERRCODE='23514';
 END IF;
 IF g.estado='APROBADO' THEN
  IF g.cuevacoin_pago_estado<>'APLICADO' OR g.cuevacoin_transaccion_id IS DISTINCT FROM p_cc_tx THEN RAISE EXCEPTION 'Aprobación no coincide.' USING ERRCODE='23514'; END IF;
  RETURN jsonb_build_object('ok',true,'estado','APROBADO','id',g.id);
 END IF;
 PERFORM set_config('bc.payroll_internal_write','1',true);
 UPDATE public.gastos SET cuevacoin_pago_estado='RESERVADO',cuevacoin_transaccion_id=p_cc_tx,cuevacoin_pago_error=NULL,actualizado_en=now() WHERE id=g.id;
 RETURN jsonb_build_object('ok',true,'estado','RESERVADO','id',g.id);
END $$;

CREATE FUNCTION public.bc7_payroll_prepare_rejection(p_gasto_id uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE g public.gastos%ROWTYPE;
BEGIN
 PERFORM public.bc7_payroll_assert_admin();
 IF nullif(btrim(p_reason),'') IS NULL OR length(p_reason)>500 THEN RAISE EXCEPTION 'Motivo obligatorio.' USING ERRCODE='22023'; END IF;
 SELECT * INTO g FROM public.gastos WHERE id=p_gasto_id AND categoria_nomina='SALARIOS' FOR UPDATE;
 IF NOT FOUND OR g.estado NOT IN ('PENDIENTE','RECHAZADO') THEN RAISE EXCEPTION 'Retiro no pendiente.' USING ERRCODE='23514'; END IF;
 IF g.estado='RECHAZADO' THEN
  RETURN jsonb_build_object('ok',true,'id',g.id,'already_rejected',true,'transaccion_id',g.cuevacoin_transaccion_id,'refund_tx',g.cuevacoin_reembolso_transaccion_id);
 END IF;
 RETURN jsonb_build_object('ok',true,'id',g.id,'cc_perfil_id',g.cuevacoin_perfil_id,'monto',g.monto,
  'idempotency_key',g.idempotency_key,'motivo','Retiro de salario acumulado · '||g.concepto);
END $$;

CREATE FUNCTION public.bc7_payroll_confirm_rejection_service(p_gasto_id uuid,p_actor uuid,p_reason text,p_cc_tx uuid,p_refund_tx uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE g public.gastos%ROWTYPE;
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' THEN RAISE EXCEPTION 'Solo el servicio seguro.' USING ERRCODE='42501'; END IF;
 IF p_actor IS NULL OR nullif(btrim(p_reason),'') IS NULL OR length(p_reason)>500 OR (p_cc_tx IS NULL)<>(p_refund_tx IS NULL) THEN
  RAISE EXCEPTION 'Falta evidencia de rechazo o devolución.' USING ERRCODE='22023';
 END IF;
 SELECT * INTO g FROM public.gastos WHERE id=p_gasto_id AND categoria_nomina='SALARIOS' FOR UPDATE;
 IF NOT FOUND OR g.estado NOT IN ('PENDIENTE','RECHAZADO') OR (g.cuevacoin_transaccion_id IS NOT NULL AND g.cuevacoin_transaccion_id IS DISTINCT FROM p_cc_tx) THEN
  RAISE EXCEPTION 'Retiro no coincide con comprobante.' USING ERRCODE='23514';
 END IF;
 IF g.estado='RECHAZADO' THEN
  IF g.cuevacoin_reembolso_transaccion_id IS DISTINCT FROM p_refund_tx THEN RAISE EXCEPTION 'Reembolso no coincide.' USING ERRCODE='23514'; END IF;
  RETURN jsonb_build_object('ok',true,'estado','RECHAZADO','id',g.id);
 END IF;
 PERFORM set_config('bc.payroll_internal_write','1',true);
 PERFORM set_config('bc.payroll_rejection_verified','1',true);
 UPDATE public.gastos SET estado='RECHAZADO',cuevacoin_pago_estado='NO_APLICA',cuevacoin_transaccion_id=p_cc_tx,cuevacoin_reembolso_transaccion_id=p_refund_tx,
  revisado_por=p_actor,revisado_nombre=(SELECT nombre FROM public.usuarios WHERE id=p_actor),comentario_revision=btrim(p_reason),fecha_revision=now(),actualizado_en=now(),cuevacoin_pago_error=NULL WHERE id=g.id;
 PERFORM set_config('bc.payroll_rejection_verified','0',true);
 RETURN jsonb_build_object('ok',true,'estado','RECHAZADO','id',g.id);
END $$;

REVOKE ALL ON FUNCTION public.bc7_payroll_prepare_reservation(uuid),public.bc7_payroll_prepare_rejection(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.bc7_payroll_prepare_reservation(uuid),public.bc7_payroll_prepare_rejection(uuid,text) TO authenticated;
REVOKE ALL ON FUNCTION public.bc7_payroll_confirm_reservation_service(uuid,uuid,uuid),public.bc7_payroll_confirm_rejection_service(uuid,uuid,text,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bc7_payroll_confirm_reservation_service(uuid,uuid,uuid),public.bc7_payroll_confirm_rejection_service(uuid,uuid,text,uuid,uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.bc7_payroll_begin_withdrawal(p_gasto_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE g public.gastos%ROWTYPE; m public.bc_cuevacoin_vinculos%ROWTYPE;
BEGIN
  PERFORM public.bc7_payroll_assert_admin();
  SELECT * INTO g FROM public.gastos WHERE id=p_gasto_id FOR UPDATE;
  IF NOT FOUND OR g.categoria_nomina<>'SALARIOS' THEN
    RAISE EXCEPTION 'Gasto salarial no encontrado.' USING ERRCODE='23503';
  END IF;
  IF g.estado='APROBADO' AND g.cuevacoin_pago_estado='APLICADO' AND g.cuevacoin_transaccion_id IS NOT NULL THEN
    RETURN jsonb_build_object('ok',true,'ya_aplicado',true,'transaccion_id',g.cuevacoin_transaccion_id,'id',g.id);
  END IF;
  IF g.estado<>'PENDIENTE' OR g.cuevacoin_pago_estado NOT IN ('PENDIENTE','PROCESANDO','REINTENTAR','RESERVADO') THEN
    RAISE EXCEPTION 'Este gasto ya no está pendiente para pagar.' USING ERRCODE='23514';
  END IF;
  SELECT * INTO m FROM public.bc_cuevacoin_vinculos
  WHERE bc_usuario_id=g.beneficiario_usuario_id AND activo;
  IF NOT FOUND OR m.cc_perfil_id IS DISTINCT FROM g.cuevacoin_perfil_id THEN
    RAISE EXCEPTION 'El vínculo CuevaCoin cambió; revisa este gasto.' USING ERRCODE='23514';
  END IF;
  PERFORM set_config('bc.payroll_internal_write','1',true);
  UPDATE public.gastos SET cuevacoin_pago_estado='PROCESANDO',
    cuevacoin_pago_error=NULL,cuevacoin_intento_at=now() WHERE id=g.id;
  RETURN jsonb_build_object('ok',true,'id',g.id,'tipo','RETIRO',
    'cc_perfil_id',m.cc_perfil_id,'monto',g.monto,
    'idempotency_key',g.idempotency_key,'referencia_externa',g.id::text,
    'motivo','Retiro de salario acumulado · '||g.concepto);
END;
$$;

CREATE OR REPLACE FUNCTION public.bc7_payroll_finish_withdrawal(p_gasto_id uuid,p_cc_transaccion_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE g public.gastos%ROWTYPE; v_name text;
BEGIN
  PERFORM public.bc7_payroll_assert_admin();
  IF p_cc_transaccion_id IS NULL THEN RAISE EXCEPTION 'Falta la transacción confirmada de CuevaCoin.'; END IF;
  SELECT * INTO g FROM public.gastos WHERE id=p_gasto_id FOR UPDATE;
  IF NOT FOUND OR g.categoria_nomina<>'SALARIOS' THEN RAISE EXCEPTION 'Gasto salarial no encontrado.'; END IF;
  IF g.estado='APROBADO' AND g.cuevacoin_pago_estado='APLICADO' AND g.cuevacoin_transaccion_id=p_cc_transaccion_id THEN
    RETURN jsonb_build_object('ok',true,'repetido',true,'id',g.id,'estado',g.estado);
  END IF;
  IF g.estado<>'PENDIENTE' OR g.cuevacoin_pago_estado NOT IN ('PROCESANDO','REINTENTAR','RESERVADO') THEN
    RAISE EXCEPTION 'El gasto no está preparado para confirmar.' USING ERRCODE='23514';
  END IF;
  IF g.cuevacoin_transaccion_id IS NOT NULL AND g.cuevacoin_transaccion_id<>p_cc_transaccion_id THEN RAISE EXCEPTION 'El débito no coincide con la reserva.' USING ERRCODE='23514'; END IF;
  SELECT nombre INTO v_name FROM public.usuarios WHERE id=g.beneficiario_usuario_id;
  PERFORM set_config('bc.payroll_internal_write','1',true);
  UPDATE public.gastos SET estado='APROBADO',cuevacoin_pago_estado='APLICADO',
    cuevacoin_transaccion_id=p_cc_transaccion_id,revisado_por=auth.uid(),
    revisado_nombre=(SELECT nombre FROM public.usuarios WHERE id=auth.uid()),
    fecha_revision=now(),comentario_revision='Débito confirmado en CuevaCoin · transacción '||p_cc_transaccion_id::text,
    cuevacoin_pago_error=NULL,actualizado_en=now() WHERE id=g.id;
  RETURN jsonb_build_object('ok',true,'repetido',false,'id',g.id,'estado','APROBADO',
    'beneficiario',v_name,'cuevacoin_transaccion_id',p_cc_transaccion_id);
END;
$$;


-- Reject old-client salary writes that would bypass the reservation coordinator.
CREATE OR REPLACE FUNCTION public.bc7_payroll_registrar_gasto_jornada(p_turno_sesion_id uuid, p_categoria text, p_beneficiario_usuario_id uuid, p_concepto text, p_monto numeric, p_descripcion text, p_idempotency_key uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
 v_category text:=upper(coalesce(p_categoria,'OTROS'));
 v_uid uuid:=auth.uid();v_id uuid;v_prior uuid;v_existing public.gastos%ROWTYPE;
 v_mapping public.bc_cuevacoin_vinculos%ROWTYPE;
BEGIN
 IF v_uid IS NULL OR NOT public.tiene_permiso('gastos','crear') THEN
   RAISE EXCEPTION 'No tienes permiso para registrar gastos.' USING ERRCODE='42501';
 END IF;
 IF v_category='SALARIOS' AND auth.role() IS DISTINCT FROM 'service_role' THEN
   RAISE EXCEPTION 'Actualiza BattleCruiser: los retiros salariales requieren reserva inmediata en CuevaCoin.' USING ERRCODE='42501';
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
END $function$
;
CREATE FUNCTION public.bc7_payroll_register_salary_service(p_actor uuid,p_turno_sesion_id uuid,p_beneficiario_usuario_id uuid,p_concepto text,p_monto numeric,p_descripcion text,p_idempotency_key uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE result uuid; old_sub text:=current_setting('request.jwt.claim.sub',true);
BEGIN
 IF auth.role() IS DISTINCT FROM 'service_role' OR p_actor IS NULL THEN
  RAISE EXCEPTION 'Solo el servicio autenticado.' USING ERRCODE='42501';
 END IF;
 -- The coordinator verified this actor with /auth/v1/user; the existing RPC
 -- still enforces active-role permissions, current assignment and exact idempotency.
 PERFORM set_config('request.jwt.claim.sub',p_actor::text,true);
 result:=public.bc7_payroll_registrar_gasto_jornada(p_turno_sesion_id,'SALARIOS',p_beneficiario_usuario_id,p_concepto,p_monto,p_descripcion,p_idempotency_key);
 PERFORM set_config('request.jwt.claim.sub',coalesce(old_sub,''),true);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.bc7_payroll_register_salary_service(uuid,uuid,uuid,text,numeric,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.bc7_payroll_register_salary_service(uuid,uuid,uuid,text,numeric,text,uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.bc7_payroll_retry_withdrawal(p_gasto_id uuid, p_error text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM public.bc7_payroll_assert_admin();
  PERFORM set_config('bc.payroll_internal_write','1',true);
  UPDATE public.gastos SET cuevacoin_pago_estado=CASE WHEN cuevacoin_transaccion_id IS NOT NULL THEN 'RESERVADO' ELSE 'REINTENTAR' END,
    cuevacoin_pago_error=left(coalesce(p_error,'No se pudo confirmar el débito en CuevaCoin.'),500),
    actualizado_en=now()
  WHERE id=p_gasto_id AND categoria_nomina='SALARIOS' AND estado='PENDIENTE';
  RETURN jsonb_build_object('ok',true);
END;
$function$
;
