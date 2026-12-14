-- A normal final can be entered while the source session is still open.
-- Retry the same idempotent handover as soon as its operating window closes.
create or replace function public._bc7_herencia_pendiente() returns trigger
language plpgsql security definer set search_path=pg_catalog,public,pg_temp as $$
declare target uuid;
begin
 if tg_table_name='turno_sesiones' then
   if new.estado in ('CERRADA_OPERATIVAMENTE','COMPLETADA') then
     select s.id into target from public.turno_jornada_inventario_entregas h
       join public.turno_sesiones s on s.almacen_id=h.almacen_id and s.fecha=h.fecha_destino
       and (h.destino_sesion_id is null or h.destino_sesion_id=s.id)
       where h.origen_sesion_id=new.id and h.estado in ('PENDIENTE_PROGRAMACION','PENDIENTE_RECEPCION')
       and s.bloque='JORNADA' and s.estado in ('PROGRAMADA','PENDIENTE','EN_CURSO','CERRADA_OPERATIVAMENTE')
       order by (s.inicial_diferido_de=h.origen_sesion_id) desc nulls last,s.id limit 1;
     if target is not null then perform public._bc7_heredar_final(target);end if;
   end if;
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
