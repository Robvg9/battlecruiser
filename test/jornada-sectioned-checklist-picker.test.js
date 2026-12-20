"use strict";
const { assertPwaReleaseAligned, assertModuleCacheAligned } = require("./helpers/pwa-release-contract");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

test("one persistent searchable Baja picker feeds a single editable list for one or many products", () => {
  const ui = read("public/js/bc7-jornada-ui.js");
  assert.match(ui, /bc7-adjustment-picker-row/);
  assert.match(ui, /data-bc7-ajust-product/);
  assert.match(ui, /data-bc7-ajust-qty/);
  assert.match(ui, /data-bc7-adjustment-add/);
  assert.match(ui, /data-bc7-adjustment-rows/);
  assert.match(ui, /function addAdjustmentProduct/);
  assert.match(ui, /function renderAdjustmentLines/);
  assert.match(ui, /adjustmentLinesForSubmit/);
  assert.doesNotMatch(ui, /data-bc7-adjustment-row(?:\s|=|")/);
});

test("each attendant checklist item opens its own operational section and has one explicit send action", () => {
  const ui = read("public/js/bc7-jornada-ui.js");
  for (const section of ["gastos", "reinversiones", "bajas"]) assert.ok(ui.includes("key:'"+section+"'"), "missing checklist item: " + section);
  assert.ok(ui.includes("data-bc7-checklist-open=\"'+item.key+'\">"));
  assert.match(ui,/data-bc7-checklist-open="inventario_final"/);
  assert.match(ui,/data-bc7-checklist-open="declaracion_dinero"/);
  assert.match(ui,/function openChecklistSection\(key\)/);
  assert.match(ui,/data-bc7-finance-form="gasto"/);
  assert.match(ui,/data-bc7-finance-form="reinversion"/);
  assert.match(ui,/data-bc7-adjust-form/);
  assert.match(ui,/data-bc7-checklist-toggle/);
  assert.doesNotMatch(ui,/checklistConfirmButtonHtml\(detail,'gastos',isAssigned\)/);
  assert.doesNotMatch(ui,/checklistConfirmButtonHtml\(detail,'reinversiones',isAssigned\)/);
  assert.doesNotMatch(ui,/checklistConfirmButtonHtml\(detail,'bajas',isAssigned\)/);
  const openStart=ui.indexOf("function openChecklistSection(key)");
  const openEnd=ui.indexOf("document.addEventListener('keydown'",openStart);
  const modalOpen=openStart>=0&&openEnd>openStart?ui.slice(openStart,openEnd):"";
  assert.match(modalOpen,/bc7-checklist-modal/);
  assert.match(modalOpen,/data-bc7-checklist-modal-action/);
  assert.match(modalOpen,/Cerrar paso de esta jornada/);
  assert.match(modalOpen,/Guarda o cancela el formulario abierto/);
  assert.match(modalOpen,/form\.requestSubmit\(\)/);
  assert.doesNotMatch(modalOpen,/scrollIntoView/);
  assert.match(ui,/bc7-checklist-section-source" hidden/);
  assert.match(ui,/Reabrir sección/);
});
test("worker quick actions reopen completed editable blocks and keep sealed cash/inventory read-only", () => {
  const ui = read("public/js/bc7-jornada-ui.js");
  const start = ui.indexOf("async function openWorkerShortcut(sessionId,section)");
  const end = ui.indexOf("function openChecklistSection(key)", start);
  assert.ok(start >= 0 && end > start, "worker shortcut handler is missing");
  const shortcut = ui.slice(start, end);
  for (const key of ["gastos", "reinversiones", "bajas"]) assert.ok(shortcut.includes("'" + key + "'"));
  assert.match(shortcut, /state\.detail\?\.checklist\?\.\[section\]\?\.completado===true/);
  assert.match(shortcut, /bc7_confirmar_bloque_jornada/);
  assert.match(shortcut, /p_completado:false/);
  assert.match(shortcut, /await openWorkspace\(sessionId\)/);
  assert.match(shortcut, /openChecklistSection\(section\)/);
  assert.doesNotMatch(shortcut, /p_bloque:'inventario_final'|p_bloque:'declaracion_dinero'/);
  assert.match(ui, /await openWorkerShortcut\(sessionId,section\)/);
});

test("non-retail final cash declaration and physical count remain a single Owner action", () => {
  const admin = read("public/js/aprobaciones-admin.js");
  const migration = read("supabase/migrations/20261119160000_jornada_retroactive_cut_single_cash_count.sql");
  assert.match(admin, /Confirmar conteo físico/);
  assert.match(admin, /rpc\('bc5_contar_dinero_entregado'/);
  assert.doesNotMatch(admin, /Aprobar declaración/);
  assert.match(admin, /Solicitar corrección/);
  assert.match(migration, /La declaración final debe confirmarse con el conteo físico en una sola acción/);
  const countStart = migration.indexOf("DO $patch_one_step_final_cash_count$");
  assert.ok(countStart >= 0);
});

test("PWA release versions stay aligned after the jornada UX update", () => {
  const app = read("public/app.js");
  const sw = read("public/service-worker.js");
  const html = read("public/index.html");
  assertPwaReleaseAligned(assert,{app,serviceWorker:sw,index:html});
  assert.match(app, /bc7-jornada-ui\.js","8.06"/);
  assert.match(sw, /bc7-jornada-ui\.js\?v=8.06/);
  assertModuleCacheAligned(assert,{app,serviceWorker:sw,moduleName:"aprobaciones-admin.js"});
});

test("Jornada finance editor starts closed and list refresh is automatic after save", () => {
  const ui = read("public/js/bc7-jornada-ui.js");
  const start = ui.indexOf("function prepareStepRecords(root,key,completed)");
  const end = ui.indexOf("async function keepStepAfterSave", start);
  assert.ok(start >= 0 && end > start);
  const section = ui.slice(start, end);
  assert.match(section, /composer\.hidden=true;composer\.open=false/);
  assert.doesNotMatch(section, /Actualizar lista/);
  assert.match(ui, /context\.refreshRecords\(\)/);
});

test("salary withdrawals show the CuevaCoin beneficiary instead of transaction UUIDs", () => {
  const ui = read("public/js/bc7-jornada-ui.js");
  assert.match(ui, /Débito confirmado en CuevaCoin para/);
  assert.match(ui, /g\.cuevacoin_transaccion_id&&g\.beneficiario_nombre/);
});
