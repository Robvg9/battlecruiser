-- A derived opening is not a physical receipt. Keep confirmation time and
-- inventory boundary separate, even when the predecessor reports days later.
alter table public.turno_jornada_inventario_cortes add column inicio_heredado_at timestamptz
 check (inicio_heredado_at is null or (tipo='INICIAL' and origen_corte_id is not null));

do $patch$
declare
 f regprocedure;
 body text;
 anchor text;
begin
 foreach f in array array[
 'public.bc7_liquidacion_inventario_jornada(uuid)'::regprocedure,
 'public.bc7_reporte_turno_jornada(uuid)'::regprocedure,
 'public.bc7_jornada_productos_corte(uuid,text)'::regprocedure,
 'public.bc7_jornada_saldos_operativos(uuid)'::regprocedure] loop
   body:=pg_get_functiondef(f);
   anchor:=case when f='public.bc7_jornada_saldos_operativos(uuid)'::regprocedure
     then 'IF v_start_at IS NULL THEN' else 'v_end_at:=CASE' end;
   if array_length(string_to_array(body,anchor),1)<>2 then raise exception 'Unknown boundary in %',f; end if;
   body:=replace(body,anchor,$sql$v_start_at:=coalesce((select ic.inicio_heredado_at from public.turno_jornada_inventario_cortes ic where ic.id=v_initial.id),v_start_at);
  $sql$||anchor);
   execute replace(body,'coalesce(v_initial.confirmado_en,v_start_at,now())','coalesce(v_start_at,v_initial.confirmado_en,now())');
 end loop;
end $patch$;

-- Reuse the same movement rules for staff counts taken before the handover.
-- Restrict this point-in-time helper to the definer routines below.
do $patch$
declare body text;
begin
 body:=pg_get_functiondef('public.bc7_jornada_saldos_operativos(uuid)'::regprocedure);
 body:=replace(body,'bc7_jornada_saldos_operativos(p_turno_sesion_id uuid)','_bc7_saldo_al_conteo(p_turno_sesion_id uuid, p_hasta timestamptz)');
 if position('_bc7_saldo_al_conteo' in body)=0 then raise exception 'Unexpected balance signature';end if;
 execute replace(body,'IF v_start_at IS NULL THEN','v_end_at:=least(v_end_at,p_hasta); v_linked_end_at:=least(v_linked_end_at,p_hasta); IF v_start_at IS NULL THEN');
end $patch$;
revoke all on function public._bc7_saldo_al_conteo(uuid,timestamptz) from public,anon,authenticated;

alter table public.turno_jornada_cambios_precio add column pendiente_inicio boolean not null default false;
alter table public.turno_jornada_cambios_precio drop constraint turno_jornada_cambios_precio_check1,
 add constraint turno_jornada_cambios_precio_check1 check (
 (not pendiente_inicio and estado='PENDIENTE_CONTEO' and confirmado_por is null and confirmado_en is null and stock_contado is null and unidades_vendidas_precio_anterior is null)
 or (estado='APLICADO' and confirmado_por is not null and confirmado_en is not null and stock_contado is not null and
 ((not pendiente_inicio and stock_sistema is not null and unidades_vendidas_precio_anterior is not null)
 or (pendiente_inicio and stock_sistema is null and unidades_vendidas_precio_anterior is null)))
 or (estado='CANCELADO' and not pendiente_inicio));
do $patch$
declare body text; original text;
begin
 body:=pg_get_functiondef('public.bc7_mis_cambios_precio_pendientes()'::regprocedure);
 original:=body;
 body:=replace(body,$src$'stock_sistema',coalesce(($src$,$src$'stock_sistema',case when s.inicial_diferido_de is not null and not exists(select from public.turno_jornada_inventario_cortes i where i.turno_sesion_id=s.id and i.tipo='INICIAL') then null else coalesce(($src$);
 body:=replace(body,$src$),0),
      'unidades_vendidas_precio_anterior_previas'$src$,$src$),0) end,
      'unidades_vendidas_precio_anterior_previas'$src$);
 if body=original then raise exception 'Unknown list';end if;
 execute body;
 body:=pg_get_functiondef('public.bc7_confirmar_cambios_precio_conteo(uuid,jsonb)'::regprocedure);
 body:=replace(body,'SELECT coalesce(s.cantidad_actual,0)::numeric INTO v_expected',$src$PERFORM 1 FROM public.turno_sesiones ds WHERE ds.id=v_s.id FOR UPDATE;
    IF EXISTS(select from public.turno_sesiones ds where ds.id=v_s.id and ds.inicial_diferido_de is not null)
      AND NOT EXISTS(select from public.turno_jornada_inventario_cortes i where i.turno_sesion_id=v_s.id and i.tipo='INICIAL') THEN
      v_expected:=NULL;
      v_sold_before:=NULL;
    ELSE
    SELECT coalesce(s.cantidad_actual,0)::numeric INTO v_expected$src$);
 body:=replace(body,'v_sold_before:=greatest(0,v_expected-v_counted-coalesce(v_previous_sold,0));','v_sold_before:=greatest(0,v_expected-v_counted-coalesce(v_previous_sold,0)); END IF;');
 body:=replace(body,'stock_sistema=v_expected,','stock_sistema=v_expected, pendiente_inicio=(v_expected is null),');
 if position('pendiente_inicio=' in body)=0 then raise exception 'Unknown price function';end if;
 execute body;
