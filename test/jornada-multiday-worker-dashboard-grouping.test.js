"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "..", "public/js/bc7-jornada-ui.js"), "utf8");
const helperStart = source.indexOf("function groupJornadaPeriods(rows){");
const helperEnd = source.indexOf("function renderVisualWarehouseSelector(){", helperStart);
assert.notEqual(helperStart, -1, "production grouping helper must exist");
assert.notEqual(helperEnd, -1, "production grouping helper boundary must exist");
const helperSource = source.slice(helperStart, helperEnd);

const addDays = (date, days) => {
  const value = new Date(String(date).slice(0, 10) + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const groupJornadaPeriods = new Function(
  "arr",
  "addDays",
  "periodStartForRow",
  "jornadaRangeStart",
  "userName",
  helperSource + "\nreturn groupJornadaPeriods;"
)(
  value => Array.isArray(value) ? value : [],
  addDays,
  row => row.turno_fecha_inicio || row.fecha,
  row => String(row && row.fecha || "").slice(0, 10),
  id => id === "adriana-user" ? "Adriana" : "Asignada"
);

const row = (id, turnoId, date, day, days = 2) => ({
  id,
  turno_id: turnoId,
  fecha: date,
  fecha_fin: null,
  numero_dia: day,
  dias_turno: days,
  responsable_id: "adriana-user",
  almacen_id: "cafeteria-la-cueva",
  trabaja: true,
  estado: "PROGRAMADA",
  sesion_estado: "PROGRAMADA",
  sesion_id: null
});

test("worker Mis jornadas groups day rows by turno_id into one period card", () => {
  assert.match(
    source,
    /const ownRows=groupJornadaPeriods\(\(state\.rows\|\|\[\]\)\.filter\(row=>/
  );
  assert.match(source, /const sorted=ownRows\.slice\(\)\.sort/);

  const grouped = groupJornadaPeriods([
    row("day-2", "turno-adriana-28-29", "2026-11-29", 2),
    row("day-1", "turno-adriana-28-29", "2026-11-28", 1)
  ]);

  assert.equal(grouped.length, 1);
  assert.equal(grouped[0].turno_id, "turno-adriana-28-29");
  assert.equal(grouped[0].fecha, "2026-11-28");
  assert.equal(grouped[0].fecha_fin, "2026-11-29");
  assert.equal(grouped[0].dias_turno, 2);
  assert.equal(grouped[0]._periodRows.length, 2);
  assert.equal(grouped[0]._workingDays, 2);
  assert.equal(grouped[0]._responsibleLabel, "Adriana");
});

test("single-day periods remain a single card with an unchanged date range", () => {
  const single = groupJornadaPeriods([
    row("single-day", "turno-one-day", "2026-11-28", 1, 1)
  ]);
  assert.equal(single.length, 1);
  assert.equal(single[0].turno_id, "turno-one-day");
  assert.equal(single[0].fecha, "2026-11-28");
  assert.equal(single[0].fecha_fin, "2026-11-28");
  assert.equal(single[0].dias_turno, 1);
  assert.equal(single[0]._periodRows.length, 1);
});

test("three-day periods remain one card and different turno_id values stay separate", () => {
  const threeDays = groupJornadaPeriods([
    row("d1", "turno-3-days", "2026-11-28", 1, 3),
    row("d2", "turno-3-days", "2026-11-29", 2, 3),
    row("d3", "turno-3-days", "2026-11-30", 3, 3)
  ]);
  assert.equal(threeDays.length, 1);
  assert.equal(threeDays[0].fecha, "2026-11-28");
  assert.equal(threeDays[0].fecha_fin, "2026-11-30");
  assert.equal(threeDays[0].dias_turno, 3);

  const separate = groupJornadaPeriods([
    row("a1", "turno-a", "2026-11-28", 1),
    row("b1", "turno-b", "2026-11-29", 1)
  ]);
  assert.equal(separate.length, 2);
});
