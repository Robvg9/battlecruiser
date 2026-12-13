-- A loss is counted in physical stock exactly once. Only redistribute its
-- effect between confirmed price checkpoints, never write a stock movement.
create table private.bc7_loss_timing (
  revision bigint generated always as identity primary key,
  session_id uuid not null references public.turno_sesiones(id),
  loss_id uuid not null references public.bajas(id),
  period_key text not null,
  basis text not null,
  actor uuid references public.usuarios(id),
  reason text not null check (length(btrim(reason)) between 5 and 500),
  recorded_at timestamptz not null default clock_timestamp()
);
alter table private.bc7_loss_timing enable row level security;
revoke all on private.bc7_loss_timing from public,anon,authenticated;
create index bc7_loss_latest on private.bc7_loss_timing(session_id,loss_id,revision desc);

DO $patch$
DECLARE def text:=pg_get_functiondef('public.bc7_liquidacion_inventario_jornada(uuid)'::regprocedure);
BEGIN
  IF position($old$  v_lines jsonb:='[]'::jsonb;$old$ in def)=0 THEN RAISE EXCEPTION 'Unexpected bc7_liquidacion_inventario_jornada definition'; END IF;
  def:=replace(def,$old$  v_lines jsonb:='[]'::jsonb;$old$,$new$  v_loss_timing jsonb:='[]'::jsonb;
  v_lines jsonb:='[]'::jsonb;$new$);
  IF position($old$    WITH price_totals AS (
      SELECT c.producto_id,
        sum(c.unidades_vendidas_precio_anterior)::numeric AS old_price_units,
        round(sum(c.unidades_vendidas_precio_anterior*c.precio_anterior),2) AS old_price_amount,
        (array_agg(c.precio_nuevo ORDER BY c.confirmado_en DESC,c.id DESC))[1] AS latest_price,
        jsonb_agg(jsonb_build_object(
          'precio_anterior',c.precio_anterior,
          'precio_nuevo',c.precio_nuevo,
          'stock_sistema',c.stock_sistema,
          'stock_contado',c.stock_contado,
          'unidades_vendidas_precio_anterior',c.unidades_vendidas_precio_anterior,
          'confirmado_en',c.confirmado_en
        ) ORDER BY c.confirmado_en,c.id) AS price_changes
      FROM public.turno_jornada_cambios_precio c
      WHERE c.turno_sesion_id=v_s.id AND c.estado='APLICADO'
      GROUP BY c.producto_id
    ),
    repriced AS (
      SELECT x.value AS line,pt.producto_id,
        coalesce((x.value->>'unidades_vendidas')::numeric,0) AS sold_qty,
        pt.old_price_units,pt.old_price_amount,pt.latest_price,pt.price_changes,
        CASE
          WHEN pt.producto_id IS NULL THEN nullif(x.value->>'importe_estimado','')::numeric
          WHEN coalesce((x.value->>'unidades_vendidas')::numeric,0)<pt.old_price_units-0.0001 THEN NULL
          WHEN coalesce((x.value->>'unidades_vendidas')::numeric,0)<0 THEN NULL
          ELSE round(pt.old_price_amount
            + greatest(0,(x.value->>'unidades_vendidas')::numeric-pt.old_price_units)*pt.latest_price,2)
        END AS repriced_amount,
        pt.producto_id IS NOT NULL
          AND coalesce((x.value->>'unidades_vendidas')::numeric,0)<pt.old_price_units-0.0001 AS inconsistent
      FROM jsonb_array_elements(coalesce(v_lines,'[]'::jsonb)) x(value)
      LEFT JOIN price_totals pt ON pt.producto_id=(x.value->>'producto_id')::uuid
    )
    SELECT
      coalesce(jsonb_agg(
        line || CASE WHEN producto_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
          'precio_unitario',latest_price,
          'estado_precio','PRECIO_CAMBIADO_CON_CONTEO',
          'precio_cambios_aplicado',true,
          'precio_cambios',price_changes,
          'precio_tramos_inconsistentes',inconsistent,
          'importe_estimado',repriced_amount
        ) END ORDER BY line->>'nombre'
      ),'[]'::jsonb),
      count(*),
      count(*) FILTER(WHERE (repriced_amount IS NOT NULL AND sold_qty>=0) OR sold_qty=0),
      count(*) FILTER(WHERE sold_qty<0),
      count(*) FILTER(WHERE sold_qty>0 AND repriced_amount IS NULL),
      coalesce(sum(sold_qty),0),
      CASE WHEN count(*) FILTER(WHERE (repriced_amount IS NULL AND sold_qty>0) OR sold_qty<0)>0
        THEN NULL ELSE round(coalesce(sum(repriced_amount),0),2) END
    INTO v_lines,v_total_lines,v_priced_lines,v_negative_lines,
         v_missing_price_sold,v_total_units,v_sales_total
    FROM repriced;
  END IF;


  -- Explicit historical price tranches are the canonical amounts in every reader.
  IF EXISTS(SELECT 1 FROM public.turno_jornada_precio_tramos t WHERE t.turno_sesion_id=v_s.id AND t.vigente) THEN
    WITH tranche AS (
      SELECT t.producto_id,sum(t.cantidad) qty,round(sum(t.cantidad*t.precio_unitario),2) amount,
        jsonb_agg(jsonb_build_object('cantidad',t.cantidad,'precio_unitario',t.precio_unitario) ORDER BY t.precio_unitario,t.id) details
      FROM public.turno_jornada_precio_tramos t WHERE t.turno_sesion_id=v_s.id AND t.vigente GROUP BY t.producto_id
    ), priced AS (
      SELECT x.value line, t.producto_id,t.details,t.qty,
        (x.value->>'unidades_vendidas')::numeric sold,
        CASE WHEN t.producto_id IS NULL THEN nullif(x.value->>'importe_estimado','')::numeric
          WHEN abs(t.qty-(x.value->>'unidades_vendidas')::numeric)<=0.0001 AND t.qty>0 THEN t.amount
          ELSE NULL END amount
      FROM jsonb_array_elements(v_lines) x(value) LEFT JOIN tranche t ON t.producto_id=(x.value->>'producto_id')::uuid
    )
    SELECT coalesce(jsonb_agg(line || CASE WHEN producto_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
        'precio_unitario',CASE WHEN amount IS NOT NULL THEN round(amount/nullif(qty,0),4) ELSE NULL END,
        'estado_precio','PRECIOS_POR_TRAMOS','precio_tramos',details,'precio_tramos_inconsistentes',amount IS NULL,
        'importe_estimado',amount) END ORDER BY line->>'nombre'),'[]'::jsonb),
      count(*),count(*) FILTER(WHERE sold>=0 AND (amount IS NOT NULL OR (sold=0 AND producto_id IS NULL))),
      count(*) FILTER(WHERE sold<0),count(*) FILTER(WHERE (sold>0 OR producto_id IS NOT NULL) AND amount IS NULL),
      coalesce(sum(sold),0),CASE WHEN count(*) FILTER(WHERE sold<0 OR ((sold>0 OR producto_id IS NOT NULL) AND amount IS NULL))>0 THEN NULL ELSE round(coalesce(sum(amount),0),2) END
    INTO v_lines,v_total_lines,v_priced_lines,v_negative_lines,v_missing_price_sold,v_total_units,v_sales_total FROM priced;
  END IF;
