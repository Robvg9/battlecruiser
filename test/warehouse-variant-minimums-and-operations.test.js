"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

const baseMigration = read("supabase/migrations/20261104183000_product_mixed_inventory_variants.sql");
const migration = read("supabase/migrations/20261107130000_mixed_variant_warehouse_stock_minimums.sql");
const conversionMigration = read("supabase/migrations/20261107211007_mixed_inventory_conversion_composite_minimum.sql");
const purchaseMinimumMigration = read("supabase/migrations/20261109180500_defer_stock_minimum_for_purchases.sql");
const detail = read("public/js/inventario-detalle.js");
const purchase = read("public/js/compra-multiple.js");
const inventory = read("public/js/m53-inventario-centro.js");
const operations = read("public/js/ui-operaciones-hub.js");
const approvals = read("public/js/aprobaciones-admin.js");
const index = read("public/index.html");
const finance = read("public/js/operaciones-financieras.js");
const vales = read("public/js/vales.js");
const app = read("public/app.js");
const serviceWorker = read("public/service-worker.js");

test("Purchases can add stock before a minimum is configured, then leave minimum setup pending", () => {
  assert.match(purchaseMinimumMigration, /app\.bc_purchase_stock_write/);
  assert.match(purchaseMinimumMigration, /private\.bc_apply_stock_purchase_increment/);
  assert.match(purchaseMinimumMigration, /CREATE OR REPLACE FUNCTION public\.registrar_compra\(/);
  assert.match(purchaseMinimumMigration, /CREATE OR REPLACE FUNCTION public\.registrar_compra_multiple\(/);
  const purchaseFunctions = purchaseMinimumMigration.slice(purchaseMinimumMigration.indexOf("CREATE OR REPLACE FUNCTION public.registrar_compra("));
  assert.doesNotMatch(purchaseFunctions, /INSERT INTO public\.stock/i);
  assert.match(purchaseFunctions, /PERFORM private\.bc_apply_stock_purchase_increment/);
  assert.match(purchase, /async function revisarMinimosPendientesCompra/);
  assert.match(purchase, /Ahora configura el stock mínimo en/);
  assert.match(purchase, /await mostrarResultadoCompraRegistrada/);
});
test("Every stock row has a non-null minimum and existing nulls are safely initialized", () => {
  assert.match(migration, /UPDATE public\.stock SET minimo=0 WHERE minimo IS NULL/);
  assert.match(migration, /ALTER TABLE public\.stock ALTER COLUMN minimo SET NOT NULL/);
  assert.match(migration, /ALTER TABLE public\.stock ALTER COLUMN minimo SET DEFAULT 0/);
  assert.match(migration, /UPDATE OF cantidad,producto_id,almacen_id,minimo ON public\.stock/);
  assert.match(migration, /NEW\.minimo IS DISTINCT FROM OLD\.minimo/);
  assert.match(migration, /NEW\.minimo::text IN \('NaN','Infinity','-Infinity'\)/);
  assert.match(migration, /p_minimo::text IN \('NaN','Infinity','-Infinity'\)/);
  assert.match(migration, /UPDATE OF cantidad,producto_id,almacen_id,minimo/);
});

test("The prerequisite mixed-inventory migration remains safe if migration history replays it after the minimum migration", () => {
  assert.match(baseMigration, /LEFT JOIN public\.productos_stock_mixto_minimos vm ON vm\.producto_id=v\.id AND vm\.almacen_id=a\.id/);
  assert.match(baseMigration, /'minimo',coalesce\(vm\.minimo,0\)/);
  assert.match(baseMigration, /'estado',CASE WHEN coalesce\(vm\.minimo,0\)<=0 THEN 'sin_minimo'/);
});

test("Each mixed-inventory flavor has an independent minimum for each warehouse", () => {
  assert.match(migration, /INSERT INTO public\.productos_stock_mixto_minimos\(producto_id,almacen_id,minimo\)/);
  assert.match(migration, /bc_seed_mixed_variant_minimum/);
  assert.match(migration, /bc_actualizar_stock_minimo_obligatorio/);
  assert.match(migration, /p_minimo<=0/);
  assert.match(migration, /bc_actualizar_stock_minimo_variante/);
  assert.match(migration, /INSERT INTO public\.stock\(producto_id,almacen_id,cantidad,minimo,updated_at\)/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.bc_seed_mixed_variant_minimum\(\) FROM PUBLIC,anon/);
  assert.match(migration, /tiene_permiso\('stock','editar'\)/);
  assert.match(migration, /NOT public\.bc_actor_is_admin\(\)/);
  assert.match(migration, /LEFT JOIN public\.productos_stock_mixto_minimos vm ON vm\.producto_id=v\.id AND vm\.almacen_id=a\.id/);
  assert.match(migration, /'minimo',coalesce\(vm\.minimo,0\)/);
  assert.match(migration, /'estado',CASE WHEN coalesce\(vm\.minimo,0\)<=0 THEN 'sin_minimo'/);
  assert.match(conversionMigration, /sum\(coalesce\(vm\.minimo,0\)\)/);
  assert.match(conversionMigration, /THEN 'bajo'/);
});

test("Inventory detail edits and saves a separate threshold for each flavor", () => {
  assert.match(detail, /data-bc-save-variant-minimum/);
  assert.match(detail, /data-bc-variant-minimum-input/);
  assert.match(detail, /bc_actualizar_stock_minimo_obligatorio/);
  assert.match(detail, /bc_actualizar_stock_minimo_variante/);
  assert.match(detail, /minimum <= 0/);
  assert.match(detail, /min="0.001"/);
  assert.match(index, /data-estado="sin_minimo"/);
  assert.match(index, /<option value="merma">Baja<\/option>/);
  assert.doesNotMatch(index, /<option value="merma">Merma<\/option>/);
  assert.match(inventory, /option value="sin_minimo">Mínimo pendiente/);
  assert.match(inventory, /unassignedProductRows/);
  assert.match(inventory, /__bc_sin_asignacion/);
  assert.match(inventory, /window\.refrescarProductos/);
  assert.match(detail, /variant\.minimo/);
  assert.match(detail, /Mínimo compuesto/);
  assert.match(detail, /data-bc-assign-warehouse/);
  assert.match(detail, /bc_actualizar_stock_minimo_obligatorio/);
  assert.match(detail, /Sin almacenes asignados/);
  assert.match(detail, /merma: 'Baja'/, 'legacy movements must display as Baja');
});

test("Inventory cards and alerts recognize a low flavor even when total product stock is sufficient", () => {
  assert.match(inventory, /variant\.minimo/);
  assert.match(inventory, /variant\.estado === 'sin_minimo'/);
  assert.match(inventory, /minimosPendientes/);
  assert.match(inventory, /minimosPendientes/);
  assert.match(inventory, /mín\. ' \+ qtyFmt\(minimum\)/);
});

test("Operations opens expense/reinvestment modals immediately and loads catalogs inside them", () => {
  assert.match(operations, /async function ensureOperationCatalogs\(required, silent\)/);
  const gasto = operations.slice(operations.indexOf("async function openGasto()"), operations.indexOf("async function openBaja()"));
  const reinversion = operations.slice(operations.indexOf("async function openReinversion()"), operations.indexOf("function openResponsabilidad()"));
  assert.ok(gasto.indexOf("openModal({") >= 0 && gasto.indexOf("openModal({") < gasto.indexOf("ensureOperationCatalogs(false)"),
    "Gasto must show its modal before refreshing its optional catalog");
  assert.ok(gasto.includes("ensureOperationCatalogs(false).then("),
    "Gasto must refresh warehouses inside the already-open modal");
  assert.ok(reinversion.indexOf("openModal({") >= 0 && reinversion.indexOf("openModal({") < reinversion.indexOf("ensureOperationCatalogs(true, true)"),
    "Reinversión must show its modal before waiting for required catalogs");
  assert.ok(reinversion.includes("ensureOperationCatalogs(true, true).then("),
    "Reinversión must load required catalogs inside the already-open modal");
  assert.match(reinversion, /submit\.disabled = true/);
  assert.match(reinversion, /submit\.disabled = !ready/);
  assert.match(operations, /window\.refrescarAlmacenes/);
  assert.match(operations, /window\.refrescarProductos/);
  assert.match(operations, /async function openBaja\(\)/);
  assert.match(operations, /window\.abrirBajasMultiple/);
  assert.match(operations, /bajaOpenPromise/);
});

test("Baja entry is one authenticated multi-product list, not a duplicate finance form", () => {
  const bajas = read("public/js/bajas-multiple.js");
  assert.match(bajas, /id="bc-bajas-multiple-form"/);
  assert.match(bajas, /id="bc-baja-add-line"/);
  assert.match(bajas, /crear_bajas_multiple/);
  assert.doesNotMatch(bajas, /hasSession/);
   assert.doesNotMatch(bajas, /auth\.getSession\(\)/);
  assert.doesNotMatch(finance, /crear_baja|form-salida-producto/);
  assert.doesNotMatch(approvals, /rpc\('crear_baja'/);
});

test("The legacy vale type keeps its stored value but is presented as Baja", () => {
  assert.match(index, /<option value="merma">Baja<\/option>/);
  assert.match(vales, /merma: "Baja"/);
  assert.doesNotMatch(vales, /merma: "Merma"/);
  assert.match(index, /js\/vales\.js\?v=20261219\.1/);
  assert.match(read("public/service-worker.js"), /\.\/js\/vales\.js\?v=20261219\.1/);
});

test("Release cache keys and Service Worker precache match the modified inventory and Operations modules", () => {
  const appVersion = app.match(/const VERSION="([^"]+)"/);
  const swVersion = serviceWorker.match(/BC_SW_VERSION = "([^"]+)"/);
  const approvalVersion = app.match(/\["aprobaciones-admin\.js","([^"]+)"\]/);
  const styleVersion = index.match(/style\.css\?v=([^"&]+)/)?.[1];
  assert.ok(appVersion, "app.js must expose its release version");
  assert.ok(swVersion, "Service Worker must expose its release version");
  assert.ok(approvalVersion, "admin approvals module must expose its cache version");
  assert.equal(swVersion[1], appVersion[1], "app and Service Worker release versions must match");
  assert.ok(app.includes('["m53-inventario-centro.js","53.21"]'));
  assert.match(app, /ui-operaciones-hub\.js","43\.6/);
  assert.ok(app.includes('["operaciones-financieras.js","20261227.1"]'));
  assert.ok(app.includes('["aprobaciones-admin.js","20261228.1"]'));
  assert.match(app, /inventario-detalle\.js","75"/);
  assert.match(app, /compra-multiple\.js","27\.21"/);
  assert.ok(app.includes('["bc7-jornada-ui.js","8.27"]'));
  assert.ok(app.includes('["movimiento-multiple.js","20261229.1"]'));
  assert.match(index, /productos\.js\?v=20261220\.1/);
  assert.ok(styleVersion, "index must expose its independent stylesheet version");
  assert.ok(index.includes("style.css?v=" + styleVersion));
  assert.ok(serviceWorker.includes("./style.css?v=" + styleVersion));
  assert.ok(index.includes('js/almacenes.js?v=20261220.3'));
  assert.ok(index.includes("app.js?v=" + appVersion[1]));
  assert.ok(index.includes("v" + appVersion[1] + " — BattleCruiser"));
  assert.ok(serviceWorker.includes('BC_SW_VERSION = "' + appVersion[1] + '"'));
  for (const asset of [
    "inventario-detalle.js?v=75",
    "operaciones-financieras.js?v=20261227.1",
    "bc7-jornada-ui.js?v=8.27",
    "ui-operaciones-hub.js?v=43.6",
    "almacenes.js?v=20261220.3",
    "m53-inventario-centro.js?v=53.21",
    "movimiento-multiple.js?v=20261229.1",
    "productos.js?v=20261220.1",
    "compra-multiple.js?v=27.21",
    "bajas-multiple.js?v=1.9"
  ]) assert.ok(serviceWorker.includes(asset), "missing SW precache asset " + asset);
  assert.ok(serviceWorker.includes("./js/aprobaciones-admin.js?v=" + approvalVersion[1]),
    "admin approvals module must be precached with its current cache version");
});

test("Baja card opens the shared batch form with predefined reasons and required Otro detail", () => {
  const bajas = read("public/js/bajas-multiple.js");
  assert.match(operations, /title: 'Agregar baja'/);
  assert.match(operations, /window\.abrirBajasMultiple/);
  assert.match(operations, /can\('bajas', 'ver'\) && can\('bajas', 'crear'\)/);
  for (const reason of ["Rotura", "Hechado a perder", "El Jefe lo cogió", "Vencimiento", "Daño o deterioro", "Pérdida", "Consumo interno", "Otro"]) {
    assert.ok(bajas.includes("'" + reason + "'"), "missing Baja reason " + reason);
  }
  assert.match(bajas, /input\.required=defaultReason\.value==='Otro'/);
  assert.match(bajas, /otherInput\.required = line\.motivo === 'Otro'/);
  assert.match(bajas, /reason === 'Otro' && !other/);
  assert.match(bajas, /api\.rpc\('crear_bajas_multiple'/);
  assert.doesNotMatch(operations, /rpc\('crear_baja'/);
  assert.doesNotMatch(approvals, /rpc\('crear_baja'/);
  assert.ok(approvals.includes("Baja pendiente"));
});
