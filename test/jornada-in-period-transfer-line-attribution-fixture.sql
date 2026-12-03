-- Disposable-only fixture for the in-period, responsible-received transfer attribution contract.
-- Uses a sealed one-session multi-day Jornada and existing Step 7 schema only.

ALTER TABLE public.transferencias
  ADD COLUMN IF NOT EXISTS recibido_por uuid REFERENCES auth.users(id) ON DELETE RESTRICT;

DO $fixture$
DECLARE
  v_owner uuid := '20000000-0000-0000-0000-000000000001';
  v_worker uuid := '20000000-0000-0000-0000-000000000002';
  v_retail uuid := '10000000-0000-0000-0000-000000000009';
  v_storage uuid := '10000000-0000-0000-0000-000000000008';
  v_turno uuid := '90000000-0000-0000-0000-000000000021';
  v_programacion uuid := '92000000-0000-0000-0000-000000000021';
  v_sesion uuid := '91000000-0000-0000-0000-000000000021';
  v_product uuid := '31000000-0000-0000-0000-000000000001';
  v_linked_product uuid := '31000000-0000-0000-0000-000000000003';
  v_unlinked_product uuid := '31000000-0000-0000-0000-000000000004';
  v_previous_turn uuid := '90000000-0000-0000-0000-000000000022';
  v_previous_session uuid := '91000000-0000-0000-0000-000000000022';
  v_previous_programacion uuid := '92000000-0000-0000-0000-000000000022';
  v_previous_cut uuid := '99200000-0000-0000-0000-000000000022';
  v_initial_cut uuid := '99200000-0000-0000-0000-000000000023';
  v_date date := (now() AT TIME ZONE 'America/Havana')::date - 3;
  v_start timestamptz;
  v_end timestamptz;
