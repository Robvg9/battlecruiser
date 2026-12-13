-- Consulta de vitrina. No concede permisos de mantenimiento del catálogo.
create or replace function public.bc7_catalogo_precios()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp
as $$
begin
  if public.tiene_permiso('turnos','ver') is not true or not exists (
    select 1 from public.usuarios u join public.roles r on r.id=u.role_id
    where u.id=auth.uid() and lower(trim(r.nombre))='dependienta'
  ) then
    raise exception 'Se requiere una cuenta de dependienta activa.' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'nombre',p.nombre,'unidad',p.unidad,'precio',p.precio_normal
  ) order by p.nombre,p.id),'[]'::jsonb)
  from public.productos p where p.activo and p.archivado_at is null);
end;
$$;
revoke all on function public.bc7_catalogo_precios() from public, anon;
grant execute on function public.bc7_catalogo_precios() to authenticated;
