DO $preserve$
DECLARE helper text:=pg_get_functiondef('public._bc7_rectificar_final_anterior_desde_recepcion(uuid,uuid,uuid)'::regprocedure);
 receipt text:=pg_get_functiondef('public.bc7_recibir_entrega_jornada(uuid,jsonb,text,uuid)'::regprocedure);
BEGIN
 IF position('INSERT INTO public.turno_jornada_inventario_correcciones' in helper)>0 OR position('UPDATE public.turno_jornada_inventario_correcciones' in helper)>0 THEN RAISE EXCEPTION 'Receipt must never silently change prior closed liquidation'; END IF;
 IF position('JORNADA_INVENTARIO_DISCREPANCIA_CONTINUIDAD' in helper)=0 OR position('el FINAL anterior y su liquidación permanecen intactos' in receipt)=0 THEN RAISE EXCEPTION 'Continuity evidence or receipt explanation missing'; END IF;
END $preserve$;