BEGIN
  v_start := (v_date::timestamp + time '07:00') AT TIME ZONE 'America/Havana';
  v_end := ((v_date + 1)::timestamp + time '23:00') AT TIME ZONE 'America/Havana';

  INSERT INTO public.almacenes(id,nombre,tipo,activo) VALUES
    (v_retail,'Retail attribution fixture','minorista',true),
    (v_storage,'Storage attribution fixture','almacenamiento',true);

  INSERT INTO public.turnos(
    id,usuario_id,usuario_nombre,almacen_id,fecha,estado,creado_por,created_by,estado_maestro,dias_turno
  ) VALUES (
    v_turno,v_owner,'Owner attribution fixture',v_retail,v_date,
    'ABIERTO',v_owner,v_owner,'EN_CURSO',2
  );

  INSERT INTO public.turno_jornada_programacion(
    id,turno_id,almacen_id,numero_dia,fecha,fecha_fin,trabaja,responsable_id,
    hora_inicio_prevista,hora_fin_prevista,zona_horaria,patron_id,estado,creado_por,actualizado_por
  ) VALUES (
    v_programacion,v_turno,v_retail,1,v_date,v_date+1,true,v_owner,
    time '07:00',time '23:00','America/Havana',NULL,'PROGRAMADA',v_owner,v_owner
  );

  INSERT INTO public.turno_sesiones(
    id,turno_id,almacen_id,numero_dia,bloque,fecha,estado,jornada_programacion_id,
    cierre_operativo_at,corte_operativo_at,cierre_operativo_origen,apertura_retroactiva
  ) VALUES (
    v_sesion,v_turno,v_retail,1,'JORNADA',v_date,'CERRADA_OPERATIVAMENTE',v_programacion,
    now(),v_end,'AUTO_HORA_FIN',true
  );

  INSERT INTO public.turno_asignaciones(turno_sesion_id,turno_id,usuario_id,asignado_por)
  VALUES(v_sesion,v_turno,v_owner,v_owner);

  INSERT INTO public.stock(producto_id,almacen_id,cantidad,minimo)
  VALUES(v_product,v_retail,321,10);

  -- These two products were created after the scheduled inventory-set cutoff.
  -- They must appear only when their exact transfer line is attributed.
  INSERT INTO public.productos(id,nombre,unidad,activo,created_at) VALUES
    (v_linked_product,'Late linked transfer-only product','ud',true,now()),
    (v_unlinked_product,'Unlinked grouped transfer-only product','ud',true,now());

  -- t1 is inside the planned interval and was received by the assigned responsible.
  -- t2 is inside the interval but received by a different user.
  -- t3 predates the interval and must not be accepted as an in-period transfer.
  -- t4 is after the period and exercises the unchanged Admin late-attribution path.
  INSERT INTO public.transferencias(
    id,almacen_origen_id,almacen_destino_id,fecha,creado_por,estado,recibido_por
  ) VALUES
    ('98200000-0000-0000-0000-000000000001',v_storage,v_retail,v_start+interval '90 minutes',v_worker,'completada',v_owner),
    ('98200000-0000-0000-0000-000000000002',v_storage,v_retail,v_start+interval '120 minutes',v_worker,'completada',v_worker),
    ('98200000-0000-0000-0000-000000000003',v_storage,v_retail,v_start-interval '1 minute',v_worker,'completada',v_owner),
    ('98200000-0000-0000-0000-000000000004',v_storage,v_retail,v_end+interval '10 minutes',v_worker,'completada',v_worker);

  INSERT INTO public.transferencias_lineas(id,transferencia_id,producto_id,cantidad)
  VALUES
    ('98300000-0000-0000-0000-000000000001','98200000-0000-0000-0000-000000000001',v_product,4),
    ('98300000-0000-0000-0000-000000000002','98200000-0000-0000-0000-000000000001',v_product,7),
    ('98300000-0000-0000-0000-000000000003','98200000-0000-0000-0000-000000000002',v_unlinked_product,2),
    ('98300000-0000-0000-0000-000000000004','98200000-0000-0000-0000-000000000003',v_unlinked_product,1),
    ('98300000-0000-0000-0000-000000000005','98200000-0000-0000-0000-000000000004',v_unlinked_product,3),
    ('98300000-0000-0000-0000-000000000006','98200000-0000-0000-0000-000000000001',v_linked_product,5),
    ('98300000-0000-0000-0000-000000000007','98200000-0000-0000-0000-000000000001',v_unlinked_product,8);

  -- Deliberately preserve a one-way source-cut pointer: the predecessor does
  -- not point back to this INITIAL cut. The late initial confirmation would
  -- otherwise hide transfers already explicitly attributed inside the period.
  INSERT INTO public.turnos(
    id,usuario_id,usuario_nombre,almacen_id,fecha,estado,creado_por,created_by,estado_maestro,dias_turno
  ) VALUES (
    v_previous_turn,v_owner,'Previous owner attribution fixture',v_retail,v_date-1,
    'CERRADO',v_owner,v_owner,'CERRADO',1
  );

  INSERT INTO public.turno_jornada_programacion(
    id,turno_id,almacen_id,numero_dia,fecha,fecha_fin,trabaja,responsable_id,
    hora_inicio_prevista,hora_fin_prevista,zona_horaria,patron_id,estado,creado_por,actualizado_por
  ) VALUES (
    v_previous_programacion,v_previous_turn,v_retail,1,v_date-1,v_date-1,true,v_owner,
    time '07:00',time '23:00','America/Havana',NULL,'PROGRAMADA',v_owner,v_owner
  );

  INSERT INTO public.turno_sesiones(
    id,turno_id,almacen_id,numero_dia,bloque,fecha,estado,jornada_programacion_id,corte_operativo_at
  ) VALUES (
    v_previous_session,v_previous_turn,v_retail,1,'JORNADA',v_date-1,'COMPLETADA',v_previous_programacion,
    v_start-interval '30 minutes'
  );

  INSERT INTO public.turno_jornada_inventario_cortes(
    id,turno_sesion_id,tipo,estado,creado_por,confirmado_por,confirmado_en
  ) VALUES (
    v_previous_cut,v_previous_session,'FINAL','CONFIRMADO',v_owner,v_owner,
    v_start-interval '30 minutes'
  );

  INSERT INTO public.turno_jornada_inventario_cortes(
    id,turno_sesion_id,tipo,estado,creado_por,confirmado_por,confirmado_en,origen_corte_id
  ) VALUES (
    v_initial_cut,v_sesion,'INICIAL','CONFIRMADO',v_owner,v_owner,now(),v_previous_cut
  );

  INSERT INTO public.turno_jornada_inventario_lineas(
    corte_id,producto_id,cantidad_contada,stock_sistema
  ) VALUES(v_initial_cut,v_product,321,321);
END
$fixture$;
