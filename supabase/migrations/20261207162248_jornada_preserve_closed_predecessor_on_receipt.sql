DO $protect$
DECLARE d text; a integer; b integer;
BEGIN
 d:=pg_get_functiondef('public._bc7_rectificar_final_anterior_desde_recepcion(uuid,uuid,uuid)'::regprocedure);
 a:=position('  IF NOT v_movements THEN' in d); b:=position('  SELECT nombre INTO v_actor_name' in d);
 IF a=0 OR b<=a THEN RAISE EXCEPTION 'Historical rectification block not found'; END IF;
 d:=substring(d from 1 for a-1)||'  -- Preserve closed predecessor: receipt differences are evidence only.'||chr(10)||substring(d from b);
 d:=replace(d,'(NOT v_movements AND v_count>0)','false');
 d:=replace(d,'El FINAL anterior recibió una rectificación auditada basada en las cantidades físicas recibidas. El corte original se conserva.','El FINAL anterior y su liquidación se conservan. La diferencia requiere revisión documental del dueño.');
 EXECUTE d;
 d:=pg_get_functiondef('public.bc7_recibir_entrega_jornada(uuid,jsonb,text,uuid)'::regprocedure);
 IF position('Diferencias informativas registradas y corte FINAL anterior rectificado con trazabilidad.' in d)=0 THEN RAISE EXCEPTION 'Receipt message not found'; END IF;
 d:=replace(d,'Diferencias informativas registradas y corte FINAL anterior rectificado con trazabilidad.','Diferencias registradas; el FINAL anterior y su liquidación permanecen intactos.');
 EXECUTE d;
END $protect$;
