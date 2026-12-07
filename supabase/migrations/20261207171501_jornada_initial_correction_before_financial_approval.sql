DO $patch$
DECLARE d text;
BEGIN
 d:=pg_get_functiondef('public.bc7_corregir_inventario_inicial_jornada(uuid,jsonb,text)'::regprocedure);
 IF position('v_s.estado<>''COMPLETADA''' in d)=0 THEN RAISE EXCEPTION 'Unexpected correction guard'; END IF;
 d:=replace(d,'v_s.estado<>''COMPLETADA''','v_s.estado NOT IN (''COMPLETADA'',''CERRADA_OPERATIVAMENTE'')');
 d:=replace(d,'Solo se rectifica el inventario inicial de una jornada completada.','Solo se rectifica el inventario inicial de una jornada en revisión.');
 d:=replace(d,'  SELECT * INTO v_initial', $guard$  IF NOT EXISTS (SELECT 1 FROM public.turnos t WHERE t.id=v_s.turno_id AND t.estado='ABIERTO' AND coalesce(t.estado_maestro,t.estado) NOT IN ('CERRADO','CANCELADO') FOR UPDATE) THEN
    RAISE EXCEPTION 'El cierre financiero está congelado. No se modifica una jornada aprobada.' USING ERRCODE='23514';
  END IF;
  SELECT * INTO v_initial$guard$);
 EXECUTE d;
END $patch$;
