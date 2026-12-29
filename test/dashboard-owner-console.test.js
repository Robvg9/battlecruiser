"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root=path.join(__dirname,"..");
const read=file=>fs.readFileSync(path.join(root,file),"utf8");
const index=read("public/index.html");
const css=read("public/style.css");
const app=read("public/app.js");
const sw=read("public/service-worker.js");
const quick=read("public/js/bc-owner-quick-actions.js");
const center=read("public/js/centro-control.js");
const offline=read("public/js/offline.js");
const approvals=read("public/js/aprobaciones-admin.js");
const payroll=read("public/js/payroll-economic.js");

test("owner dashboard keeps a compact header and a single monthly economics disclosure",()=>{
  assert.doesNotMatch(index,/Estado, prioridades e inventario en una sola vista/);
  assert.equal((index.match(/class="rule-orn"/g)||[]).length,1,"only the login ornament remains; the dashboard separator is removed");
  assert.match(index,/<section id="bc-economic-summary"[^>]*>/);
  assert.match(index,/<button[^>]*data-bc-econ-toggle[^>]*aria-expanded="false"/);
  assert.match(index,/id="bc-economic-summary-value"/);
  assert.match(index,/data-bcpay-open-admin data-bcpay-open-section="economy">Nómina<\/button>/);
  assert.match(index,/id="bc-economic-dashboard"[^>]*hidden/);
  assert.match(index,/id="bc-markup-dashboard"[^>]*hidden/);
  assert.match(payroll,/Faltante \$/);
  assert.match(payroll,/Sobrante \$/);
  assert.match(payroll,/syncSummaryVisibility/);
  assert.match(payroll,/data-bc-econ-toggle/);
  assert.doesNotMatch(payroll,/Ver detalle en Nómina/);
});

test("quick actions preserve order with compact desktop cards and responsive mobile layout",()=>{
  const order=[...quick.matchAll(/key: '([^']+)'/g)].map(match=>match[1]);
  assert.deepEqual(order,["purchase","transfer","price-changes","low-stock","jornada","pending"]);
  assert.match(quick,/grid-template-columns:repeat\(6,minmax\(82px,1fr\)\)/);
  assert.match(quick,/max-width:720px/);
  assert.doesNotMatch(quick,/aspect-ratio:1\/1/);
  assert.match(quick,/@media\(max-width:760px\)[\s\S]*repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(quick,/min-height:74px/);
  assert.match(quick,/flex-direction:column/);
  assert.match(quick,/align-items:center/);
});
  assert.match(quick,/flex-direction:column/);
  assert.match(quick,/align-items:center/);
});

test("summary KPIs omit Bajo mínimo while the dedicated stock alert remains",()=>{
  const start=center.indexOf("function renderResumen()");
  const end=center.indexOf("const alertasEl",start);
  assert.ok(start>=0&&end>start);
  const kpis=center.slice(start,end);
  assert.doesNotMatch(kpis,/class="etiqueta">Bajo mínimo/);
  assert.match(center,/producto[(]s[)] bajo mínimo/);
  assert.match(center,/data-ir-tab="inventario"/);
});

test("attention details open the real Pending tab before rendering the existing detail view",()=>{
  assert.match(center,/async function abrirDetalleAtencion\(id\)/);
  assert.match(center,/window\.irATab\("pendientes"\)/);
  assert.match(center,/mostrarDetalleOperacion\(op\)/);
  assert.match(center,/cc-atencion-status/);
  assert.match(center,/bcPendingErrorText\(op\)/);
  assert.match(index,/id="cc-atencion-status"/);
});

test("retry reports the server-confirmed final state and preserves queue identity/idempotency",()=>{
  assert.match(offline,/await bcConsultarEstadoOperacionPendiente\(id\)/);
  assert.match(offline,/estado==="REQUIERE_ATENCION"/);
  assert.match(offline,/estado==="SINCRONIZADA"/);
  assert.match(offline,/La operación sigue pendiente de sincronización/);
  assert.match(offline,/Stock insuficiente en el almacén de origen/);
  assert.match(offline,/const actualizada = await actualizarOperacionPendiente\(id, \{ estado: "PENDIENTE" \}\)/);
  assert.match(offline,/idempotency_key: existente\.idempotency_key/);
});

test("administrative full Jornada reviews are displayed first and have a separate colour",()=>{
  assert.match(approvals,/rank:x\.tipo==='jornada_revision'\?-1:3/);
  assert.match(approvals,/bc-admin-approval-card-jornada/);
  assert.match(css,/\.bc-admin-approval-card-jornada/);
});

test("mobile content scrolls independently while the release footer stays in the viewport",()=>{
  assert.match(css,/#app-shell\.visible > main\.main-content\s*\{[^}]*flex: 1 1 auto !important;[^}]*overflow-y: auto !important;/s);
  assert.match(css,/#app-shell\.visible > \.app-footer\s*\{[^}]*position: static !important;[^}]*flex: 0 0 auto !important;/s);
  assert.match(index,/<footer class="app-footer">/);
});

test("PWA shell and module cache versions are aligned with release 9.5.271",()=>{
  assert.match(app,/const VERSION="9\.5\.271"/);
  assert.match(sw,/BC_SW_VERSION = "9\.5\.271"/);
  assert.match(index,/<meta name="bc-app-version" content="9\.5\.271">/);
  assert.match(index,/<span class="app-footer-version">v9\.5\.271 — BattleCruiser<\/span>/);
  assert.match(app,/\["payroll-economic\.js","1\.7"\]/);
  assert.match(sw,/\.\/js\/payroll-economic\.js\?v=1\.7/);
  assert.match(app,/\["aprobaciones-admin\.js","20261228\.1"\]/);
  assert.match(sw,/\.\/js\/aprobaciones-admin\.js\?v=20261228\.1/);
  assert.match(app,/\["bc-owner-quick-actions\.js","1\.5"\]/);
  assert.match(sw,/\.\/js\/bc-owner-quick-actions\.js\?v=1\.5/);
});
