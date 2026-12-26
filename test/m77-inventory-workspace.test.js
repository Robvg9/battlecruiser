"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
function read(file) { return fs.readFileSync(path.join(root, file), "utf8"); }
const workspace = read("public/js/m77-inventory-workspace.js");
const m53 = read("public/js/m53-inventario-centro.js");
const m44 = read("public/js/m44-productos-vistas.js");
const m47 = read("public/js/m47-productos-vista-final.js");
const m51 = read("public/js/m51-movimientos-centro.js");
const m75 = read("public/js/m75-productos-ui-compacto.js");
const m76 = read("public/js/m76-movimientos-operaciones.js");
const navigation = read("public/js/navegacion.js");
const permissions = read("public/js/permisos-navegacion.js");
const app = read("public/app.js");
const serviceWorker = read("public/service-worker.js");
const index = read("public/index.html");

test("M77 defines the three-pane workspace in the requested order", () => {
  assert.match(workspace, /var ORDER = \['productos', 'inventario', 'movimientos'\]/);
  assert.match(workspace, /Productos/);
  assert.match(workspace, /Inventario/);
  assert.match(workspace, /Movimientos/);
  assert.match(workspace, /role', 'tablist'/);
});

test("M77 moves the original panels instead of cloning forms or history", () => {
  assert.match(workspace, /byId\('tab-productos'\)/);
  assert.match(workspace, /byId\('tab-movimientos'\)/);
  assert.match(workspace, /rememberLocation\(products\)/);
  assert.match(workspace, /rememberLocation\(movements\)/);
  assert.match(workspace, /movePanel\(products, host\)/);
  assert.match(workspace, /movePanel\(movements, host\)/);
  assert.match(workspace, /restoreLocation\(state\.productPanel\)/);
  assert.match(workspace, /restoreLocation\(state\.movementPanel\)/);
  assert.doesNotMatch(workspace, /cloneNode\(/);
});

test("M77 maps horizontal gestures right to Products and left to Movements", () => {
  assert.match(workspace, /Math\.abs\(dx\) < 64/);
  assert.match(workspace, /var next = dx > 0 \? index - 1 : index \+ 1/);
  assert.match(workspace, /setView\(ORDER\[next\], \{ history: true, refresh: true \}\)/);
  assert.match(workspace, /touchstart/);
  assert.match(workspace, /touchend/);
  assert.match(workspace, /\[role="button"\]/);
});

test("M77 does not bypass permissions and restores legacy routes when Inventory is denied", () => {
  assert.match(workspace, /data-bc-permiso/);
  assert.match(workspace, /function rootAllowed\(\)/);
  assert.match(workspace, /function subAllowed\(name\)/);
  assert.ok(workspace.includes("function rootAllowed() { return allowed(byId('tab-inventario')); }"));
  assert.match(workspace, /function updatePermissionState\(\)/);
  assert.match(workspace, /function unmount\(\)/);
  assert.match(workspace, /showLegacyRoutes\(\)/);
});

test("legacy route calls and Android history are redirected into workspace subviews", () => {
  assert.match(navigation, /window\.BCInventoryWorkspace\.openFromNavigation\(tab\)/);
  assert.match(navigation, /window\.BCInventoryWorkspace\.activateFromRoot\(\)/);
  assert.match(navigation, /bcBattleCruiserWorkspace === true/);
  assert.match(navigation, /restoreFromHistory/);
  assert.match(navigation, /delete state\.bcBattleCruiserWorkspace/);
  assert.match(permissions, /"comunicacion", "inventario", "almacenes"/);
});

test("M53 filters by category and keeps sale price when server status refreshes catalog rows", () => {
  assert.match(m53, /id = 'inv-filtro-categoria'/);
  assert.match(m53, /Todas las categorías/);
  assert.match(m53, /_category/);
  assert.match(m53, /function refreshCategoryOptions\(\)/);
  assert.match(m53, /Precio de venta no configurado/);
  assert.match(m53, /precio_normal/);
  assert.match(m53, /precio_mayorista/);
  assert.match(m53, /let rows = agruparProductos\(_allRows\)/);
  assert.match(m53, /class="bc-m53-price"/);
  assert.match(m53, /cachedById\.get\(String\(row\.id\)\)/);
  assert.match(m53, /bc-m53-category-price-layout/);
  assert.match(m53, /toolbar\.appendChild\(archiveButton\)/);
});

test("M77 fully collapses legacy menu entries and moves Inventory into the visible flow", () => {
  assert.match(workspace, /button\.style\.setProperty\('display', 'none', 'important'\)/);
  assert.match(workspace, /function moveInventoryRouteToNaturalPosition\(\)/);
  assert.match(workspace, /parent\.insertBefore\(inventory, next\)/);
  assert.match(workspace, /function ensureLegacyRouteStorage\(\)/);
  assert.match(workspace, /bc-m77-legacy-route-storage/);
  assert.match(workspace, /document\.body \|\| document\.documentElement/);
  assert.match(workspace, /attributeFilter: \['hidden', 'data-bc-permiso'\]/);
  assert.match(workspace, /function restoreLegacyRoutes\(\)/);
  assert.match(workspace, /function watchSidebarNavigation\(\)/);
  assert.match(workspace, /state\.navigationObserver\.observe\(tabs/);
  assert.match(workspace, /watchSidebarNavigation\(\)/);
  assert.match(workspace, /if \(state\.mounted\) hideLegacyRoutes\(\); else showLegacyRoutes\(\)/);
});

test("Products, Inventory and Movements use shorter labels without losing audit details", () => {
  assert.match(m75, /Buscar producto\\u2026/);
  assert.match(m53, /Stock y alertas por almac\\u00e9n/);
  assert.match(m76, /sectionTitle\.textContent = 'Movimientos'/);
  assert.match(m76, /Consulta lo que entra, sale o se traslada/);
  assert.match(m76, /label: 'Traslados'/);
  assert.match(m76, /Buscar producto, persona o referencia/);
  assert.match(m76, /toggle\.textContent = 'Filtros'/);
  assert.match(m76, /apply\.textContent = 'Aplicar'/);
  assert.match(m76, /'Historial' : 'Hoy'/);
  assert.match(m76, /Sin movimientos/);
  assert.match(m76, /No encontramos resultados con esos filtros/);
  assert.match(m76, /bc-m76-category-tabs\{display:flex!important;flex-wrap:nowrap!important/);
  assert.match(m76, /bc-m76-op-user\{display:none!important\}/);
  assert.match(m76, /field\('Responsable', op\.usuario/);
  assert.match(m76, /shortLocation\(op\.almacen/);
  assert.match(m76, /shortSummaryLabel\(state\.summaryLabel\)/);
});
test("Products opens in rows by default and still allows the user to choose cards", () => {
  assert.match(m44, /const PREF='bc_productos_vista_v2'/);
  assert.match(m44, /function getView\(\)\{return localStorage\.getItem\(PREF\)==='cards'\?'cards':'rows'\}/);
  assert.match(m47, /const PREF='bc_productos_vista_v2'/);
  assert.match(m47, /function view\(\)\{return localStorage\.getItem\(PREF\)==='cards'\?'cards':'rows'\}/);
});

test("Movement copy uses Traslados consistently instead of Movimientos internos", () => {
  assert.match(m51, /<option value="movimiento_interno">Traslados<\/option>/);
  assert.match(m51, /card\('Traslados'/);
  assert.doesNotMatch(m51, /Movimientos internos/);
});

test("app entry, precache and service worker use matching cache-busted workspace assets", () => {
  assert.match(app, /\["m44-productos-vistas\.js","44\.6"\]/);
  assert.match(app, /\["m47-productos-vista-final\.js","47\.6"\]/);
  assert.match(app, /\["m51-movimientos-centro\.js","51\.13"\]/);
  assert.match(app, /\["m76-movimientos-operaciones\.js","76\.8"\]/);
  assert.match(app, /\["m77-inventory-workspace\.js","77\.3"\]/);
  assert.match(app, /\["m53-inventario-centro\.js","53\.20"\]/);
  assert.match(serviceWorker, /m53-inventario-centro\.js\?v=53\.20/);
  assert.match(serviceWorker, /m44-productos-vistas\.js\?v=44\.6/);
  assert.match(serviceWorker, /m47-productos-vista-final\.js\?v=47\.6/);
  assert.match(serviceWorker, /m51-movimientos-centro\.js\?v=51\.13/);
  assert.match(serviceWorker, /m76-movimientos-operaciones\.js\?v=76\.8/);
  assert.match(serviceWorker, /m77-inventory-workspace\.js\?v=77\.3/);
  assert.match(serviceWorker, /app\.js\?v=9\.5\.259-ux2/);
  assert.match(index, /app\.js\?v=9\.5\.259-ux2/);
});
