"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const CREATE_SQL = fs.readFileSync(
  path.join(ROOT, "supabase/migrations/20261023053011_step5_jornada_unica_backend.sql"),
  "utf8"
);
const RESCHEDULE_SQL = fs.readFileSync(
  path.join(ROOT, "supabase/migrations/20261122031500_jornada_period_rescheduling_atomic.sql"),
  "utf8"
);
const UI = fs.readFileSync(
  path.join(ROOT, "public/js/bc7-jornada-ui.js"),
  "utf8"
);

test("a multi-day schedule has one master turn and unique daily child rows", () => {
  assert.match(CREATE_SQL, /CONSTRAINT turno_jornada_programacion_turno_dia_key UNIQUE \(turno_id, numero_dia\)/);
  assert.match(CREATE_SQL, /CONSTRAINT turno_jornada_programacion_id_turno_key UNIQUE \(id, turno_id\)/);
  assert.match(CREATE_SQL, /CREATE UNIQUE INDEX IF NOT EXISTS turno_sesiones_unica_jornada_programada\s+ON public\.turno_sesiones \(jornada_programacion_id\)/);
  assert.match(CREATE_SQL, /FOREIGN KEY \(jornada_programacion_id, turno_id\)\s+REFERENCES public\.turno_jornada_programacion \(id, turno_id\)/);

  assert.match(CREATE_SQL, /FOR v_dia IN 1\.\.p_dias LOOP/);
  assert.match(CREATE_SQL, /INSERT INTO public\.turnos[\s\S]*?RETURNING \* INTO v_turno/);
  assert.match(CREATE_SQL, /INSERT INTO public\.turno_jornada_programacion[\s\S]*?v_turno\.id/);
  assert.match(CREATE_SQL, /INSERT INTO public\.turno_sesiones[\s\S]*?v_programacion\.id/);
  assert.match(CREATE_SQL, /Ya existe programación para el almacén en/);
});

test("whole-period rescheduling is replay-safe and updates existing rows only", () => {
  assert.match(RESCHEDULE_SQL, /PRIMARY KEY \(actor_user_id, idempotency_key\)/);
  assert.match(RESCHEDULE_SQL, /pg_advisory_xact_lock\(hashtextextended\([\s\S]*?bc5-period-reschedule:/);
  assert.match(RESCHEDULE_SQL, /WHERE actor_user_id=v_uid AND idempotency_key=p_idempotency_key\s+FOR UPDATE/);
  assert.match(RESCHEDULE_SQL, /IF v_existing_payload IS DISTINCT FROM v_payload THEN/);
  assert.match(RESCHEDULE_SQL, /RETURN v_existing_result \|\| jsonb_build_object\('idempotente',true\)/);

  assert.match(RESCHEDULE_SQL, /UPDATE public\.turno_jornada_programacion/);
  assert.match(RESCHEDULE_SQL, /UPDATE public\.turno_sesiones/);
  assert.equal(/INSERT INTO public\.turno_jornada_programacion/.test(RESCHEDULE_SQL), false);
  assert.equal(/INSERT INTO public\.turno_sesiones/.test(RESCHEDULE_SQL), false);
  assert.match(RESCHEDULE_SQL, /FOR UPDATE NOWAIT/);
  assert.match(RESCHEDULE_SQL, /INSERT INTO public\.turno_jornada_reprogramacion_idempotencia/);
});

test("calendar and personal dashboard use the same parent-period grouper", () => {
  assert.match(UI, /const periods=groupJornadaPeriods\(rows\)/);
  assert.match(UI, /const dayPeriods=groupJornadaPeriods\(rows\)/);
  assert.match(UI, /const ownRows=groupJornadaPeriods\(\(state\.personalRows\|\|\[\]\)\.filter\(row=>/);
  assert.match(UI, /if\(!draft\.idempotencyKey\)draft\.idempotencyKey=window\.crypto\.randomUUID\(\)/);
  assert.match(UI, /p_idempotency_key:draft\.idempotencyKey/);
});
