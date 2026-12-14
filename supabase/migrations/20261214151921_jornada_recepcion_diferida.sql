-- Link an opening to its sealed predecessor without fabricating a count.
alter table public.turno_sesiones add column inicial_diferido_de uuid references public.turno_sesiones(id);
create unique index bc7_one_delayed_successor on public.turno_sesiones(inicial_diferido_de)
 where inicial_diferido_de is not null and estado <> 'CANCELADA';

create function public.bc7_origen_diferido(p_id uuid) returns uuid
language sql stable security invoker set search_path=public,pg_temp as $$
 select prev.id from public.turno_sesiones dest
 join public.turno_sesiones prev on prev.almacen_id=dest.almacen_id
 join public.turno_jornada_programacion jp on jp.id=prev.jornada_programacion_id
 where dest.id=p_id and dest.bloque='JORNADA' and dest.estado in ('PROGRAMADA','PENDIENTE')
 and prev.bloque='JORNADA' and prev.estado='CERRADA_OPERATIVAMENTE'
 and prev.corte_operativo_at is not null and coalesce(jp.fecha_fin,jp.fecha)+1=dest.fecha
 and not exists(select 1 from public.turno_jornada_inventario_cortes c
   where (c.turno_sesion_id=prev.id and c.tipo='FINAL') or (c.turno_sesion_id=dest.id and c.tipo='INICIAL'))
 order by prev.corte_operativo_at desc limit 1
$$;
revoke all on function public.bc7_origen_diferido(uuid) from public,anon,authenticated;

do $migration$
declare f text; old_text text; new_text text; fn regprocedure;
begin
 for fn,old_text,new_text in select * from (values
 ('public.bc5_iniciar_jornada(uuid,text)'::regprocedure,
 $a$    RAISE EXCEPTION 'Antes de iniciar, completa y confirma el inventario inicial o la recepción física de la entrega.'
      USING ERRCODE = '23514';$a$,
 $b$    SELECT * INTO v_anterior FROM public.turno_sesiones WHERE id=public.bc7_origen_diferido(v_sesion.id) FOR UPDATE;
    IF NOT FOUND OR public.bc7_origen_diferido(v_sesion.id) IS DISTINCT FROM v_anterior.id THEN
      RAISE EXCEPTION 'Antes de iniciar, completa y confirma el inventario inicial o la recepción física de la entrega.' USING ERRCODE='23514';
    END IF;
    v_sesion.inicial_diferido_de:=v_anterior.id;$b$),
 ('public.bc5_iniciar_jornada(uuid,text)'::regprocedure,
 $a$UPDATE public.turno_sesiones SET estado='EN_CURSO',updated_at=now()$a$,
 $b$UPDATE public.turno_sesiones SET estado='EN_CURSO',inicial_diferido_de=v_sesion.inicial_diferido_de,updated_at=now()$b$),
 ('public.bc7_guard_jornada_inventory()'::regprocedure,
 $a$      IF NOT EXISTS ($a$,
 $b$      IF (NEW.inicial_diferido_de IS NULL OR NEW.inicial_diferido_de IS DISTINCT FROM public.bc7_origen_diferido(NEW.id)) AND NOT EXISTS ($b$),
 ('public.bc7_obtener_inventario_jornada(uuid)'::regprocedure,
 $a$'responsable_id',v_p.responsable_id,$a$,
 $b$'inicial_diferido',v_s.inicial_diferido_de is not null,'puede_diferir',public.bc7_origen_diferido(v_s.id) is not null,'responsable_id',v_p.responsable_id,$b$),
 ('public.bc7_preparar_entrega_inventario_jornada()'::regprocedure,
 $a$  -- An existing INITIAL$a$,
 $b$  IF v_destino IS NULL THEN
    SELECT s.id INTO v_destino FROM public.turno_sesiones s
    WHERE s.inicial_diferido_de=v_s.id AND s.almacen_id=v_s.almacen_id
      AND s.fecha=v_fecha_destino AND s.estado IN ('EN_CURSO','CERRADA_OPERATIVAMENTE');
  END IF;
  -- An existing INITIAL$b$),
 ('public.bc7_recibir_entrega_jornada(uuid,jsonb,text,uuid)'::regprocedure,
 $a$IF v_s.estado NOT IN ('PENDIENTE','PROGRAMADA') THEN$a$,
 $b$IF v_s.estado NOT IN ('PENDIENTE','PROGRAMADA') AND NOT (v_s.inicial_diferido_de IS NOT NULL
     AND v_s.estado IN ('EN_CURSO','CERRADA_OPERATIVAMENTE') AND EXISTS(
      SELECT 1 FROM public.turno_jornada_inventario_entregas x WHERE x.destino_sesion_id=v_s.id AND x.origen_sesion_id=v_s.inicial_diferido_de)) THEN$b$),
 ('public.bc7_productos_ajuste_jornada(uuid)'::regprocedure,
 $a$  IF v_s.estado IN ('EN_CURSO','CERRADA_OPERATIVAMENTE')$a$,
 $b$  IF v_s.inicial_diferido_de IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.turno_jornada_inventario_cortes c WHERE c.turno_sesion_id=v_s.id AND c.tipo='INICIAL' AND c.estado='CONFIRMADO') THEN
    RETURN QUERY SELECT p.id,p.nombre,NULL::numeric,coalesce(st.minimo,0)::numeric,p.producto_padre_id FROM public.productos p LEFT JOIN public.stock st ON st.producto_id=p.id AND st.almacen_id=v_s.almacen_id WHERE p.activo IS TRUE ORDER BY p.nombre,p.id;
    RETURN;
  END IF;
  IF v_s.estado IN ('EN_CURSO','CERRADA_OPERATIVAMENTE')$b$),
 ('public.bc7_jornada_saldos_operativos(uuid)'::regprocedure,
 $a$  IF v_start_at IS NULL THEN$a$,
 $b$  -- Include movements made before the late receipt was confirmed.
  IF EXISTS(SELECT 1 FROM public.turno_sesiones s WHERE s.id=p_turno_sesion_id AND s.inicial_diferido_de IS NOT NULL) THEN
    SELECT min(tr.inicio_at) INTO v_start_at FROM public.turno_tramos tr WHERE tr.turno_sesion_id=p_turno_sesion_id;
  END IF;
  IF v_start_at IS NULL THEN$b$)
 ) as edits(proc,src,dst) loop
   f:=pg_get_functiondef(fn);
   if array_length(string_to_array(f,old_text),1)<>2 then raise exception 'Unexpected definition %',fn; end if;
   execute replace(f,old_text,new_text);
 end loop;
end $migration$;
