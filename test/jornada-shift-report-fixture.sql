-- Synthetic schema for this read-only RPC; no production rows or credentials.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
GRANT USAGE ON SCHEMA auth TO authenticated,anon;
CREATE FUNCTION public.bc_actor_is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT auth.uid()='00000000-0000-0000-0000-000000000099'::uuid $$;
CREATE FUNCTION public.tiene_permiso(text,text) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT true $$;
CREATE TABLE usuarios(id uuid PRIMARY KEY,nombre text);
CREATE TABLE almacenes(id uuid PRIMARY KEY,nombre text,tipo text);
CREATE TABLE turnos(id uuid PRIMARY KEY,apertura_real timestamptz);
CREATE TABLE turno_jornada_programacion(id uuid PRIMARY KEY,fecha date,fecha_fin date,zona_horaria text,responsable_id uuid);
CREATE TABLE turno_sesiones(id uuid PRIMARY KEY,bloque text,jornada_programacion_id uuid,turno_id uuid,almacen_id uuid,estado text,apertura_retroactiva boolean,corte_operativo_at timestamptz);
CREATE TABLE turno_asignaciones(turno_sesion_id uuid,usuario_id uuid,retirado_at timestamptz);
CREATE TABLE turno_jornada_inventario_cortes(id uuid PRIMARY KEY,turno_sesion_id uuid,tipo text,estado text,confirmado_en timestamptz,creado_en timestamptz,origen_corte_id uuid,corte_sucesora_origen_id uuid);
CREATE TABLE turno_tramos(turno_sesion_id uuid,fin_at timestamptz);
CREATE TABLE productos(id uuid PRIMARY KEY,nombre text);
CREATE TABLE transferencias(id uuid PRIMARY KEY,fecha timestamptz,almacen_origen_id uuid,almacen_destino_id uuid,estado text,creado_por uuid);
CREATE TABLE transferencias_lineas(id uuid PRIMARY KEY,transferencia_id uuid,producto_id uuid,cantidad numeric);
CREATE TABLE turno_jornada_entradas_vinculadas(id uuid PRIMARY KEY,turno_sesion_id uuid,transferencia_id uuid);
CREATE TABLE turno_jornada_entradas_lineas_vinculadas(entrada_vinculada_id uuid,transferencia_linea_id uuid);
CREATE TABLE turno_jornada_inventario_lineas(corte_id uuid,producto_id uuid,cantidad_contada numeric);
CREATE TABLE turno_jornada_inventario_correcciones(turno_sesion_id uuid,tipo text,producto_id uuid,vigente boolean,cantidad_corregida numeric);
CREATE FUNCTION public.bc7_estado_confirmaciones_jornada(uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT jsonb_build_object('declaracion_dinero',jsonb_build_object('completado',true,'entregas_diarias_esperadas',3),
 'gastos',jsonb_build_object('completado',true),'reinversiones',jsonb_build_object('completado',true),
 'bajas',jsonb_build_object('completado',coalesce(current_setting('test.incomplete',true),'')<>'yes'),
 'inventario_final',jsonb_build_object('completado',true))
$$;
CREATE FUNCTION public.bc7_entregas_diarias_jornada(uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT '{"entregas":[{"fecha":"2026-12-01","monto_declarado":30,"estado":"APROBADA"},{"fecha":"2026-12-02","monto_declarado":0,"estado":"PENDIENTE"},{"fecha":"2026-12-03","monto_declarado":7,"estado":"PENDIENTE"},{"fecha":"2026-12-04","monto_declarado":999,"estado":"PENDIENTE"}]}'::jsonb
$$;
CREATE FUNCTION public.bc7_finanzas_jornada(uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
 SELECT '{"gastos":[{"concepto":"Transporte","monto":8,"estado":"PENDIENTE"}],"reinversiones":[{"total":25,"estado":"APROBADA","lineas":[{"producto":"Aceite","cantidad_base":5,"costo_unitario":5,"costo_total":25}]}],"bajas":[{"producto":"Pan","cantidad":2,"motivo":"Vencido"}],"mermas":[{"producto":"Aceite","cantidad":1,"motivo":"Derrame"}]}'::jsonb
$$;
-- Compact synthetic UUID helper; only test data uses it.
CREATE FUNCTION fixture_id(n integer) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT ('00000000-0000-0000-0000-'||lpad(n::text,12,'0'))::uuid $$;
INSERT INTO usuarios VALUES (fixture_id(1),'Ana'),(fixture_id(99),'Dueño');
INSERT INTO almacenes VALUES (fixture_id(10),'Tienda','minorista'),(fixture_id(11),'Central','mayorista'),(fixture_id(12),'Otra','minorista');
INSERT INTO turnos VALUES (fixture_id(20),'2026-12-01T12:00:00Z');
INSERT INTO turno_jornada_programacion VALUES (fixture_id(30),'2026-12-01','2026-12-03','America/Havana',fixture_id(1));
INSERT INTO turno_sesiones VALUES (fixture_id(40),'JORNADA',fixture_id(30),fixture_id(20),fixture_id(10),'EN_CURSO',false,NULL);
INSERT INTO turno_asignaciones VALUES (fixture_id(40),fixture_id(1),NULL);
INSERT INTO turno_jornada_inventario_cortes VALUES
 (fixture_id(50),fixture_id(40),'INICIAL','CONFIRMADO','2026-12-01T12:00:00Z','2026-12-01T12:00:00Z',NULL,NULL),
 (fixture_id(51),fixture_id(40),'FINAL','CONFIRMADO','2026-12-04T04:00:00Z','2026-12-04T04:00:00Z',NULL,NULL);
INSERT INTO productos VALUES (fixture_id(60),'Pan'),(fixture_id(61),'Arroz');
INSERT INTO turno_jornada_inventario_lineas VALUES (fixture_id(51),fixture_id(60),0),(fixture_id(51),fixture_id(61),9);
INSERT INTO transferencias VALUES
 (fixture_id(70),'2026-12-02T13:00:00Z',fixture_id(11),fixture_id(10),'completada',fixture_id(99)),
 (fixture_id(71),'2026-12-05T13:00:00Z',fixture_id(11),fixture_id(10),'completada',fixture_id(99)),
 (fixture_id(72),'2026-12-03T13:00:00Z',fixture_id(11),fixture_id(10),'pendiente',fixture_id(99)),
 (fixture_id(73),'2026-12-03T13:00:00Z',fixture_id(11),fixture_id(12),'completada',fixture_id(99)),
 (fixture_id(74),'2026-12-01T10:00:00Z',fixture_id(11),fixture_id(10),'completada',fixture_id(99));
INSERT INTO transferencias_lineas VALUES
 (fixture_id(80),fixture_id(70),fixture_id(61),12),
 (fixture_id(81),fixture_id(70),fixture_id(60),100),
 (fixture_id(82),fixture_id(71),fixture_id(61),3),
 (fixture_id(83),fixture_id(71),fixture_id(60),200),
 (fixture_id(84),fixture_id(72),fixture_id(60),300),
 (fixture_id(85),fixture_id(73),fixture_id(60),400),
 (fixture_id(86),fixture_id(74),fixture_id(60),500),
 (fixture_id(87),fixture_id(74),fixture_id(61),2);
INSERT INTO turno_jornada_entradas_vinculadas VALUES
 (fixture_id(90),fixture_id(40),fixture_id(71)),
 (fixture_id(91),fixture_id(41),fixture_id(70)),
 (fixture_id(92),fixture_id(40),fixture_id(74));
INSERT INTO turno_jornada_entradas_lineas_vinculadas VALUES
 (fixture_id(90),fixture_id(82)),(fixture_id(91),fixture_id(81)),(fixture_id(92),fixture_id(87));
