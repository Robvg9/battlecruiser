-- BC-29: restrict helper RPCs to trusted callers and enforce authorization
-- before the compatibility warehouse lookup. No commercial records are changed.
-- The conversion helper's eight known SQL callers are SECURITY DEFINER
-- functions owned by postgres. The six-argument sales overload only validates
-- input and does not persist sales. The current PWA sends operational overloads.
REVOKE EXECUTE ON FUNCTION public.obtener_conversion_presentacion(uuid,uuid,numeric)
  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.registrar_venta(uuid,text,jsonb,text,numeric,text)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.editar_almacen(
  p_almacen_id uuid, p_idempotency_key uuid, p_tipo text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE v_nombre text;
BEGIN
  IF NOT public.tiene_permiso('almacenes','editar') THEN
    RAISE EXCEPTION 'Sin permiso para editar almacenes' USING ERRCODE='42501';
  END IF;
  SELECT nombre INTO v_nombre FROM public.almacenes WHERE id=p_almacen_id;
  IF v_nombre IS NULL THEN RAISE EXCEPTION 'Almacén no encontrado'; END IF;
  RETURN public.editar_almacen(p_almacen_id,v_nombre,p_tipo,p_idempotency_key);
END;
$function$;
