"use strict";
const { assertPwaReleaseAligned } = require("./helpers/pwa-release-contract");
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");

const migration=fs.readFileSync("supabase/migrations/20261119000000_jornada_persistent_price_changes.sql","utf8");
const costMigration=fs.readFileSync("supabase/migrations/20261119193000_jornada_price_change_optional_cost.sql","utf8");
const ui=fs.readFileSync("public/js/jornada-price-changes.js","utf8");
const app=fs.readFileSync("public/app.js","utf8");
const sw=fs.readFileSync("public/service-worker.js","utf8");
const ownerReview=fs.readFileSync("public/js/jornada-owner-review.js","utf8");
const index=fs.readFileSync("public/index.html","utf8");
const redirects=fs.readFileSync("public/js/whatsapp-redirections.js","utf8");

test("Jornada price changes are server-owned, audited, and wait for a physical count",()=>{
  assert.match(migration,/CREATE TABLE IF NOT EXISTS public\.turno_jornada_cambios_precio/);
  assert.match(migration,/estado='PENDIENTE_CONTEO'/);
  assert.match(migration,/CREATE OR REPLACE FUNCTION public\.bc7_solicitar_cambios_precio_jornada/);
  assert.match(migration,/CREATE OR REPLACE FUNCTION public\.bc7_confirmar_cambios_precio_conteo/);
  assert.match(migration,/precio_normal=v_change\.precio_anterior/);
  assert.match(migration,/SET precio_normal=v_change\.precio_nuevo/);
  assert.match(migration,/stock_sistema=v_expected/);
  assert.match(migration,/stock_contado=v_counted/);
  assert.match(migration,/unidades_vendidas_precio_anterior=v_sold_before/);
  assert.match(migration,/bc7_jornada_saldos_operativos\(v_s\.id\)/);
  assert.ok(migration.includes("tr.usuario_id=auth.uid()") && migration.includes("tr.estado='ACTIVO'"), "the pending price gate is scoped to the active worker");
  assert.match(migration,/estado text NOT NULL DEFAULT 'PENDIENTE_CONTEO'/);
  assert.match(migration,/bc7_jornada_precio_pendiente_close_guard/);
  assert.ok(migration.includes("REVOKE ALL ON FUNCTION public.bc7_bloquear_cierre_con_cambios_precio_pendientes() FROM PUBLIC, anon, authenticated;"), "trigger helper must not be RPC-callable");
  assert.match(migration,/REVOKE ALL ON public\.turno_jornada_cambios_precio FROM PUBLIC, anon, authenticated/);
  assert.match(migration,/GRANT EXECUTE ON FUNCTION public\.bc7_confirmar_cambios_precio_conteo\(uuid,jsonb\) TO authenticated/);
  assert.match(costMigration,/ADD COLUMN IF NOT EXISTS costo_anterior/);
  assert.match(costMigration,/ADD COLUMN IF NOT EXISTS costo_nuevo/);
  assert.match(costMigration,/v_new_cost/);
  assert.match(costMigration,/costo_unitario_referencia=coalesce\(v_change\.costo_nuevo/);
  assert.match(costMigration,/app\.bc_product_values_source/);
});

test("The price-change gate values each sale tranche once and blocks inconsistent totals",()=>{
  assert.match(migration,/sum\(c\.unidades_vendidas_precio_anterior\)/);
  assert.match(migration,/sum\(c\.unidades_vendidas_precio_anterior\*c\.precio_anterior\)/);
  assert.match(migration,/greatest\(0,\(x\.value->>'unidades_vendidas'\)::numeric-pt\.old_price_units\)\*pt\.latest_price/);
  assert.match(migration,/precio_tramos_inconsistentes/);
  assert.match(migration,/precio_cambios_aplicado/);
  assert.match(migration,/Expected liquidation insertion point not found exactly once/);
  assert.match(migration,/Expected Owner review pricing expression not found exactly once/);
});

test("Movimientos exposes bulk price changes and the assigned worker cannot dismiss the stock-count gate",()=>{
  assert.match(ui,/data-bc-jpc-owner-open/);
  assert.match(ui,/actions\.appendChild\(button\)/,"price change action joins the shared movements action bar");
  assert.match(ui,/bc165-action/,"price change button uses the same icon-button style as transfer and purchase");
  assert.match(ui,/Cambios de precio/);
  assert.match(ui,/data-bc-jpc-cost/);
  assert.match(ui,/Nuevo costo \(opcional\)/);
  assert.match(ui,/costo_nuevo:/);
  assert.doesNotMatch(ui.slice(ui.indexOf('function gateHtml'),ui.indexOf('function renderGate')),/item\.costo_nuevo/);
  assert.match(ui,/bc-jpc-dialog bc165-modal/,"price change modal reuses the shared operation modal shell");
  assert.match(ui,/bc7_cambios_precio_contexto/);
  assert.match(ui,/canOpenOwnerModal: function \(\) \{ return ownerActionAvailable; \}/);
  assert.match(ui,/bc:price-changes-availability/);
  assert.match(ui,/bc7_solicitar_cambios_precio_jornada/);
  assert.match(ui,/bc7_mis_cambios_precio_pendientes/);
  assert.match(ui,/bc7_confirmar_cambios_precio_conteo/);
  assert.match(ui,/Cambio de precio<\/h3>/);
  assert.match(ui,/Realiza el conteo y rellena el inventario de cada producto/);
  assert.match(ui,/data-bc-jpc-count/);
  const countGate=ui.slice(ui.indexOf("function gateHtml"),ui.indexOf("function renderGate"));
  assert.ok(countGate.length>0);
  assert.doesNotMatch(countGate,/data-bc-jpc-close/);
  assert.match(ui,/setInterval\(refreshPending, 20000\)/);
  assert.match(ui,/Comprueba el estado antes de reintentar/);
  const ownerRows=ui.slice(ui.indexOf("function renderOwnerProducts"),ui.indexOf("function ownerModalHtml"));
  assert.match(ownerRows,/<article class="bc-jpc-product">/);
  assert.ok(
    ownerRows.includes("const checkboxId = 'bc-jpc-select-'") &&
    ownerRows.includes('<label class="bc-jpc-select-row" for="') &&
    ownerRows.includes("esc(checkboxId)"),
    "each product checkbox is paired with its accessible label"
  );
  assert.doesNotMatch(ownerRows,/<label class="bc-jpc-product">/,
    "product rows must not nest multiple interactive inputs inside one label");
});

test("a scheduled but inactive Jornada explains the closed physical-count gate without weakening it",()=>{
  assert.match(ui,/turno anterior está CERRADO/);
  assert.match(ui,/recepción de inventario ACEPTADA/);
  assert.match(ui,/corte inicial está CONFIRMADO/);
  const start=ui.indexOf("if (!Array.isArray(contexts) || !contexts.length)");
  const end=ui.indexOf("ownerStep = 1;",start);
  assert.ok(start>=0&&end>start,"the no-active-session branch remains explicit");
  const gate=ui.slice(start,end);
  assert.match(gate,/bc5_mis_jornadas/,"the UI checks today\u2019s read-only Jornada status before explaining the block");
  assert.match(gate,/America\/Havana/,"the diagnostic uses the store\u2019s local day");
  assert.match(gate,/sesion_estado/);
  assert.match(gate,/recepci[oó]n física/);
  assert.match(gate,/inventario inicial/);
  assert.match(gate,/No se modificó ningún precio ni inventario/);
  assert.match(gate,/return;/,"no price wizard opens when no active counted session exists");
  assert.match(migration,/tr\.usuario_id=auth\.uid\(\).*tr\.estado=\x27ACTIVO\x27/s,"the backend still requires the authenticated active worker");
});

test("Price-change UI is versioned, loaded in the app and precached for PWA startup",()=>{
  assertPwaReleaseAligned(assert,{app,serviceWorker:sw,index});
  assert.match(app,/\["jornada-price-changes.js","1.0.18"\]/);
  assert.match(sw,/\.\/js\/jornada-price-changes\.js\?v=1\.0\.18/);
});

test("Cambios de precio usa dos pasos y muestra solo productos elegidos en el segundo", () => {
  const ui = fs.readFileSync(path.join(__dirname, "..", "public", "js", "jornada-price-changes.js"), "utf8");
  assert.match(ui, /PASO 1 DE 2/);
  assert.match(ui, /PASO 2 DE 2/);
  assert.match(ui, /ownerSelectedIds/);
  assert.match(ui, /bc-jpc-select-row/);
  assert.match(ui, /Nuevo precio de venta/);
  assert.match(ui, /Nuevo costo \(opcional\)/);
  assert.match(ui, /Volver a productos/);
  assert.match(ui, /humanContextLabel\(item\)/);
  assert.doesNotMatch(ui, /responsable_id\)\.slice\(0,\s*8\)/);
});

