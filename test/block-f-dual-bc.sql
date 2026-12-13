CREATE SCHEMA private;
CREATE SCHEMA extensions;
CREATE EXTENSION pgcrypto WITH SCHEMA extensions;
CREATE TABLE public.roles(id uuid PRIMARY KEY,nombre text,activo boolean DEFAULT true);
CREATE TABLE public.usuarios(id uuid PRIMARY KEY,nombre text,role_id uuid REFERENCES roles,activo boolean,archivado boolean DEFAULT false,archivado_en timestamptz,archivado_por uuid,motivo_archivo text);
CREATE TABLE public.permisos(role_id uuid,seccion text,accion text,permitido boolean);
CREATE TABLE public.turnos(id uuid PRIMARY KEY,usuario_id uuid,estado text,estado_maestro text);
CREATE TABLE public.sesiones_ciclo(id uuid PRIMARY KEY,usuario_id uuid,estado text);
CREATE TABLE public.turno_tramos(usuario_id uuid,estado text);
CREATE TABLE public.turno_sesiones(id uuid PRIMARY KEY,turno_id uuid,estado text);
CREATE TABLE public.turno_asignaciones(usuario_id uuid,turno_sesion_id uuid,retirado_at timestamptz);
CREATE TABLE public.turno_jornada_programacion(responsable_id uuid,trabaja boolean,estado text,turno_id uuid);
CREATE TABLE public.bc_nomina_salarios(usuario_id uuid,estado text);
ALTER TABLE public.bc_nomina_salarios ADD COLUMN id uuid,ADD COLUMN cuevacoin_perfil_id uuid,ADD COLUMN salario_neto numeric,ADD COLUMN idempotency_key uuid,ADD COLUMN cuevacoin_transaccion_id uuid;
CREATE TABLE public.gastos(beneficiario_usuario_id uuid,categoria_nomina text,estado text);
ALTER TABLE public.gastos ADD COLUMN id uuid,ADD COLUMN cuevacoin_perfil_id uuid,ADD COLUMN monto numeric,ADD COLUMN idempotency_key uuid,ADD COLUMN cuevacoin_pago_estado text,ADD COLUMN cuevacoin_transaccion_id uuid;
CREATE TABLE public.bc_cuevacoin_vinculos(bc_usuario_id uuid PRIMARY KEY,cc_perfil_id uuid,activo boolean);
CREATE TABLE private.qa_audit(tipo text,entidad text);
CREATE FUNCTION public.registrar_auditoria(p_tipo text,p_descripcion text,p_estado text,p_entidad_id text,p_idempotency_key uuid,p_payload_resumen jsonb) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO pg_catalog,pg_temp AS $$INSERT INTO private.qa_audit VALUES(p_tipo,p_entidad_id)$$;
REVOKE ALL ON FUNCTION public.registrar_auditoria(text,text,text,text,uuid,jsonb) FROM PUBLIC;
CREATE OR REPLACE FUNCTION public.archivar_usuario(p_usuario_id uuid, p_motivo text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ DECLARE v_rol text; v_archivado boolean; v_duenos int; v_turno_abierto int; v_sesion_abierta int; v_actor uuid:=auth.uid(); v_nombre text; BEGIN IF NOT public.tiene_permiso('usuarios','editar') THEN RAISE EXCEPTION 'No tenés permiso para archivar usuarios.' USING ERRCODE='42501'; END IF; SELECT u.nombre,COALESCE(u.archivado,false),r.nombre INTO v_nombre,v_archivado,v_rol FROM public.usuarios u LEFT JOIN public.roles r ON r.id=u.role_id WHERE u.id=p_usuario_id; IF NOT FOUND THEN RAISE EXCEPTION 'Usuario no encontrado.' USING ERRCODE='P0001'; END IF; IF v_archivado THEN RAISE EXCEPTION 'El usuario ya está archivado.' USING ERRCODE='P0001'; END IF; IF v_rol='Dueño' THEN SELECT count(*) INTO v_duenos FROM public.usuarios u JOIN public.roles r ON r.id=u.role_id WHERE r.nombre='Dueño' AND COALESCE(u.archivado,false)=false; IF v_duenos<=1 THEN RAISE EXCEPTION 'No se puede archivar al único Dueño del sistema.' USING ERRCODE='P0001'; END IF; END IF; SELECT count(*) INTO v_turno_abierto FROM public.turnos t WHERE t.usuario_id=p_usuario_id AND t.estado='ABIERTO'; SELECT count(*) INTO v_sesion_abierta FROM public.sesiones_ciclo s WHERE s.usuario_id=p_usuario_id AND s.estado='EN_CURSO'; IF v_turno_abierto>0 OR v_sesion_abierta>0 THEN RAISE EXCEPTION 'No se puede archivar: el usuario tiene un turno o sesión operativa abierta. Cerrala primero.' USING ERRCODE='P0001'; END IF; UPDATE public.usuarios SET archivado=true,archivado_en=now(),archivado_por=v_actor,motivo_archivo=NULLIF(trim(COALESCE(p_motivo,'')),''),activo=false WHERE id=p_usuario_id; PERFORM public.registrar_auditoria('usuario_archivo','Usuario archivado: '||COALESCE(v_nombre,p_usuario_id::text)||CASE WHEN NULLIF(trim(COALESCE(p_motivo,'')),'') IS NOT NULL THEN ' — Motivo: '||trim(p_motivo) ELSE '' END,'exito',p_usuario_id::text,NULL,jsonb_build_object('usuario_id',p_usuario_id,'motivo',NULLIF(trim(COALESCE(p_motivo,'')),''),'archivado_por',v_actor)); END; $function$;

CREATE OR REPLACE FUNCTION public.bc7_payroll_assert_admin()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT public.bc_actor_is_admin() THEN
    RAISE EXCEPTION 'Solo el Dueño/Admin autenticado puede operar nómina.' USING ERRCODE='42501';
  END IF;
  RETURN jsonb_build_object('ok',true,'bc_usuario_id',auth.uid());
END;
$function$;

CREATE OR REPLACE FUNCTION public.tiene_permiso(p_seccion text, p_accion text)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT coalesce(
    (
      SELECT p.permitido
      FROM public.usuarios u
      JOIN public.roles r ON r.id = u.role_id AND r.activo = true
      JOIN public.permisos p ON p.role_id = u.role_id
      JOIN auth.users auth_user ON auth_user.id = u.id
      WHERE u.id = auth.uid()
        AND u.activo = true
        AND coalesce(u.archivado, false) = false
        AND p.seccion = p_seccion
        AND p.accion = p_accion
        AND coalesce((auth_user.raw_app_meta_data->>'bc_password_change_required')::boolean, false) = false
    ),
    false
  );
$function$;


CREATE OR REPLACE FUNCTION public.bc_actor_is_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT public.tiene_permiso('turnos','editar_any')
      OR public.tiene_permiso('ciclos','editar_any');
$function$;

CREATE OR REPLACE FUNCTION public.restaurar_usuario(p_usuario_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$ DECLARE v_archivado boolean; v_nombre text; v_actor uuid:=auth.uid(); BEGIN IF NOT public.tiene_permiso('usuarios','editar') THEN RAISE EXCEPTION 'No tenés permiso para restaurar usuarios.' USING ERRCODE='42501'; END IF; SELECT u.nombre,COALESCE(u.archivado,false) INTO v_nombre,v_archivado FROM public.usuarios u WHERE u.id=p_usuario_id; IF NOT FOUND THEN RAISE EXCEPTION 'Usuario no encontrado.' USING ERRCODE='P0001'; END IF; IF NOT v_archivado THEN RAISE EXCEPTION 'El usuario no está archivado.' USING ERRCODE='P0001'; END IF; UPDATE public.usuarios SET archivado=false,archivado_en=NULL,archivado_por=NULL,motivo_archivo=NULL,activo=false WHERE id=p_usuario_id; PERFORM public.registrar_auditoria('usuario_restauracion','Usuario restaurado: '||COALESCE(v_nombre,p_usuario_id::text)||' (queda Inactivo).','exito',p_usuario_id::text,NULL,jsonb_build_object('usuario_id',p_usuario_id,'restaurado_por',v_actor)); END; $function$;

REVOKE ALL ON FUNCTION public.archivar_usuario(uuid,text),public.restaurar_usuario(uuid),public.bc7_payroll_assert_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.archivar_usuario(uuid,text),public.restaurar_usuario(uuid),public.bc7_payroll_assert_admin() TO authenticated;
ALTER TABLE public.usuarios ENABLE ROW LEVEL SECURITY;
GRANT SELECT,UPDATE ON public.usuarios TO authenticated;
CREATE POLICY qa_read ON public.usuarios FOR SELECT TO authenticated USING(id=auth.uid() OR public.bc_actor_is_admin());
CREATE POLICY qa_update ON public.usuarios FOR UPDATE TO authenticated USING(public.bc_actor_is_admin()) WITH CHECK(public.bc_actor_is_admin());
INSERT INTO public.roles VALUES('00000000-0000-4000-8000-000000000001','Dueño',true),('00000000-0000-4000-8000-000000000002','Dependienta',true);
INSERT INTO auth.users(id) VALUES('10000000-0000-4000-8000-000000000001'),('10000000-0000-4000-8000-000000000002');
INSERT INTO public.usuarios(id,nombre,role_id,activo) VALUES('10000000-0000-4000-8000-000000000001','QA owner','00000000-0000-4000-8000-000000000001',true),('10000000-0000-4000-8000-000000000002','QA worker','00000000-0000-4000-8000-000000000002',true);
INSERT INTO public.permisos VALUES('00000000-0000-4000-8000-000000000001','usuarios','editar',true),('00000000-0000-4000-8000-000000000001','turnos','editar_any',true);
INSERT INTO public.bc_cuevacoin_vinculos VALUES('10000000-0000-4000-8000-000000000002','20000000-0000-4000-8000-000000000002',true);
CREATE FUNCTION public.bc7_payroll_finish_credit(p_salary_id uuid,p_cc_transaccion_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public,pg_temp AS $$ BEGIN UPDATE public.bc_nomina_salarios SET estado='PAGADO',cuevacoin_transaccion_id=p_cc_transaccion_id WHERE id=p_salary_id;RETURN jsonb_build_object('ok',true,'estado','PAGADO');END $$;
CREATE FUNCTION public.bc7_payroll_finish_withdrawal(p_gasto_id uuid,p_cc_transaccion_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public,pg_temp AS $$ BEGIN UPDATE public.gastos SET estado='APROBADO',cuevacoin_pago_estado='APLICADO',cuevacoin_transaccion_id=p_cc_transaccion_id WHERE id=p_gasto_id;RETURN jsonb_build_object('ok',true,'estado','APROBADO');END $$;
CREATE FUNCTION public.bc7_payroll_begin_credit(p_salary_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public,pg_temp AS $$ DECLARE n public.bc_nomina_salarios%ROWTYPE;BEGIN SELECT * INTO n FROM public.bc_nomina_salarios WHERE id=p_salary_id FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'salary missing';END IF;IF n.estado='PAGADO' THEN RETURN jsonb_build_object('ok',true,'ya_pagado',true,'id',n.id,'transaccion_id',n.cuevacoin_transaccion_id);END IF;IF n.estado='LISTO_PARA_PAGO' THEN UPDATE public.bc_nomina_salarios SET estado='PROCESANDO' WHERE id=n.id RETURNING * INTO n;END IF;RETURN jsonb_build_object('ok',true,'id',n.id,'tipo','DEPOSITO','cc_perfil_id',n.cuevacoin_perfil_id,'monto',n.salario_neto,'idempotency_key',n.idempotency_key,'referencia_externa',n.id::text,'motivo','QA payroll credit');END $$;
CREATE FUNCTION public.bc7_payroll_begin_withdrawal(p_gasto_id uuid) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public,pg_temp AS $$ DECLARE g public.gastos%ROWTYPE;BEGIN SELECT * INTO g FROM public.gastos WHERE id=p_gasto_id FOR UPDATE;IF NOT FOUND THEN RAISE EXCEPTION 'expense missing';END IF;IF g.estado='APROBADO' AND g.cuevacoin_pago_estado='APLICADO' THEN RETURN jsonb_build_object('ok',true,'ya_aplicado',true,'id',g.id,'transaccion_id',g.cuevacoin_transaccion_id);END IF;IF g.estado='PENDIENTE' THEN UPDATE public.gastos SET cuevacoin_pago_estado='PROCESANDO' WHERE id=g.id RETURNING * INTO g;END IF;RETURN jsonb_build_object('ok',true,'id',g.id,'tipo','RETIRO','cc_perfil_id',g.cuevacoin_perfil_id,'monto',g.monto,'idempotency_key',g.idempotency_key,'referencia_externa',g.id::text,'motivo','QA payroll withdrawal');END $$;
REVOKE ALL ON FUNCTION public.bc7_payroll_finish_credit(uuid,uuid),public.bc7_payroll_finish_withdrawal(uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.bc7_payroll_begin_credit(uuid),public.bc7_payroll_begin_withdrawal(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bc7_payroll_begin_credit(uuid),public.bc7_payroll_begin_withdrawal(uuid),public.bc7_payroll_finish_credit(uuid,uuid),public.bc7_payroll_finish_withdrawal(uuid,uuid) TO authenticated;
INSERT INTO auth.sessions(id,user_id) VALUES('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001'),('30000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002');
INSERT INTO storage.objects VALUES(gen_random_uuid(),'10000000-0000-4000-8000-000000000002');