end $patch$;

create function public._bc7_heredar_final(dest uuid) returns uuid
language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare
 d public.turno_sesiones;
 e public.turno_jornada_inventario_entregas;
 boundary timestamptz;
 ic uuid;
 ch public.turno_jornada_cambios_precio;
 qty numeric;
 sold numeric;
 note constant text:='Inicio automático desde el cierre anterior. Sin declaración de recepción física.';
begin
 select * into d from public.turno_sesiones where id=dest and bloque='JORNADA'
   and estado in ('PENDIENTE','PROGRAMADA','EN_CURSO','CERRADA_OPERATIVAMENTE')
   and jornada_programacion_id is not null for update;
 if not found or not exists(select from public.almacenes a where a.id=d.almacen_id and a.tipo='minorista')
   or exists(select from public.turno_jornada_inventario_cortes where turno_sesion_id=dest and tipo='INICIAL')
   then return null;end if;

 select h.* into e from public.turno_jornada_inventario_entregas h
 join public.turno_sesiones prev on prev.id=h.origen_sesion_id
 join public.turno_jornada_programacion jp on jp.id=prev.jornada_programacion_id
 join public.turno_jornada_inventario_cortes fc on fc.id=h.origen_corte_id and fc.turno_sesion_id=prev.id
 where h.almacen_id=d.almacen_id and prev.almacen_id=d.almacen_id
 and h.fecha_destino=d.fecha and coalesce(jp.fecha_fin,jp.fecha)+1=d.fecha
 and prev.estado in ('CERRADA_OPERATIVAMENTE','COMPLETADA')
 and fc.tipo='FINAL' and fc.estado='CONFIRMADO'
 and (d.inicial_diferido_de is null or d.inicial_diferido_de=prev.id)
 and (h.destino_sesion_id=dest or h.destino_sesion_id is null)
 and h.estado in ('PENDIENTE_PROGRAMACION','PENDIENTE_RECEPCION')
 order by h.destino_sesion_id nulls last,h.creado_en desc limit 1 for update of h;
 if not found or exists(select from public.turno_jornada_inventario_recepciones where entrega_id=e.id)
   or not exists(select from public.turno_jornada_inventario_entrega_lineas where entrega_id=e.id)
   then return null;end if;

 select coalesce(prev.corte_operativo_at,(select max(fin_at) from public.turno_tramos where turno_sesion_id=prev.id),
   (d.fecha+j.hora_inicio_prevista) at time zone coalesce(nullif(j.zona_horaria,''),'America/Havana'))
 into strict boundary from public.turno_sesiones prev join public.turno_jornada_programacion j on j.id=d.jornada_programacion_id
 where prev.id=e.origen_sesion_id;
 if boundary is null then raise exception 'Falta la hora de corte de la jornada anterior';end if;

 update public.turno_jornada_inventario_entregas set estado='ACEPTADA',destino_sesion_id=dest,actualizado_en=now() where id=e.id;
 update public.turno_jornada_inventario_entrega_lineas set cantidad_efectiva=cantidad_declarada where entrega_id=e.id;
 insert into public.turno_jornada_inventario_cortes(turno_sesion_id,tipo,creado_por,confirmado_por,observacion,origen_corte_id,inicio_heredado_at)
 values(dest,'INICIAL',e.creado_por,e.creado_por,note,e.origen_corte_id,boundary) returning id into ic;
 insert into public.turno_jornada_inventario_lineas(corte_id,producto_id,cantidad_contada,stock_sistema)
 select ic,l.producto_id,l.cantidad_efectiva,coalesce((select sum(st.cantidad) from public.stock st
   join public.productos p on p.id=st.producto_id where st.almacen_id=d.almacen_id
   and coalesce(p.producto_padre_id,p.id)=l.producto_id),0)
 from public.turno_jornada_inventario_entrega_lineas l where l.entrega_id=e.id;

 for ch in select * from public.turno_jornada_cambios_precio where turno_sesion_id=dest and pendiente_inicio
   order by confirmado_en,creado_en,id for update loop
   select cantidad_actual into qty from public._bc7_saldo_al_conteo(dest,ch.confirmado_en) where producto_id=ch.producto_id;
   select coalesce(sum(unidades_vendidas_precio_anterior),0) into sold from public.turno_jornada_cambios_precio
    where turno_sesion_id=dest and producto_id=ch.producto_id and estado='APLICADO' and not pendiente_inicio;
   update public.turno_jornada_cambios_precio set stock_sistema=coalesce(qty,0),
     unidades_vendidas_precio_anterior=greatest(0,coalesce(qty,0)-ch.stock_contado-sold),pendiente_inicio=false where id=ch.id;
 end loop;
 insert into public.turno_jornada_eventos(almacen_id,programacion_id,actor_user_id,tipo,motivo,estado_antes,estado_despues)
 values(d.almacen_id,d.jornada_programacion_id,e.creado_por,'INVENTARIO_INICIAL_AUTOMATICO',note,
  jsonb_build_object('entrega_id',e.id,'final',e.origen_corte_id),jsonb_build_object('inicial',ic,'desde',boundary));
 return ic;
