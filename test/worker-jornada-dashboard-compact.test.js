"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "public", "js", "bc7-jornada-ui.js"), "utf8");

test("Mi jornada uses full device width and removes its outer frame", () => {
  assert.match(SOURCE, /#app-shell\.visible\{width:100%;max-width:none;margin:0\}/);
  assert.match(SOURCE, /body:has\(#tab-mi-jornada\.visible\)\{padding-left:0!important;padding-right:0!important\}/);
  assert.match(SOURCE, /#app-shell\.visible\{padding-left:0!important;padding-right:0!important\}/);
  assert.match(SOURCE, /#tab-mi-jornada\{width:100%;max-width:none;margin:0;padding:[^}]*border:0/);
  assert.match(SOURCE, /bc-worker-dashboard-head \.bc-worker-period-summary span\{font:inherit;letter-spacing:0;color:inherit\}/);
});

test("period summary marks past, current and future days using Havana local date", () => {
  const start = SOURCE.indexOf("  function workerCompactPeriodDateHtml(period){");
  const end = SOURCE.indexOf("\n  function renderWorkerDashboard(){", start);
  assert.ok(start >= 0 && end > start, "compact period formatter must exist");
  const helper = SOURCE.slice(start, end);
  const addDays = (value, delta) => {
    const date = new Date(value + "T12:00:00Z");
    date.setUTCDate(date.getUTCDate() + delta);
    return date.toISOString().slice(0, 10);
  };
  const context = {
    arr: value => Array.isArray(value) ? value : value == null ? [] : [value],
    dateHavana: () => "2026-12-29",
    addDays,
    esc: value => String(value == null ? "" : value).replace(/[&<>"']/g, c => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c])),
    fmtDateHuman: value => String(value)
  };
  vm.runInNewContext(helper + "\nglobalThis.result = workerCompactPeriodDateHtml({fecha:'2026-12-28',fecha_fin:'2026-12-30'});", context);
  const html = context.result;
  assert.match(html, /class="bc-worker-day is-past"[^>]*>28<\/span>/);
  assert.match(html, /class="bc-worker-day is-current"[^>]*>29<\/span>/);
  assert.match(html, /class="bc-worker-day is-future"[^>]*>30<\/span>/);
  assert.match(html, />Diciembre<\/span>/);
});

test("period summary remains unambiguous when a jornada crosses months", () => {
  const start = SOURCE.indexOf("  function workerCompactPeriodDateHtml(period){");
  const end = SOURCE.indexOf("\n  function renderWorkerDashboard(){", start);
  const helper = SOURCE.slice(start, end);
  const addDays = (value, delta) => {
    const date = new Date(value + "T12:00:00Z");
    date.setUTCDate(date.getUTCDate() + delta);
    return date.toISOString().slice(0, 10);
  };
  const context = {
    arr: value => Array.isArray(value) ? value : value == null ? [] : [value],
    dateHavana: () => "2027-01-01",
    addDays,
    esc: value => String(value),
    fmtDateHuman: value => String(value)
  };
  vm.runInNewContext(helper + "\nglobalThis.result = workerCompactPeriodDateHtml({fecha:'2026-12-31',fecha_fin:'2027-01-02'});", context);
  assert.match(context.result, />Diciembre<\/span>/);
  assert.match(context.result, />Enero<\/span>/);
});

test("worker home has one compact open button and no duplicate active/pending card list", () => {
  assert.match(SOURCE, /data-bc7-open="'\+esc\(sessionId\)\+'">Detalles del turno/);
  assert.doesNotMatch(SOURCE, /Jornadas activas y pendientes/);
  assert.doesNotMatch(SOURCE, /pendingHtml/);
  assert.match(SOURCE, /workerCompactPeriodDateHtml\(headerPeriod\)/);
});

test("worker shortcuts are compact 3+2 and final inventory is disabled until all first four are complete", () => {
  assert.match(SOURCE, /grid-template-columns:repeat\(6,minmax\(0,1fr\)\)/);
  assert.match(SOURCE, /bc-worker-shortcut:nth-child\(4\)\{grid-column:2 \/ span 2\}/);
  assert.match(SOURCE, /bc-worker-shortcut:nth-child\(5\)\{grid-column:4 \/ span 2\}/);
  assert.match(SOURCE, /finalLocked=item\[0\]==='inventario_final'/);
  assert.match(SOURCE, /shortcuts\.slice\(0,4\)\.every\(step=>state\.workerDashboardChecklist\[step\[4\]\]\?\.completado===true\)/);
  assert.match(SOURCE, /disabled aria-disabled="true"/);
  assert.match(SOURCE, /is-locked/);
});

test("opening final inventory checks all four confirmations again in the loaded workspace", () => {
  assert.match(SOURCE, /section==='inventario_final'&&!\['declaracion_dinero','gastos','reinversiones','bajas'\]\.every\(key=>state\.detail\?\.checklist\?\.\[key\]\?\.completado===true\)/);
});
