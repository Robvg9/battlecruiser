-- Disposable regression contract for multi-day retail Jornada final inventory.
-- Reproduces late-created products present through purchases, an approved
-- Jornada reinvestment, or an inbound transfer pending Owner attribution.
-- Purchases outside the period/warehouse and transfers owned by another session stay excluded.
\set ON_ERROR_STOP on
BEGIN;

DO $test$
DECLARE
  v_owner uuid:='20000000-0000-0000-0000-000000000001';
  v_worker uuid:='20000000-0000-0000-0000-000000000002';
  v_warehouse uuid:=gen_random_uuid();
  v_source_warehouse uuid:=gen_random_uuid();
  v_turn uuid:=gen_random_uuid();
  v_program uuid:=gen_random_uuid();
  v_program_day2 uuid:=gen_random_uuid();
  v_session uuid:=gen_random_uuid();
  v_session_day2 uuid:=gen_random_uuid();
  v_tranche uuid:=gen_random_uuid();
  v_pan uuid:='31000000-0000-0000-0000-000000000001';
  v_juice uuid:='31000000-0000-0000-0000-000000000002';
  v_mani uuid:=gen_random_uuid();
  v_paniqueque uuid:=gen_random_uuid();
  v_pastel uuid:=gen_random_uuid();
  v_foreign_product uuid:=gen_random_uuid();
  v_period_cream uuid:=gen_random_uuid();
  v_period_malta uuid:=gen_random_uuid();
  v_period_parranda uuid:=gen_random_uuid();
  v_period_purchase uuid:=gen_random_uuid();
  v_period_transfer_product uuid:=gen_random_uuid();
  v_in_period_transfer uuid:=gen_random_uuid();
  v_purchase_outside_period uuid:=gen_random_uuid();
  v_purchase_other_warehouse uuid:=gen_random_uuid();
  v_transfer uuid:=gen_random_uuid();
  v_foreign_transfer uuid:=gen_random_uuid();
  v_reinvestment uuid:=gen_random_uuid();
  v_initial_cut uuid:=gen_random_uuid();
  v_detail jsonb;
  v_result jsonb;
  v_error boolean:=false;
  v_line_count integer;
  v_start date:=(now() AT TIME ZONE 'America/Havana')::date-5;
  v_end date:=(now() AT TIME ZONE 'America/Havana')::date-3;
  v_cutoff timestamptz;