$old$ in def)=0 THEN RAISE EXCEPTION 'Unexpected bc7_liquidacion_inventario_jornada definition'; END IF;
  def:=replace(def,$old$    WITH price_totals AS (
      SELECT c.producto_id,
        sum(c.unidades_vendidas_precio_anterior)::numeric AS old_price_units,
        round(sum(c.unidades_vendidas_precio_anterior*c.precio_anterior),2) AS old_price_amount,
        (array_agg(c.precio_nuevo ORDER BY c.confirmado_en DESC,c.id DESC))[1] AS latest_price,
        jsonb_agg(jsonb_build_object(
          'precio_anterior',c.precio_anterior,
          'precio_nuevo',c.precio_nuevo,
          'stock_sistema',c.stock_sistema,
          'stock_contado',c.stock_contado,
          'unidades_vendidas_precio_anterior',c.unidades_vendidas_precio_anterior,
          'confirmado_en',c.confirmado_en
        ) ORDER BY c.confirmado_en,c.id) AS price_changes
      FROM public.turno_jornada_cambios_precio c
      WHERE c.turno_sesion_id=v_s.id AND c.estado='APLICADO'
      GROUP BY c.producto_id
    ),
    repriced AS (
      SELECT x.value AS line,pt.producto_id,
        coalesce((x.value->>'unidades_vendidas')::numeric,0) AS sold_qty,
        pt.old_price_units,pt.old_price_amount,pt.latest_price,pt.price_changes,
        CASE
          WHEN pt.producto_id IS NULL THEN nullif(x.value->>'importe_estimado','')::numeric
          WHEN coalesce((x.value->>'unidades_vendidas')::numeric,0)<pt.old_price_units-0.0001 THEN NULL
          WHEN coalesce((x.value->>'unidades_vendidas')::numeric,0)<0 THEN NULL
          ELSE round(pt.old_price_amount
            + greatest(0,(x.value->>'unidades_vendidas')::numeric-pt.old_price_units)*pt.latest_price,2)
        END AS repriced_amount,
        pt.producto_id IS NOT NULL
          AND coalesce((x.value->>'unidades_vendidas')::numeric,0)<pt.old_price_units-0.0001 AS inconsistent
      FROM jsonb_array_elements(coalesce(v_lines,'[]'::jsonb)) x(value)
      LEFT JOIN price_totals pt ON pt.producto_id=(x.value->>'producto_id')::uuid
    )
    SELECT
      coalesce(jsonb_agg(
        line || CASE WHEN producto_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
          'precio_unitario',latest_price,
          'estado_precio','PRECIO_CAMBIADO_CON_CONTEO',
          'precio_cambios_aplicado',true,
          'precio_cambios',price_changes,
          'precio_tramos_inconsistentes',inconsistent,
          'importe_estimado',repriced_amount
        ) END ORDER BY line->>'nombre'
      ),'[]'::jsonb),
      count(*),
      count(*) FILTER(WHERE (repriced_amount IS NOT NULL AND sold_qty>=0) OR sold_qty=0),
      count(*) FILTER(WHERE sold_qty<0),
      count(*) FILTER(WHERE sold_qty>0 AND repriced_amount IS NULL),
      coalesce(sum(sold_qty),0),
      CASE WHEN count(*) FILTER(WHERE (repriced_amount IS NULL AND sold_qty>0) OR sold_qty<0)>0
        THEN NULL ELSE round(coalesce(sum(repriced_amount),0),2) END
    INTO v_lines,v_total_lines,v_priced_lines,v_negative_lines,
         v_missing_price_sold,v_total_units,v_sales_total
    FROM repriced;
  END IF;


  -- Explicit historical price tranches are the canonical amounts in every reader.
  IF EXISTS(SELECT 1 FROM public.turno_jornada_precio_tramos t WHERE t.turno_sesion_id=v_s.id AND t.vigente) THEN
    WITH tranche AS (
      SELECT t.producto_id,sum(t.cantidad) qty,round(sum(t.cantidad*t.precio_unitario),2) amount,
        jsonb_agg(jsonb_build_object('cantidad',t.cantidad,'precio_unitario',t.precio_unitario) ORDER BY t.precio_unitario,t.id) details
      FROM public.turno_jornada_precio_tramos t WHERE t.turno_sesion_id=v_s.id AND t.vigente GROUP BY t.producto_id
    ), priced AS (
      SELECT x.value line, t.producto_id,t.details,t.qty,
        (x.value->>'unidades_vendidas')::numeric sold,
        CASE WHEN t.producto_id IS NULL THEN nullif(x.value->>'importe_estimado','')::numeric
          WHEN abs(t.qty-(x.value->>'unidades_vendidas')::numeric)<=0.0001 AND t.qty>0 THEN t.amount
          ELSE NULL END amount
      FROM jsonb_array_elements(v_lines) x(value) LEFT JOIN tranche t ON t.producto_id=(x.value->>'producto_id')::uuid
    )
    SELECT coalesce(jsonb_agg(line || CASE WHEN producto_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
        'precio_unitario',CASE WHEN amount IS NOT NULL THEN round(amount/nullif(qty,0),4) ELSE NULL END,
        'estado_precio','PRECIOS_POR_TRAMOS','precio_tramos',details,'precio_tramos_inconsistentes',amount IS NULL,
        'importe_estimado',amount) END ORDER BY line->>'nombre'),'[]'::jsonb),
      count(*),count(*) FILTER(WHERE sold>=0 AND (amount IS NOT NULL OR (sold=0 AND producto_id IS NULL))),
      count(*) FILTER(WHERE sold<0),count(*) FILTER(WHERE (sold>0 OR producto_id IS NOT NULL) AND amount IS NULL),
      coalesce(sum(sold),0),CASE WHEN count(*) FILTER(WHERE sold<0 OR ((sold>0 OR producto_id IS NOT NULL) AND amount IS NULL))>0 THEN NULL ELSE round(coalesce(sum(amount),0),2) END
    INTO v_lines,v_total_lines,v_priced_lines,v_negative_lines,v_missing_price_sold,v_total_units,v_sales_total FROM priced;
  END IF;
