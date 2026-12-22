"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const migration = fs.readFileSync(
  path.join(
    __dirname,
    "..",
    "supabase",
    "migrations",
    "20261222111838_jornada_inventory_correction_refreshes_monthly_economic_balance.sql"
  ),
  "utf8"
);

const helperStart = migration.indexOf(
  "CREATE OR REPLACE FUNCTION public.bc7_payroll_sync_economic_turn_after_final_inventory_correction"
);
const triggerStart = migration.indexOf(
  "CREATE OR REPLACE FUNCTION public.bc7_payroll_refresh_after_final_inventory_correction"
);
const helper = migration.slice(helperStart, triggerStart);
const trigger = migration.slice(triggerStart);

test("FINAL inventory corrections synchronize the captured economic turn from the recalculated salary snapshot", () => {
  assert.ok(helperStart >= 0 && triggerStart > helperStart);
  assert.match(helper, /bc_payroll_economic_turn/);
  assert.match(helper, /jsonb_array_elements\(coalesce\(v_salary\.snapshot->'sesiones'/);
  assert.match(helper, /calculable/);
  assert.match(helper, /v_new_difference/);
  assert.match(helper, /SET diferencia = v_new_difference/);
  assert.match(helper, /evidencia = v_evidence/);
});

test("the successor surplus ledger is reconciled without overspending or rewriting prior allocations", () => {
  assert.match(helper, /bc_payroll_economic_surplus/);
  assert.match(helper, /bc_payroll_economic_allocation/);
  assert.match(helper, /v_target_surplus < v_allocated/);
  assert.match(helper, /Se canceló la rectificación para proteger las asignaciones existentes/);
  assert.match(helper, /ON CONFLICT \(turno_id\) DO UPDATE/);
  assert.match(helper, /DELETE FROM public\.bc_payroll_economic_surplus/);
  assert.match(helper, /compensaciones_y_asignaciones_reescritas', false/);
  assert.match(helper, /salarios_pagados_modificados', false/);
});

test("prior resolutions refresh their cached successor balance without changing compensation", () => {
  assert.match(helper, /UPDATE public\.bc_payroll_economic_resolution[\s\S]*?SET saldo_sucesor = v_new_difference/);
  assert.match(helper, /WHERE sucesor_turno_id = p_turno_id/);
  assert.match(helper, /resoluciones_sucesoras_actualizadas/);
});

test("the trigger recalculates payroll first and synchronizes the monthly economic ledger second", () => {
  assert.match(trigger, /bc7_payroll_reconcile_salary_after_final_inventory_correction\([\s\S]*?bc7_payroll_sync_economic_turn_after_final_inventory_correction\(/);
  assert.match(trigger, /BALANCE_ECONOMICO_MENSUAL_RECONCILIADO_RECTIFICACION_INVENTARIO/);
});

test("deactivating an old FINAL overlay is skipped to avoid a transient rollback before its replacement", () => {
  assert.match(trigger, /IF TG_OP = 'UPDATE'[\s\S]*?OLD\.vigente IS TRUE[\s\S]*?NEW\.vigente IS NOT TRUE THEN\s+RETURN NEW/);
});

test("the internal functions are not exposed to anon or authenticated RPC callers", () => {
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.bc7_payroll_sync_economic_turn_after_final_inventory_correction\([\s\S]*?FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.bc7_payroll_refresh_after_final_inventory_correction\(\)[\s\S]*?FROM PUBLIC, anon, authenticated/);
});