test("Price context returns the full programmed period and current cost", () => {
  const migration = fs.readFileSync("supabase/migrations/20261121031512_jornada_price_context_human_period.sql", "utf8");
  assert.match(migration, /'fecha_inicio',coalesce\(\(SELECT min\(p2\.fecha\)/);
  assert.match(migration, /'fecha_fin',coalesce\(\(SELECT max\(p2\.fecha\)/);
  assert.match(migration, /'costo_actual',coalesce\(pr\.costo_unitario_referencia,0\)/);
  assert.match(migration, /bc_actor_is_admin\(\)/);
  assert.match(migration, /SECURITY DEFINER/);
});

test("Price-change preview uses the existing read-only Jornada schedule RPC when context migration is not present", () => {
  const ui = fs.readFileSync(path.join(__dirname, "..", "public", "js", "jornada-price-changes.js"), "utf8");
  assert.match(ui, /loadHumanSchedulePeriods/);
  assert.match(ui, /rpc\('bc5_mis_jornadas'/);
  assert.match(ui, /p_fecha_inicio: shiftDate\(day, -30\)/);
  assert.match(ui, /p_fecha_fin: shiftDate\(day, 30\)/);
  assert.match(ui, /item\.estado !== 'CANCELADA'/);
});


test("Owner review accepts one real price tranche and rejects invalid quantities/prices before RPC", () => {
  const editor = ownerReview.slice(ownerReview.indexOf("function openTranchesEditor"), ownerReview.indexOf("async function saveValuesEditor"));
  assert.ok(editor.includes('placeholder="0.95 x 1400'), "the example shows a valid single-line correction");
  assert.match(editor, /tramos\.length<1/);
  assert.match(editor, /tramos\.length>30/);
  assert.match(editor, /invalidTranche/);
  assert.match(editor, /Number\.isFinite\(x\.cantidad\)/);
  assert.match(editor, /x\.cantidad<=0/);
  assert.match(editor, /Number\.isFinite\(x\.precio_unitario\)/);
  assert.match(editor, /x\.precio_unitario<0/);
  assert.match(editor, /Una línea por cada precio real/);
  assert.doesNotMatch(editor, /tramos\.length<2/);
});

test("Owner review and offline precache use the same new tranche editor cache key", () => {
  const appVersion = app.match(/\["jornada-owner-review\.js","([^"]+)"\]/)?.[1];
  const swVersion = sw.match(/\.\/js\/jornada-owner-review\.js\?v=([^"]+)/)?.[1];
  assert.equal(appVersion, "1.32");
  assert.equal(swVersion, appVersion);
});

test("Price-change search ignores Spanish diacritics and finds Maní Grande without a tilde", () => {
  const helper = ui.match(/function normalizeProductSearchText\(value\)\s*\{[\s\S]*?\n  \}/);
  assert.ok(helper, "accent-insensitive normalizer is defined");
  const normalize = vm.runInNewContext("(" + helper[0].replace(/^function normalizeProductSearchText/, "function") + ")");
  assert.equal(normalize("Maní Grande"), "mani grande");
  assert.equal(normalize("MANI GRANDE"), "mani grande");
  assert.equal(normalize("  Mañí  "), "mani");
  const ownerRows = ui.slice(ui.indexOf("function renderOwnerProducts"), ui.indexOf("function ownerModalHtml"));
  assert.match(ownerRows, /const query = normalizeProductSearchText\(filter\)/);
  assert.match(ownerRows, /normalizeProductSearchText\(item\.nombre\)\.includes\(query\)/);
});

 test("WhatsApp templates use new price and counted stock, and share only after successful RPC",()=>{
 const extract=name=>ui.match(new RegExp("function "+name+"\\([^]*?\\n  \\}"))[0];
 const ctx=vm.createContext({});
 vm.runInContext(extract("messageNumber")+"\n"+extract("priceNotice")+"\n"+extract("countNotice"),ctx);
 const products=[{producto_id:"a",nombre:"Saltitacos",precio_nuevo:400},{producto_id:"b",nombre:"Lamore",precio_nuevo:630}];
 assert.equal(ctx.priceNotice(products,[{producto_id:"a",precio_nuevo:400}]),"🍋Cambios de precio🍋\n\n- Saltitacos $400\n\nEn espera el mensaje de seguimiento de este cambio de precio");
 assert.equal(ctx.countNotice(products,[{producto_id:"a",cantidad:28},{producto_id:"b",cantidad:0}]),"🪢Seguimiento 🪢\nSaltitacos.....28 a 400$\nLamore.....0 a 630$");
  assert.match(ui,/panel\.querySelector\('\[data-share-wa\]'\)\.href = '#'/);
  assert.doesNotMatch(ui,/https:\/\/wa\.me\/\?text=/);
  assert.match(redirects,/if \(link\.hasAttribute\("data-share-wa"\)\) return "cambio_precio"/);
 assert.match(ui,/await rpc\('bc7_confirmar_cambios_precio_conteo'[\s\S]*?showShareMessage\(message\)/);
 assert.match(ui,/await rpc\('bc7_solicitar_cambios_precio_jornada'[\s\S]*?showShareMessage\(message\)/);
 });
