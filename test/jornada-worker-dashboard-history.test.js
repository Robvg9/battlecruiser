"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const UI = read("public/js/bc7-jornada-ui.js");
const MIGRATION_DIR = path.join(__dirname, "..", "supabase", "migrations");
const migrationName = fs.readdirSync(MIGRATION_DIR).find((name) =>
  /^\d+_jornada_personal_dashboard_history\.sql$/.test(name)
);
const MIG = migrationName ? fs.readFileSync(path.join(MIGRATION_DIR, migrationName), "utf8") : "";

function addDays(date, days) {
  const value = new Date(String(date).slice(0, 10) + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function makeRow({
  id,
  turnoId,
  date,
  day,
  days = 1,
  sessionState = "PROGRAMADA",
  masterState = "PROGRAMADO",
  sessionId = "session-" + id,
  paymentState = null
}) {
  return {
    id,
    turno_id: turnoId,
    fecha: date,
    fecha_fin: null,
    numero_dia: day,
    dias_turno: days,
    responsable_id: "adriana-fixture-user",
    almacen_id: "cafeteria-la-cueva",
    trabaja: true,
    estado: "PROGRAMADA",
    sesion_estado: sessionState,
    turno_estado: masterState,
    turno_estado_maestro: masterState,
    sesion_id: sessionId,
    pago_estado: paymentState
  };
}

function loadGroupingHelper() {
  const start = UI.indexOf("function groupJornadaPeriods(rows){");
  const end = UI.indexOf("function renderVisualWarehouseSelector(){", start);
  assert.ok(start >= 0 && end > start, "production groupJornadaPeriods helper must exist");
  return new Function(
    "arr", "addDays", "periodStartForRow", "jornadaRangeStart", "userName",
    UI.slice(start, end) + "\nreturn groupJornadaPeriods;"
  )(
    value => Array.isArray(value) ? value : [],
    addDays,
    row => row.turno_fecha_inicio || addDays(row.fecha, 1 - Number(row.numero_dia || 1)),
    row => String(row && row.fecha || "").slice(0, 10),
    id => id === "adriana-fixture-user" ? "Adriana" : "Asignada"
  );
}

function loadArchiveHelper() {
  const start = UI.indexOf("function workerPeriodIsArchived(period){");
  const end = UI.indexOf("function workerPeriodIsOperational(", start);
  assert.ok(start >= 0 && end > start, "worker archive classifier must exist");
  return new Function("arr", UI.slice(start, end) + "\nreturn workerPeriodIsArchived;")(
    value => Array.isArray(value) ? value : []
  );
}

test("personal dashboard reads its own full history separately from the calendar month", () => {
  const start = UI.indexOf("function renderWorkerDashboard(){");
  const end = UI.indexOf("function renderWorkerDashboardState(", start);
  assert.ok(start >= 0 && end > start);
  const render = UI.slice(start, end);

  assert.match(UI, /rpc\('bc7_mis_jornadas_personal',\{\}\)/);
  assert.match(UI, /'bc7_mis_jornadas_personal'/);
  assert.match(render, /state\.personalRows/);
  assert.doesNotMatch(render, /state\.rows\s*\|\|/);
  assert.doesNotMatch(render, /state\.calendarLoading/);
  assert.match(UI.slice(UI.indexOf("async function boot(){"), UI.indexOf("document.addEventListener('click',async function(e)", UI.indexOf("async function boot(){"))), /loadWorkerPersonalJornadas\(\)/);
  assert.match(render, /bc-worker-jornada-archive/);
  assert.doesNotMatch(render, /Jornadas activas y pendientes/);
  assert.doesNotMatch(render, /pending\.map\(workerJornadaCardHtml\)/);
  assert.match(render, /workerCompactPeriodDateHtml\(headerPeriod\)/);
  assert.match(render, /Detalles del turno/);
  assert.match(render, /data-bc7-open=/);
  assert.match(render, /Jornadas anteriores/);
});

test("Adriana's November 28–29 sessions render as one parent period with two daily actions", () => {
  const group = loadGroupingHelper();
  const actionStart = UI.indexOf("function workerJornadaSessionActionsHtml(item){");
  const actionEnd = UI.indexOf("function workerPeriodIsArchived(", actionStart);
  assert.ok(actionStart >= 0 && actionEnd > actionStart);
  const renderActions = new Function(
    "arr", "esc", "fmtDateHuman",
    UI.slice(actionStart, actionEnd) + "\nreturn workerJornadaSessionActionsHtml;"
  )(
    value => Array.isArray(value) ? value : [],
    value => String(value == null ? "" : value).replace(/[&<>"']/g, ""),
    value => String(value)
  );

  const periods = group([
    makeRow({ id: "day-2", turnoId: "adriana-turno-28-29", date: "2026-11-29", day: 2, days: 2, sessionId: "adriana-session-29" }),
    makeRow({ id: "day-1", turnoId: "adriana-turno-28-29", date: "2026-11-28", day: 1, days: 2, sessionId: "adriana-session-28" })
  ]);

  assert.equal(periods.length, 1);
  assert.equal(periods[0].turno_id, "adriana-turno-28-29");
  assert.equal(periods[0].fecha, "2026-11-28");
  assert.equal(periods[0].fecha_fin, "2026-11-29");
  assert.equal(periods[0]._periodRows.length, 2);
  const actions = renderActions(periods[0]);
  assert.equal((actions.match(/data-bc7-open=/g) || []).length, 2);
  assert.match(actions, /Día 1/);
  assert.match(actions, /Día 2/);
  assert.match(actions, /adriana-session-28/);
  assert.match(actions, /adriana-session-29/);
});

test("closed November 14–15 and 21–22 periods are archived; the assigned November 28–29 period stays pending", () => {
  const group = loadGroupingHelper();
  const isArchived = loadArchiveHelper();
  const periods = group([
    makeRow({ id: "nov14", turnoId: "closed-14-15", date: "2026-11-14", day: 1, days: 2, sessionState: "COMPLETADA", masterState: "CERRADO" }),
    makeRow({ id: "nov15", turnoId: "closed-14-15", date: "2026-11-15", day: 2, days: 2, sessionState: "COMPLETADA", masterState: "CERRADO" }),
    makeRow({ id: "nov21", turnoId: "closed-21-22", date: "2026-11-21", day: 1, days: 2, sessionState: "COMPLETADA", masterState: "CERRADO" }),
    makeRow({ id: "nov22", turnoId: "closed-21-22", date: "2026-11-22", day: 2, days: 2, sessionState: "COMPLETADA", masterState: "CERRADO" }),
    makeRow({ id: "nov28", turnoId: "assigned-28-29", date: "2026-11-28", day: 1, days: 2 }),
    makeRow({ id: "nov29", turnoId: "assigned-28-29", date: "2026-11-29", day: 2, days: 2 })
  ]);

  assert.equal(periods.length, 3);
  const archived = periods.filter(isArchived);
  const pending = periods.filter(period => !isArchived(period));
  assert.equal(archived.length, 2);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].turno_id, "assigned-28-29");
  assert.equal(pending[0]._periodRows.length, 2);
});

test("operationally closed sessions remain pending until the master Turno is closed", () => {
  const isArchived = loadArchiveHelper();
  assert.equal(isArchived({
    _periodRows: [makeRow({
      id: "pending-review",
      turnoId: "still-open-master",
      date: "2026-11-24",
      day: 1,
      sessionState: "CERRADA_OPERATIVAMENTE",
      masterState: "EN_CURSO"
    })]
  }), false);
});

test("personal-history RPC is self-scoped, read-only, permission-gated and not callable by anon", () => {
  assert.ok(migrationName, "the generated personal-history migration must exist");
  assert.match(MIG, /CREATE OR REPLACE FUNCTION public\.bc7_mis_jornadas_personal\(\)/i);
  assert.match(MIG, /SECURITY DEFINER/i);
  assert.match(MIG, /SET search_path TO 'public',\s*'pg_temp'/i);
  assert.match(MIG, /auth\.uid\(\)/i);
  assert.match(MIG, /tiene_permiso\('turnos',\s*'ver'\)/i);
  assert.match(MIG, /p\.responsable_id\s*=\s*v_uid/i);
  assert.match(MIG, /turno_asignaciones/i);
  assert.match(MIG, /turno_jornada_patron_dias/i);
  assert.match(MIG, /REVOKE ALL ON FUNCTION public\.bc7_mis_jornadas_personal\(\) FROM PUBLIC,\s*anon/i);
  assert.match(MIG, /GRANT EXECUTE ON FUNCTION public\.bc7_mis_jornadas_personal\(\) TO authenticated/i);
  assert.doesNotMatch(MIG, /\b(?:INSERT\s+INTO|UPDATE\s+public\.|DELETE\s+FROM)\b/i,
    "the history endpoint must not mutate jornada, inventory, cash or settlement records");
});

const LATE_START_MIGRATION_NAME = fs.readdirSync(MIGRATION_DIR).find((name) =>
  /^\d+_jornada_allow_audited_late_start\.sql$/.test(name)
);
const LATE_START_MIGRATION = LATE_START_MIGRATION_NAME
  ? fs.readFileSync(path.join(MIGRATION_DIR, LATE_START_MIGRATION_NAME), "utf8")
  : "";

test("late start remains date-preserving, reason-gated, sequential and requires a confirmed retail opening cut", () => {
  assert.ok(LATE_START_MIGRATION_NAME, "the late-start migration must exist");
  assert.match(LATE_START_MIGRATION, /v_programacion\.fecha > v_local::date/);
  assert.match(LATE_START_MIGRATION, /v_local::date <> v_programacion\.fecha OR v_ahora_minuto/);
  assert.match(LATE_START_MIGRATION, /trim\(coalesce\(p_motivo_excepcion/);
  assert.match(LATE_START_MIGRATION, /apertura_retroactiva/);
  assert.match(LATE_START_MIGRATION, /tipo='INICIAL'/);
  assert.match(LATE_START_MIGRATION, /estado='CONFIRMADO'/);
  assert.match(LATE_START_MIGRATION, /bc5_iniciar_jornada\(uuid,text\)/);
});

test("scheduled minorista workspace defers operation access checks until the Operation tab is selected", () => {
  const renderStart = UI.indexOf("function renderWorkspace(detail){");
  const renderEnd = UI.indexOf("\n  async function openWorkspace(sessionId){", renderStart);
  assert.ok(renderStart >= 0 && renderEnd > renderStart);
  const render = UI.slice(renderStart, renderEnd);
  assert.doesNotMatch(render, /ensureWorkspaceOperationData\(detail\)/);

  const activateStart = UI.indexOf("function activateWorkspaceTab(name){");
  const activateEnd = UI.indexOf("\n  async function openCurrentSession", activateStart);
  assert.ok(activateStart >= 0 && activateEnd > activateStart);
  const activate = UI.slice(activateStart, activateEnd);
  assert.match(activate, /if\(tab==='operacion'&&state\.detail\)/);
  assert.match(activate, /ensureWorkspaceOperationData\(state\.detail\);/);
  assert.match(UI, /bc7_entregas_diarias_jornada/);
  assert.match(UI, /Inventario inicial pendiente/);
  assert.match(UI, /fecha programada ya pasó o el inicio es fuera de hora/);
  assert.match(UI, /Esta jornada tiene fecha vencida/);
});