$old$,$new$    -- The checkpoint following approval already accounts for this loss.
    -- Move its impact only when the owner selects an earlier checkpoint.
    WITH losses AS (
      SELECT b.id,b.cantidad,coalesce(p.producto_padre_id,p.id) product_id,
        coalesce(b.fecha_revision,b.actualizado_en,b.creado_en) approved_at
    FROM public.bajas b
    JOIN public.productos p ON p.id=b.producto_id
    WHERE b.almacen_id=v_s.almacen_id AND b.estado='APROBADA'
      AND (
        b.turno_sesion_id=v_s.id
        OR EXISTS(
          SELECT 1 FROM public.turno_jornada_movimiento_revision mr
          WHERE mr.turno_sesion_id=v_s.id
            AND mr.tipo_movimiento='BAJA'
            AND mr.movimiento_id=b.id
            AND mr.clasificacion='ANTES_CORTE'
        )
      )
      AND (
        (coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)>v_start_at
          AND coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)<=v_end_at
          AND NOT EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
            WHERE mr.turno_sesion_id=v_s.id AND mr.tipo_movimiento='BAJA'
              AND mr.movimiento_id=b.id AND mr.clasificacion='DESPUES_CORTE'))
        OR (coalesce(b.fecha_revision,b.actualizado_en,b.creado_en)>v_start_at
          AND EXISTS(SELECT 1 FROM public.turno_jornada_movimiento_revision mr
            WHERE mr.turno_sesion_id=v_s.id AND mr.tipo_movimiento='BAJA'
              AND mr.movimiento_id=b.id AND mr.clasificacion='ANTES_CORTE'))
      )
    ), options AS (
      SELECT l.*,c.id change_id,c.confirmado_en,c.precio_anterior,c.precio_nuevo,
        row_number() over(partition by l.id order by c.confirmado_en,c.id) pos,
        count(*) over(partition by l.id) total
      FROM losses l JOIN public.turno_jornada_cambios_precio c
        ON c.producto_id=l.product_id AND c.turno_sesion_id=v_s.id AND c.estado='APLICADO'
        AND c.confirmado_en<l.approved_at
    ), grouped AS (
      SELECT id,product_id,cantidad,approved_at,
        jsonb_agg(jsonb_build_object('key',change_id,'fecha',confirmado_en,'precio',precio_anterior)
          order by pos) || jsonb_build_array(jsonb_build_object('key','after','fecha',max(confirmado_en),
            'precio',max(precio_nuevo) filter(where pos=total))) choices
      FROM options GROUP BY id,product_id,cantidad,approved_at
    ), scoped AS (
      SELECT g.*,p.nombre,
        md5(jsonb_build_array(g.id,g.product_id,g.cantidad,extract(epoch from approved_at),
          (select jsonb_agg(jsonb_build_array(o->>'key',o->>'precio',extract(epoch from (o->>'fecha')::timestamptz)) order by ord)
           from jsonb_array_elements(g.choices) with ordinality e(o,ord)))::text) basis,
        (SELECT c.id FROM public.turno_jornada_cambios_precio c
          WHERE c.producto_id=g.product_id AND c.turno_sesion_id=v_s.id AND c.estado='APLICADO'
            AND c.confirmado_en>=g.approved_at ORDER BY c.confirmado_en,c.id LIMIT 1) original
      FROM grouped g join public.productos p on p.id=g.product_id
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',g.id,'producto_id',g.product_id,'nombre',g.nombre,
      'cantidad',g.cantidad,'opciones',g.choices,'base',g.basis,'original',g.original,
      'elegido',decision.period_key,'revision',coalesce(decision.revision,0),
      'precio',(select (o->>'precio')::numeric from jsonb_array_elements(g.choices) o where o->>'key'=decision.period_key))
      order by g.nombre,g.id),'[]'::jsonb) INTO v_loss_timing
    FROM scoped g LEFT JOIN LATERAL (
      SELECT d.period_key,d.revision FROM private.bc7_loss_timing d
      WHERE d.session_id=v_s.id AND d.loss_id=g.id AND d.basis=g.basis
      ORDER BY d.revision DESC LIMIT 1
    ) decision on true;

    WITH adjusted AS (
      SELECT c.*,
        c.unidades_vendidas_precio_anterior + coalesce((
          select sum((d->>'cantidad')::numeric *
            (case when d->>'original'=c.id::text then 1 else 0 end -
             case when d->>'elegido'=c.id::text then 1 else 0 end))
          from jsonb_array_elements(v_loss_timing) d
          where d->>'elegido' is not null and d->>'elegido'<>'after'
            and d->>'producto_id'=c.producto_id::text
        ),0) sold_before
      FROM public.turno_jornada_cambios_precio c
      WHERE c.turno_sesion_id=v_s.id AND c.estado='APLICADO'
    ), price_totals AS (
      SELECT c.producto_id,
        bool_or(c.sold_before<0) bad_period,sum(c.sold_before)::numeric AS old_price_units,
        round(sum(c.sold_before*c.precio_anterior),2) AS old_price_amount,
        (array_agg(c.precio_nuevo ORDER BY c.confirmado_en DESC,c.id DESC))[1] AS latest_price,
        jsonb_agg(jsonb_build_object(
          'precio_anterior',c.precio_anterior,
          'precio_nuevo',c.precio_nuevo,
          'stock_sistema',c.stock_sistema,
          'stock_contado',c.stock_contado,
          'unidades_vendidas_precio_anterior',c.sold_before,
          'confirmado_en',c.confirmado_en
        ) ORDER BY c.confirmado_en,c.id) AS price_changes
      FROM adjusted c
      WHERE c.turno_sesion_id=v_s.id AND c.estado='APLICADO'
      GROUP BY c.producto_id
    ),
    repriced AS (
      SELECT x.value AS line,pt.producto_id,
        coalesce((x.value->>'unidades_vendidas')::numeric,0) AS sold_qty,
        pt.old_price_units,pt.old_price_amount,pt.latest_price,pt.price_changes,
        CASE
          WHEN pt.producto_id IS NULL THEN nullif(x.value->>'importe_estimado','')::numeric
          WHEN pt.bad_period OR coalesce((x.value->>'unidades_vendidas')::numeric,0)<pt.old_price_units-0.0001 THEN NULL
          WHEN coalesce((x.value->>'unidades_vendidas')::numeric,0)<0 THEN NULL
          ELSE round(pt.old_price_amount
            + greatest(0,(x.value->>'unidades_vendidas')::numeric-pt.old_price_units)*pt.latest_price,2)
        END AS repriced_amount,
        pt.producto_id IS NOT NULL
          AND (pt.bad_period OR coalesce((x.value->>'unidades_vendidas')::numeric,0)<pt.old_price_units-0.0001) AS inconsistent
      FROM jsonb_array_elements(coalesce(v_lines,'[]'::jsonb)) x(value)
      LEFT JOIN price_totals pt ON pt.producto_id=(x.value->>'producto_id')::uuid
    )
    SELECT
      coalesce(jsonb_agg(
        line || CASE WHEN producto_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
          'precio_unitario',latest_price,
          'estado_precio','PRECIO_CAMBIADO_CON_CONTEO',
          'precio_cambios_aplicado',true,
          'precio_cambios',price_changes,
          'precio_tramos_inconsistentes',inconsistent,
          'importe_estimado',repriced_amount
        ) END ORDER BY line->>'nombre'
      ),'[]'::jsonb),
      count(*),
      count(*) FILTER(WHERE (repriced_amount IS NOT NULL AND sold_qty>=0) OR sold_qty=0),
      count(*) FILTER(WHERE sold_qty<0),
      count(*) FILTER(WHERE sold_qty>0 AND repriced_amount IS NULL),
      coalesce(sum(sold_qty),0),
      CASE WHEN count(*) FILTER(WHERE (repriced_amount IS NULL AND sold_qty>0) OR sold_qty<0)>0
        THEN NULL ELSE round(coalesce(sum(repriced_amount),0),2) END
    INTO v_lines,v_total_lines,v_priced_lines,v_negative_lines,
         v_missing_price_sold,v_total_units,v_sales_total
    FROM repriced;
  END IF;


  -- Explicit historical price tranches are the canonical amounts in every reader.
  IF EXISTS(SELECT 1 FROM public.turno_jornada_precio_tramos t WHERE t.turno_sesion_id=v_s.id AND t.vigente) THEN
    WITH tranche AS (
      SELECT t.producto_id,sum(t.cantidad) qty,round(sum(t.cantidad*t.precio_unitario),2) amount,
        jsonb_agg(jsonb_build_object('cantidad',t.cantidad,'precio_unitario',t.precio_unitario) ORDER BY t.precio_unitario,t.id) details
      FROM public.turno_jornada_precio_tramos t WHERE t.turno_sesion_id=v_s.id AND t.vigente GROUP BY t.producto_id
    ), priced AS (
      SELECT x.value line, t.producto_id,t.details,t.qty,
        (x.value->>'unidades_vendidas')::numeric sold,
        CASE WHEN t.producto_id IS NULL THEN nullif(x.value->>'importe_estimado','')::numeric
          WHEN abs(t.qty-(x.value->>'unidades_vendidas')::numeric)<=0.0001 AND t.qty>0 THEN t.amount
          ELSE NULL END amount
      FROM jsonb_array_elements(v_lines) x(value) LEFT JOIN tranche t ON t.producto_id=(x.value->>'producto_id')::uuid
    )
    SELECT coalesce(jsonb_agg(line || CASE WHEN producto_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
        'precio_unitario',CASE WHEN amount IS NOT NULL THEN round(amount/nullif(qty,0),4) ELSE NULL END,
        'estado_precio','PRECIOS_POR_TRAMOS','precio_tramos',details,'precio_tramos_inconsistentes',amount IS NULL,
        'importe_estimado',amount) END ORDER BY line->>'nombre'),'[]'::jsonb),
      count(*),count(*) FILTER(WHERE sold>=0 AND (amount IS NOT NULL OR (sold=0 AND producto_id IS NULL))),
      count(*) FILTER(WHERE sold<0),count(*) FILTER(WHERE (sold>0 OR producto_id IS NOT NULL) AND amount IS NULL),
      coalesce(sum(sold),0),CASE WHEN count(*) FILTER(WHERE sold<0 OR ((sold>0 OR producto_id IS NOT NULL) AND amount IS NULL))>0 THEN NULL ELSE round(coalesce(sum(amount),0),2) END
    INTO v_lines,v_total_lines,v_priced_lines,v_negative_lines,v_missing_price_sold,v_total_units,v_sales_total FROM priced;
  END IF;
