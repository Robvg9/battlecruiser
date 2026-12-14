-- Allow a verified physical final from the specific sealed predecessor only.
do $migration$
declare
  f text:=pg_get_functiondef('public._bc7_rectificar_final_anterior_desde_recepcion(uuid,uuid,uuid)'::regprocedure);
  original text:=$a$OR v_old.estado<>'COMPLETADA' THEN$a$;
begin
  if array_length(string_to_array(f,original),1)<>2 then raise exception 'Unexpected receipt function'; end if;
  execute replace(f,original,$b$OR (v_old.estado<>'COMPLETADA' AND NOT (
      v_old.estado='CERRADA_OPERATIVAMENTE' AND v_old.corte_operativo_at IS NOT NULL
      AND v_new.inicial_diferido_de IS NOT DISTINCT FROM v_old.id
      AND v_new.almacen_id=v_old.almacen_id)) THEN$b$);
end $migration$;
