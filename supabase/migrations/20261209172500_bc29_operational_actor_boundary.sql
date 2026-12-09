-- BC-29: enforce the existing active-role/recovery permission gate before legacy
-- operator actions. Keep all original assignment, handover and state predicates.
DO $patch$
DECLARE sig text; f record; d text; new_body text;
BEGIN
 FOREACH sig IN ARRAY ARRAY[
 'bc_cerrar_turno_sesion(uuid)',
 'bc_crear_sucesor_turno(uuid,integer)',
 'bc_declarar_dinero(uuid,numeric)',
 'bc_declarar_y_cerrar_turno_sesion(uuid,numeric)',
 'bc_iniciar_turno_sesion_secuencial(uuid)',
 'bc_iniciar_turno_sesion(uuid)',
 'bc_interrumpir_y_relevar_con_declaracion(uuid,uuid,text,numeric)',
 'bc_interrumpir_y_relevar(uuid,uuid,text)',
 'bc_recibir_entrega_inventario_y_crear_sucesor(uuid,integer,boolean,text)',
 'bc_recibir_entrega_inventario(uuid,boolean,text)',
 'bc_recibir_entrega_inventario(uuid,text)',
 'bc5_cerrar_jornada(uuid,text)',
 'bc5_iniciar_jornada(uuid,text)',
 'bc7_confirmar_cambios_precio_conteo(uuid,jsonb)'
 ] LOOP
   SELECT p.oid,p.prosrc,p.prosecdef,l.lanname INTO STRICT f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
   WHERE p.oid=to_regprocedure('public.'||sig);
   IF NOT f.prosecdef OR f.lanname<>'plpgsql' THEN RAISE EXCEPTION 'BC29 unexpected definition %',sig; END IF;
   d:=pg_get_functiondef(f.oid);
   new_body:=regexp_replace(f.prosrc,'\mbegin\M',$guard$BEGIN
  IF NOT public.tiene_permiso('turnos','ver') THEN
    RAISE EXCEPTION 'Usuario sin permiso vigente para operar turnos.' USING ERRCODE='42501';
  END IF;$guard$,'i');
   IF new_body=f.prosrc OR (length(d)-length(replace(d,f.prosrc,'')))/length(f.prosrc)<>1 THEN
     RAISE EXCEPTION 'BC29 guard insertion drift %',sig;
   END IF;
   EXECUTE replace(d,f.prosrc,new_body);
 END LOOP;
END $patch$;

DO $patch$
DECLARE d text; old text:='if v_uid is null then return false; end if;';
BEGIN
 SELECT pg_get_functiondef('public.bc_puede_forzar_cierre_turno()'::regprocedure) INTO d;
 IF (length(d)-length(replace(d,old,'')))/length(old)<>1 THEN RAISE EXCEPTION 'BC29 force close guard drift'; END IF;
 EXECUTE replace(d,old,'if v_uid is null or not public.tiene_permiso(''turnos'',''editar_any'') then return false; end if;');
END $patch$;

-- The checklist validator is an internal helper; existing guarded RPCs invoke it
-- as owner. The application has no direct call. Prevent direct cross-session probing.
REVOKE EXECUTE ON FUNCTION public.bc7_validar_bloque_abierto_jornada(uuid,text,uuid) FROM PUBLIC,anon,authenticated;