$new$);
  IF position($old$coalesce(cert.precio,b.bc_precio_venta_registro) precio$old$ in def)=0 THEN RAISE EXCEPTION 'Unexpected bc7_liquidacion_inventario_jornada definition'; END IF;
  def:=replace(def,$old$coalesce(cert.precio,b.bc_precio_venta_registro) precio$old$,$new$coalesce(timing.precio,cert.precio,b.bc_precio_venta_registro) precio$new$);
  IF position($old$CASE WHEN cert.id IS NOT NULL THEN 'CERTIFICADO_ADMIN'$old$ in def)=0 THEN RAISE EXCEPTION 'Unexpected bc7_liquidacion_inventario_jornada definition'; END IF;
  def:=replace(def,$old$CASE WHEN cert.id IS NOT NULL THEN 'CERTIFICADO_ADMIN'$old$,$new$CASE WHEN timing.precio IS NOT NULL THEN 'MOMENTO_BAJA' WHEN cert.id IS NOT NULL THEN 'CERTIFICADO_ADMIN'$new$);
  IF position($old$cert ON true
      WHERE b.almacen_id$old$ in def)=0 THEN RAISE EXCEPTION 'Unexpected bc7_liquidacion_inventario_jornada definition'; END IF;
  def:=replace(def,$old$cert ON true
      WHERE b.almacen_id$old$,$new$cert ON true
      LEFT JOIN LATERAL (SELECT (d->>'precio')::numeric precio FROM jsonb_array_elements(v_loss_timing) d
        WHERE d->>'id'=b.id::text) timing ON true
      WHERE b.almacen_id$new$);
  IF position($old$'aplica',true,'calculable',v_complete,$old$ in def)=0 THEN RAISE EXCEPTION 'Unexpected bc7_liquidacion_inventario_jornada definition'; END IF;
  def:=replace(def,$old$'aplica',true,'calculable',v_complete,$old$,$new$'aplica',true,'calculable',v_complete,'bajas_por_precio',v_loss_timing,$new$);
  EXECUTE def;