BEGIN
  v_cutoff:=((v_end+1)::timestamp AT TIME ZONE 'America/Havana');

  INSERT INTO public.almacenes(id,nombre,tipo,activo)
  VALUES
    (v_warehouse,'Jornada final inventory period products fixture','minorista',true),
    (v_source_warehouse,'Jornada transfer source fixture','mayorista',true);

  -- Required by the current programmed-Jornada salary trigger for dependientas.
  INSERT INTO public.almacen_dependienta_configuracion(
    almacen_id,usuario_id,activo,salario_porcentaje_permanente
  ) VALUES(v_warehouse,v_worker,true,5);

  -- The fixture spans multiple days. Two opening families predate the period;
  -- products created after its cutoff are admitted only when the Jornada has
  -- evidence for them (purchase, approved reinvestment, or unassigned transfer).
  UPDATE public.productos
  SET created_at=v_cutoff-interval '2 days'
  WHERE id IN (v_pan,v_juice);

  INSERT INTO public.productos(id,nombre,unidad,activo,precio_normal,created_at)
  VALUES
    (v_mani,'Mani en Grano','ud',true,280,v_cutoff+interval '1 day'),
    (v_paniqueque,'Paniqueque Redondo','ud',true,70,v_cutoff+interval '1 day'),
    (v_pastel,'Pastel de $180','ud',true,180,v_cutoff+interval '1 day'),
    (v_foreign_product,'Producto de otra Jornada','ud',true,90,v_cutoff+interval '1 day'),
    (v_period_cream,'Crema de leche','ud',true,220,v_cutoff-interval '12 hours'),
    (v_period_malta,'Malta Guajira','ud',true,1000,v_cutoff-interval '12 hours'),
    (v_period_parranda,'Cerveza Parranda 330ml','ud',true,800,v_cutoff-interval '12 hours'),
    (v_period_transfer_product,'Cigarros Hupman Con Filtro jornada','ud',true,1800,((v_end::timestamp+interval '12 hours') AT TIME ZONE 'America/Havana')),
    (v_period_purchase,'Cerveza Parranda 500ml compra en jornada','ud',true,950,v_cutoff+interval '1 day'),
    (v_purchase_outside_period,'Producto comprado fuera del período','ud',true,90,v_cutoff+interval '1 day'),
    (v_purchase_other_warehouse,'Producto comprado en otro almacén','ud',true,90,v_cutoff+interval '1 day');

  INSERT INTO public.stock(producto_id,almacen_id,cantidad,minimo)
  VALUES
    (v_pan,v_warehouse,10,1),
    (v_juice,v_warehouse,5,1),
    (v_mani,v_warehouse,24,1),
    (v_paniqueque,v_warehouse,40,1),
    (v_pastel,v_warehouse,60,1),
    (v_foreign_product,v_warehouse,99,1),
    (v_period_transfer_product,v_warehouse,20,0);

  -- A purchase after opening within the programmed period must be countable.
  -- Purchases outside the period or in another warehouse must stay excluded.
  INSERT INTO public.lotes_compra(
    almacen_id,producto_id,origen,fecha_compra,cantidad_inicial,cantidad_restante,costo_unitario,usuario_id
  ) VALUES
    (v_warehouse,v_period_purchase,'compra',((v_start+2)::timestamp+interval '10 hours') AT TIME ZONE 'America/Havana',24,24,1,v_worker),
    (v_warehouse,v_purchase_outside_period,'compra',v_cutoff+interval '1 hour',7,7,1,v_worker),
    (v_source_warehouse,v_purchase_other_warehouse,'compra',((v_start+2)::timestamp+interval '10 hours') AT TIME ZONE 'America/Havana',8,8,1,v_worker);

  INSERT INTO public.turnos(
    id,usuario_id,usuario_nombre,almacen_id,fecha,estado,creado_por,created_by,
    estado_maestro,dias_turno
  ) VALUES(
    v_turn,v_owner,'Dueño fixture',v_warehouse,v_start,'ABIERTO',v_owner,v_owner,
    'EN_CURSO',3
  );

  INSERT INTO public.turno_jornada_programacion(
    id,turno_id,almacen_id,numero_dia,fecha,fecha_fin,trabaja,responsable_id,
    hora_inicio_prevista,hora_fin_prevista,zona_horaria,patron_id,estado,
    creado_por,actualizado_por
  ) VALUES
    (v_program,v_turn,v_warehouse,1,v_start,v_end,true,v_worker,
      '07:00','23:00','America/Havana',NULL,'PROGRAMADA',v_owner,v_owner),
    (v_program_day2,v_turn,v_warehouse,2,v_end+1,v_end+1,true,v_worker,
      '07:00','23:00','America/Havana',NULL,'PROGRAMADA',v_owner,v_owner);

  INSERT INTO public.turno_sesiones(
    id,turno_id,almacen_id,numero_dia,bloque,fecha,estado,jornada_programacion_id,apertura_retroactiva
  ) VALUES
    (v_session,v_turn,v_warehouse,1,'JORNADA',v_start,'PROGRAMADA',v_program,true),
    (v_session_day2,v_turn,v_warehouse,2,'JORNADA',v_end+1,'PROGRAMADA',v_program_day2,true);

  INSERT INTO public.turno_asignaciones(turno_sesion_id,turno_id,usuario_id,asignado_por)
  VALUES(v_session,v_turn,v_worker,v_owner);

  INSERT INTO public.turno_jornada_inventario_cortes(
    id,turno_sesion_id,tipo,estado,creado_por,confirmado_por,observacion,creado_en,confirmado_en
  ) VALUES(
    v_initial_cut,v_session,'INICIAL','CONFIRMADO',v_worker,v_worker,'Opening physical count fixture',
    ((v_start+2)::timestamp+interval '7 hours') AT TIME ZONE 'America/Havana',
    ((v_start+2)::timestamp+interval '7 hours') AT TIME ZONE 'America/Havana'
  );

  INSERT INTO public.turno_jornada_inventario_lineas(corte_id,producto_id,cantidad_contada,stock_sistema)
  VALUES
    (v_initial_cut,v_pan,10,10),
    (v_initial_cut,v_juice,5,5),
    (v_initial_cut,v_period_cream,1,1),
    (v_initial_cut,v_period_malta,1,1),
    (v_initial_cut,v_period_parranda,1,1);

  INSERT INTO public.turno_tramos(id,turno_id,turno_sesion_id,usuario_id,tipo,estado,inicio_at)
  VALUES(v_tranche,v_turn,v_session,v_worker,'NORMAL','ACTIVO',now()-interval '1 hour');
  UPDATE public.turno_sesiones SET estado='EN_CURSO' WHERE id=v_session;

  -- An approved reinvestment is directly linked to this Jornada and contributes
  -- a late-created product even though the catalogue cutoff has passed.
  INSERT INTO public.reinversiones(
    id,almacen_id,turno_id,proveedor,fecha,total,usuario_id,usuario_nombre,
    idempotency_key,turno_sesion_id,turno_tramo_id,estado,revisado_por,revisado_nombre,fecha_revision
  ) VALUES(
    v_reinvestment,v_warehouse,v_turn,'Fixture reinversion',now(),8400,
    v_worker,'Dependienta fixture',gen_random_uuid(),v_session,v_tranche,'APROBADA',
    v_owner,'Dueño fixture',now()
  );
  INSERT INTO public.reinversiones_lineas(
    reinversion_id,producto_id,cantidad_base,costo_total,costo_unitario
  ) VALUES(v_reinvestment,v_pastel,60,8400,140);

  -- One completed inbound transfer was entered after the operating period. Its
  -- two products are countable in this historical final snapshot, but the
  -- transfer remains un-attributed until the Owner reviews it.
  INSERT INTO public.transferencias(
    id,almacen_origen_id,almacen_destino_id,estado,creado_por,fecha,recibido_por
  ) VALUES
    (v_transfer,v_source_warehouse,v_warehouse,'completada',v_owner,now(),v_worker),
    (v_foreign_transfer,v_source_warehouse,v_warehouse,'completada',v_owner,now(),v_worker),
    (v_in_period_transfer,v_source_warehouse,v_warehouse,'completada',v_owner,((v_end::timestamp+interval '17 hours') AT TIME ZONE 'America/Havana'),v_worker);

  INSERT INTO public.transferencias_lineas(id,transferencia_id,producto_id,cantidad)
  VALUES
    (gen_random_uuid(),v_transfer,v_mani,24),
    (gen_random_uuid(),v_transfer,v_paniqueque,40),
    (gen_random_uuid(),v_foreign_transfer,v_foreign_product,99),
    (gen_random_uuid(),v_in_period_transfer,v_period_transfer_product,20);

  -- The second transfer is explicitly attributed to Day 2, so it must not
  -- leak into this session's final product set.
  INSERT INTO public.turno_jornada_entradas_vinculadas(
    turno_sesion_id,transferencia_id,vinculado_por
  ) VALUES(v_session_day2,v_foreign_transfer,v_owner);

  -- Complete the independent close prerequisites so this contract reaches the inventory gate as a normal assigned worker.
  INSERT INTO public.turno_jornada_entregas_diarias(
    turno_sesion_id,turno_tramo_id,almacen_id,fecha,monto_declarado,estado,creado_por,idempotency_key
  )
  SELECT v_session,v_tranche,v_warehouse,day::date,0,'PENDIENTE',v_worker,gen_random_uuid()
  FROM generate_series(v_start::timestamp,v_end::timestamp,interval '1 day') day;
  INSERT INTO public.turno_jornada_confirmaciones(
    turno_sesion_id,gastos_completado,gastos_completado_por,gastos_completado_at,
    reinversiones_completado,reinversiones_completado_por,reinversiones_completado_at,
    bajas_completado,bajas_completado_por,bajas_completado_at
  ) VALUES(
    v_session,true,v_worker,now(),true,v_worker,now(),true,v_worker,now()
  ) ON CONFLICT(turno_sesion_id) DO UPDATE SET
    gastos_completado=true,gastos_completado_por=v_worker,gastos_completado_at=now(),
    reinversiones_completado=true,reinversiones_completado_por=v_worker,reinversiones_completado_at=now(),
    bajas_completado=true,bajas_completado_por=v_worker,bajas_completado_at=now();

  PERFORM set_config('request.jwt.claim.sub',v_worker::text,false);
  PERFORM set_config('test.bc_admin','false',false);
  PERFORM set_config('test.perms','turnos:ver',false);

  IF NOT EXISTS (
    SELECT 1 FROM public.bc7_jornada_productos_corte(v_session,'FINAL') expected
    WHERE expected.producto_id=v_period_purchase
  ) THEN
    RAISE EXCEPTION 'FAIL: canonical product set omitted in-period purchase; origin %, purchase time %, period start %, cutoff %',
      (SELECT origen FROM public.lotes_compra WHERE producto_id=v_period_purchase AND almacen_id=v_warehouse LIMIT 1),
      (SELECT fecha_compra FROM public.lotes_compra WHERE producto_id=v_period_purchase AND almacen_id=v_warehouse LIMIT 1),
      v_start,v_cutoff;
  END IF;

  v_detail:=public.bc7_obtener_inventario_jornada(v_session);
  SELECT count(*) INTO v_line_count
  FROM jsonb_array_elements(v_detail->'productos') p;

  IF v_line_count<>8 THEN
    RAISE EXCEPTION 'FAIL: inventory UI must show exactly eight families (5 non-zero opening products + 1 reinvestment + 1 in-period purchase + 1 in-period transfer); got % products: %',
      v_line_count,v_detail->'productos';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM unnest(ARRAY[v_pan,v_juice,v_pastel,v_period_cream,v_period_malta,v_period_parranda,v_period_purchase,v_period_transfer_product]) expected(id)
    WHERE NOT EXISTS(
      SELECT 1 FROM jsonb_array_elements(v_detail->'productos') p
      WHERE (p->>'producto_id')::uuid=expected.id
    )
  ) THEN
    RAISE EXCEPTION 'FAIL: UI product projection omitted an opening, reinvestment or in-period purchase family';
  END IF;
  IF EXISTS(
    SELECT 1 FROM jsonb_array_elements(v_detail->'productos') p
    WHERE (p->>'producto_id')::uuid IN (v_foreign_product,v_purchase_outside_period,v_purchase_other_warehouse)
  ) THEN
    RAISE EXCEPTION 'FAIL: UI leaked a transfer attributed elsewhere or a purchase outside this period/warehouse';
  END IF;

  SELECT count(*) INTO v_line_count
  FROM public.bc7_jornada_productos_corte(v_session,'FINAL');
  IF v_line_count<>8 THEN
    RAISE EXCEPTION 'FAIL: canonical final product helper should return eight period/opening/evidence-backed products; got %',v_line_count;
  END IF;

  -- The close prerequisites above let the assigned worker exercise the normal save path.
  -- A stale/partial client list must be rejected by a clear count error, not
  -- disguised as a schedule error.
  BEGIN
    PERFORM public.bc7_guardar_inventario_jornada(
      v_session,'FINAL',
      jsonb_build_array(
        jsonb_build_object('producto_id',v_pan,'cantidad',8),
        jsonb_build_object('producto_id',v_juice,'cantidad',4),
          jsonb_build_object('producto_id',v_pastel,'cantidad',23)
      ),
      'Intentionally incomplete regression payload'
    );
  EXCEPTION WHEN SQLSTATE '22023' THEN
    v_error:=true;
  END;
  IF NOT v_error THEN
    RAISE EXCEPTION 'FAIL: server accepted an incomplete inventory final payload';
  END IF;

  v_result:=public.bc7_guardar_inventario_jornada(
    v_session,'FINAL',
    jsonb_build_array(
      jsonb_build_object('producto_id',v_pan,'cantidad',8),
      jsonb_build_object('producto_id',v_juice,'cantidad',4),
      jsonb_build_object('producto_id',v_pastel,'cantidad',23),
      jsonb_build_object('producto_id',v_period_cream,'cantidad',8),
      jsonb_build_object('producto_id',v_period_malta,'cantidad',20),
      jsonb_build_object('producto_id',v_period_parranda,'cantidad',22),
      jsonb_build_object('producto_id',v_period_purchase,'cantidad',20),
      jsonb_build_object('producto_id',v_period_transfer_product,'cantidad',20)
    ),
    'Final physical inventory fixture with a product evidenced by an in-period purchase'
  );
  IF v_result->>'estado'<>'CONFIRMADO'
     OR (v_result->>'cantidad_lineas')::integer<>8 THEN
    RAISE EXCEPTION 'FAIL: server did not confirm the exact eight-line physical inventory snapshot: %',v_result;
  END IF;

  SELECT count(*) INTO v_line_count
  FROM public.turno_jornada_inventario_lineas l
  JOIN public.turno_jornada_inventario_cortes c ON c.id=l.corte_id
  WHERE c.turno_sesion_id=v_session AND c.tipo='FINAL';
  IF v_line_count<>8 THEN
    RAISE EXCEPTION 'FAIL: persisted final snapshot line count differs from the submitted physical count';
  END IF;

  IF (SELECT cantidad_contada FROM public.turno_jornada_inventario_lineas l
      JOIN public.turno_jornada_inventario_cortes c ON c.id=l.corte_id
      WHERE c.turno_sesion_id=v_session AND c.tipo='FINAL' AND l.producto_id=v_pastel)<>23
     OR (SELECT cantidad_contada FROM public.turno_jornada_inventario_lineas l
      JOIN public.turno_jornada_inventario_cortes c ON c.id=l.corte_id
      WHERE c.turno_sesion_id=v_session AND c.tipo='FINAL' AND l.producto_id=v_period_cream)<>8
     OR (SELECT cantidad_contada FROM public.turno_jornada_inventario_lineas l
      JOIN public.turno_jornada_inventario_cortes c ON c.id=l.corte_id
      WHERE c.turno_sesion_id=v_session AND c.tipo='FINAL' AND l.producto_id=v_period_malta)<>20
     OR (SELECT cantidad_contada FROM public.turno_jornada_inventario_lineas l
      JOIN public.turno_jornada_inventario_cortes c ON c.id=l.corte_id
      WHERE c.turno_sesion_id=v_session AND c.tipo='FINAL' AND l.producto_id=v_period_parranda)<>22
     OR (SELECT cantidad_contada FROM public.turno_jornada_inventario_lineas l
      JOIN public.turno_jornada_inventario_cortes c ON c.id=l.corte_id
      WHERE c.turno_sesion_id=v_session AND c.tipo='FINAL' AND l.producto_id=v_period_purchase)<>20
     OR (SELECT cantidad_contada FROM public.turno_jornada_inventario_lineas l
      JOIN public.turno_jornada_inventario_cortes c ON c.id=l.corte_id
      WHERE c.turno_sesion_id=v_session AND c.tipo='FINAL' AND l.producto_id=v_period_transfer_product)<>20 THEN
    RAISE EXCEPTION 'FAIL: saved physical quantities were not preserved for period and late evidence products';
  END IF;

  RAISE NOTICE 'PASS Jornada final inventory: in-period purchase and transfer inclusion without an opening line, out-of-period and other-warehouse isolation, reinvestment inclusion, incomplete count rejection and persisted physical quantities';
END
$test$;

ROLLBACK;
