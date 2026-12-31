"use strict";
const { assertPwaReleaseAligned, assertModuleCacheAligned } = require("./helpers/pwa-release-contract");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const ui = read("public/js/bc7-jornada-ui.js");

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
  assert.match(ui,/data-bc7-checklist-reopen-hold/);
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
  assert.match(app, /bc7-jornada-ui\.js","8.27"/);
  assert.match(sw, /bc7-jornada-ui\.js\?v=8.27/);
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
  assert.match(ui, /function financeReviewText\(expense\)/);
  assert.match(ui, /const isSalary=category==='SALARIOS'\|\|\/retiro de salario acumulado\/i\.test\(concept\)/);
  assert.match(ui, /return 'Débito confirmado en CuevaCoin para '\+beneficiary/);
});

test("salary debit review replaces CuevaCoin transaction UUID with the beneficiary even when category metadata is absent",()=>{
  const start=ui.indexOf("function financeReviewText(expense){");
  const end=ui.indexOf("function renderFinanceList(host,rows,type){",start);
  assert.ok(start>=0&&end>start,"salary review formatter must be available");
  const formatter=new Function(ui.slice(start,end)+";return financeReviewText;")();
  const transactionId="f755e4e6-71aa-457c-92dc-2783c9135bb8";
  const result=formatter({
    concepto:"Retiro de salario acumulado",
    creado_nombre:"Sheyla",
    comentario_revision:"Débito confirmado en CuevaCoin · transacción "+transactionId
  });
  assert.equal(result,"Débito confirmado en CuevaCoin para Sheyla");
  assert.equal(result.includes(transactionId),false);
  assert.equal(formatter({
    categoria:"SALARIOS",
    concepto:"Retiro de salario acumulado",
    beneficiario_nombre:"Sheyla Leyva",
    creado_nombre:"Sheyla",
    cuevacoin_pago_estado:"APLICADO",
    cuevacoin_transaccion_id:transactionId,
    comentario_revision:"Débito confirmado en CuevaCoin · transacción "+transactionId
  }),"Débito confirmado en CuevaCoin para Sheyla Leyva");
  assert.equal(formatter({
    categoria:"SALARIOS",
    concepto:"Retiro de salario acumulado",
    beneficiario_nombre:"Sheyla Leyva",
    cuevacoin_pago_estado:"APLICADO",
    cuevacoin_transaccion_id:transactionId
  }),"Débito confirmado en CuevaCoin para Sheyla Leyva");
  assert.equal(formatter({
    categoria:"OTROS",
    concepto:"Compra de útiles",
    comentario_revision:"Revisión administrativa sin movimiento CuevaCoin"
  }),"Revisión administrativa sin movimiento CuevaCoin");
});

test("Jornada quick shortcuts prefetch their workspace and section reads together and reuse only fresh verified state",()=>{
  const prefetchStart=ui.indexOf("function beginWorkerShortcutPrefetch(sessionId,section,viewerId)");
  const shortcutStart=ui.indexOf("async function openWorkerShortcut(sessionId,section)");
  const shortcutEnd=ui.indexOf("function openChecklistSection(key)",shortcutStart);
  const readerStart=ui.indexOf("async function readWorkspacePair(sessionId)");
  const readerEnd=ui.indexOf("async function openWorkspace(sessionId)",readerStart);
  const operationStart=ui.indexOf("function ensureWorkspaceOperationData(detail)");
  const operationEnd=ui.indexOf("function activateWorkspaceTab",operationStart);
  assert.ok(prefetchStart>=0&&shortcutStart>prefetchStart&&shortcutEnd>shortcutStart);
  assert.ok(readerStart>=0&&readerEnd>readerStart);
  assert.ok(operationStart>=0&&operationEnd>operationStart);
  const prefetch=ui.slice(prefetchStart,shortcutStart);
  const shortcut=ui.slice(shortcutStart,shortcutEnd);
  const reader=ui.slice(readerStart,readerEnd);
  const operation=ui.slice(operationStart,operationEnd);
  assert.match(prefetch,/bc7_estado_confirmaciones_jornada/);
  assert.match(prefetch,/bc7_obtener_inventario_jornada/);
  assert.match(prefetch,/bc7_estado_entrega_inventario_jornada/);
  assert.match(prefetch,/section==='bajas'\|\|section==='reinversiones'/);
  assert.match(shortcut,/beginWorkerShortcutPrefetch\(sessionId,section,context\.viewer\)/);
  assert.match(shortcut,/Date\.now\(\)-state\.workspaceOperationVerifiedAt<=15000/);
  assert.match(shortcut,/if\(!cacheFresh\)/);
  assert.match(reader,/prefetch\.workspaceReads/);
  assert.match(operation,/const prefetchedReads=prefetchMatches\?pendingPrefetch\.reads:null/);
  assert.match(operation,/prefetchedReads&&prefetchedReads\[name\]/);
  assert.match(operation,/quickPortal\.section==='bajas'\?canAdjust:quickPortal\.section==='reinversiones'\?canCreateReinvestment:false/);
  assert.match(ui,/quickPortalStyleSignature/);
  assert.match(ui,/quickPortalStyleCache/);
});