END $patch$;

DO $patch$
DECLARE def text:=pg_get_functiondef('public.bc7_resolver_revision_jornada(uuid,text,text)'::regprocedure);
BEGIN
  IF position($old$      IF coalesce((v_liq->>'calculable')$old$ in def)=0 THEN RAISE EXCEPTION 'Unexpected bc7_resolver_revision_jornada definition'; END IF;
  def:=replace(def,$old$      IF coalesce((v_liq->>'calculable')$old$,$new$      IF EXISTS(SELECT 1 FROM jsonb_array_elements(v_liq->'bajas_por_precio') d WHERE d->>'elegido' IS NULL) THEN
        RAISE EXCEPTION 'Indica cuándo ocurrieron las bajas con cambios de precio antes de aprobar.' USING ERRCODE='23514';
      END IF;
      IF coalesce((v_liq->>'calculable')$new$);
  EXECUTE def;
END $patch$;

create function public.bc7_guardar_momento_baja(p_sesion uuid,p_baja uuid,p_periodo text,p_base text,p_revision bigint,p_motivo text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $fn$
declare s public.turno_sesiones; t public.turnos; item jsonb; rev bigint;
begin
  if auth.uid() is null or public.bc_actor_is_admin() is not true then
    raise exception 'Solo Administración puede asignar la baja.' using errcode='42501';
  end if;
  select * into strict s from public.turno_sesiones where id=p_sesion and bloque='JORNADA';
  select * into strict t from public.turnos where id=s.turno_id for update;
  select * into strict s from public.turno_sesiones where id=p_sesion and turno_id=t.id for update;
  if s.estado not in ('CERRADA_OPERATIVAMENTE','COMPLETADA') or coalesce(t.estado_maestro,t.estado) in ('CERRADO','CANCELADO') then
    raise exception 'Solo se puede decidir durante la revisión de una jornada sin aprobar.';
  end if;
  if length(trim(coalesce(p_motivo,''))) not between 5 and 500 then raise exception 'Indica dónde verificaste el momento de la baja.'; end if;
  perform 1 from public.bajas where id=p_baja and estado='APROBADA' and almacen_id=s.almacen_id for update;
  if not found then raise exception 'Revisa el estado de la baja.'; end if;
  select x into item from jsonb_array_elements(public.bc7_liquidacion_inventario_jornada(p_sesion)->'bajas_por_precio') x
    where x->>'id'=p_baja::text;
  if item is null or item->>'base' is distinct from p_base or not exists(
    select 1 from jsonb_array_elements(item->'opciones') o where o->>'key'=p_periodo
  ) then raise exception 'Los datos cambiaron. Actualiza la revisión y vuelve a elegir.'; end if;
  if item->>'elegido'=p_periodo then return jsonb_build_object('ok',true,'repetido',true); end if;
  if (item->>'revision')::bigint is distinct from p_revision then raise exception 'Otra persona modificó esta baja. Actualiza la revisión.'; end if;
  insert into private.bc7_loss_timing(session_id,loss_id,period_key,basis,actor,reason)
    values(p_sesion,p_baja,p_periodo,p_base,auth.uid(),trim(p_motivo)) returning revision into rev;
  return jsonb_build_object('ok',true,'revision',rev);
end $fn$;
revoke all on function public.bc7_guardar_momento_baja(uuid,uuid,text,text,bigint,text) from public,anon;
grant execute on function public.bc7_guardar_momento_baja(uuid,uuid,text,text,bigint,text) to authenticated;