end $$;
revoke all on function public._bc7_heredar_final(uuid) from public,anon,authenticated;

create function public._bc7_herencia_pendiente() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare target uuid;
begin
 if tg_table_name='turno_sesiones' then
   target:=new.id;
 else
   select s.id into target from public.turno_sesiones s where s.almacen_id=new.almacen_id and s.fecha=new.fecha_destino
   and s.bloque='JORNADA' and s.estado in ('PROGRAMADA','PENDIENTE','EN_CURSO','CERRADA_OPERATIVAMENTE')
   and (new.destino_sesion_id is null or new.destino_sesion_id=s.id)
   order by (s.inicial_diferido_de=new.origen_sesion_id) desc nulls last,s.id limit 1;
 end if;
 if target is not null then perform public._bc7_heredar_final(target);end if;
 return null;
end $$;
revoke all on function public._bc7_herencia_pendiente() from public,anon,authenticated;
create constraint trigger bc7_auto_desde_entrega after insert on public.turno_jornada_inventario_entregas
 deferrable initially deferred for each row execute function public._bc7_herencia_pendiente();
create constraint trigger bc7_auto_desde_programacion after insert or update of fecha,estado,jornada_programacion_id on public.turno_sesiones
 deferrable initially deferred for each row when (new.bloque='JORNADA') execute function public._bc7_herencia_pendiente();

-- Catch up only active deferred shifts already waiting for a sealed final.
do $$ declare r record;
begin
 for r in select id from public.turno_sesiones where inicial_diferido_de is not null and estado='EN_CURSO' loop
   perform public._bc7_heredar_final(r.id);
 end loop;
end $$;

-- Follow later approved corrections only while the successor is still editable.
-- Explicit local corrections and historical closings take precedence.
create function public._bc7_actualizar_herencia() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare
 ic uuid;
 dest uuid;
 old_qty numeric;
begin
 select i.id,d.id,l.cantidad_contada into ic,dest,old_qty
 from public.turno_jornada_inventario_cortes f
 join public.turno_jornada_inventario_cortes i on i.origen_corte_id=f.id and i.inicio_heredado_at is not null
 join public.turno_sesiones d on d.id=i.turno_sesion_id
 join public.turno_jornada_inventario_lineas l on l.corte_id=i.id and l.producto_id=new.producto_id
 where f.turno_sesion_id=new.turno_sesion_id and f.tipo='FINAL'
 and d.estado in ('PENDIENTE','PROGRAMADA','EN_CURSO') for update of d;
 if not found or exists(select from public.turno_jornada_inventario_correcciones where turno_sesion_id=dest
   and tipo='INICIAL' and vigente and producto_id=new.producto_id and comentario not like 'Herencia automática del ajuste final %')
   then return new;end if;
 update public.turno_jornada_inventario_correcciones set vigente=false where turno_sesion_id=dest
   and tipo='INICIAL' and vigente and producto_id=new.producto_id;
 if old_qty<>new.cantidad_corregida then
   insert into public.turno_jornada_inventario_correcciones(turno_sesion_id,tipo,producto_id,cantidad_original,cantidad_corregida,comentario,creado_por)
   values(dest,'INICIAL',new.producto_id,old_qty,new.cantidad_corregida,'Herencia automática del ajuste final '||new.id,new.creado_por);
 end if;
 update public.turno_jornada_inventario_entrega_lineas dl set cantidad_efectiva=new.cantidad_corregida
 from public.turno_jornada_inventario_entregas h where h.id=dl.entrega_id and h.destino_sesion_id=dest and dl.producto_id=new.producto_id;
 return new;
end $$;
revoke all on function public._bc7_actualizar_herencia() from public,anon,authenticated;
create trigger bc7_heredar_ajuste after insert on public.turno_jornada_inventario_correcciones
 for each row when (new.tipo='FINAL' and new.vigente) execute function public._bc7_actualizar_herencia();
