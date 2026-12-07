DO $review_contract$
DECLARE f text:=pg_get_functiondef('public.bc7_corregir_inventario_inicial_jornada(uuid,jsonb,text)'::regprocedure);
 g text:=pg_get_functiondef('public.bc7_documentar_cambio_precio_tardio(uuid,uuid,numeric,numeric,numeric,numeric,text)'::regprocedure);
BEGIN
 IF position('El cierre financiero está congelado' in f)=0 OR position('CERRADA_OPERATIVAMENTE' in f)=0 THEN RAISE EXCEPTION 'Initial correction approval guard missing'; END IF;
 IF position('Liquidación congelada' in g)=0 OR position('p_ventas_anteriores>sold' in g)=0 OR position('bc_actor_is_admin' in g)=0 OR position('Hay un precio posterior distinto' in g)=0 OR has_function_privilege('anon','public.bc7_documentar_cambio_precio_tardio(uuid,uuid,numeric,numeric,numeric,numeric,text)','EXECUTE') THEN RAISE EXCEPTION 'Late-price safety contract missing'; END IF;
END $review_contract$;
