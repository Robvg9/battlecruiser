const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const app = fs.readFileSync('public/app.js', 'utf8');
const sw = fs.readFileSync('public/service-worker.js', 'utf8');
const m68 = fs.readFileSync('public/js/m68-ventas-pos-definitivo.js', 'utf8');
const almacenes = fs.readFileSync('public/js/almacenes.js', 'utf8');
const transferencias = fs.readFileSync('public/js/transferencias.js', 'utf8');
const compra = fs.readFileSync('public/js/compra-multiple.js', 'utf8');
const productos = fs.readFileSync('public/js/productos.js', 'utf8');
const m74 = fs.readFileSync('public/js/m74-pos-archive-retail.js', 'utf8');
const visibilityNormalizer = fs.readFileSync('public/js/hotfix-secciones-visibles-20260903.js', 'utf8');
const adminVisibilityNormalizer = fs.readFileSync('public/js/hotfix-17-13-configuracion-admin-visible-20260903.js', 'utf8');
const m26 = fs.readFileSync('public/js/m26-ui-integridad.js', 'utf8');
const index = fs.readFileSync('public/index.html', 'utf8');
const auth = fs.readFileSync('public/js/auth.js', 'utf8');
const e2e = fs.readFileSync('test/live-offline-e2e.js', 'utf8');
const theme = fs.readFileSync('public/js/m27-5-theme-dark-reset.js', 'utf8');

function extract(text, pattern, label) {
  const m = text.match(pattern);
  assert.ok(m, `No se encontró ${label}`);
  return m[1];
}

const releaseVersion = extract(app, /const VERSION=["'](\d+\.\d+\.\d+)["']/, 'VERSION de app.js');
const styleVersion = extract(index, /<link rel="stylesheet" href="style\.css\?v=([^\"]+)"/, 'versión de style.css');
const m68CacheVersion = extract(app, /\["m68-ventas-pos-definitivo\.js","(\d+\.\d+\.\d+)"\]/, 'versión de caché de M68');

test('app.js y service-worker.js comparten la misma versión BattleCruiser', () => {
  const appVersion = extract(app, /const VERSION=["'](\d+\.\d+\.\d+)["']/, 'VERSION de app.js');
  const swVersion = extract(sw, /BC_SW_VERSION\s*=\s*["'](\d+\.\d+\.\d+)["']/, 'BC_SW_VERSION del Service Worker');
  assert.equal(swVersion, appVersion);
});

test('Service Worker construye los nombres de caché desde BC_SW_VERSION', () => {
  assert.match(sw, /BC_SHELL\s*=\s*["']battlecruiser-shell-["']\s*\+\s*BC_SW_VERSION/);
  assert.match(sw, /BC_STATIC\s*=\s*["']battlecruiser-static-["']\s*\+\s*BC_SW_VERSION/);
});

test('M68 usa la versión canónica para su pie y para invalidar caché', () => {
  const appVersion = extract(app, /const VERSION=["'](\d+\.\d+\.\d+)["']/, 'VERSION de app.js');
  const cacheVersion = extract(
    app,
    /\["m68-ventas-pos-definitivo\.js","(\d+\.\d+\.\d+)"\]/,
    'versión de caché del módulo M68'
  );
  const moduleFallback = extract(
    m68,
    /const VER = String\(window\.__BC_VERSION__ \|\| ["'](\d+\.\d+\.\d+)["']\);/,
    'fallback de versión del módulo M68'
  );
  assert.equal(cacheVersion, m68CacheVersion, 'el cache-buster de M68 debe seguir su versión de recurso independiente');
  assert.equal(moduleFallback, m68CacheVersion, 'el fallback de M68 debe seguir la versión propia del módulo');
  assert.match(
    m68,
    /el\.textContent = 'v' \+ VER \+ ' — BattleCruiser';/,
    'M68 debe construir el pie a partir de VER sincronizada'
  );
});


test('auth diagnostic stays internal and version updater changes only version labels', () => {
  const appVersion = extract(app, /const VERSION=["'](\d+\.\d+\.\d+)["']/, 'VERSION de app.js');
  const htmlVersion = extract(index, /<p class="footnote app-version-label">v(\d+\.\d+\.\d+) — BattleCruiser<\/p>/, 'versión visible del login');
  assert.equal(htmlVersion, appVersion, 'la versión visible del login debe coincidir con app.js');
  assert.ok(index.includes('<span class="app-footer-version">v' + appVersion + ' — BattleCruiser</span>'),
    "la versión inicial del pie debe coincidir con app.js");
  assert.match(app, /querySelectorAll\(["']\.app-version-label,\.app-footer-version["']\)/,
    'el actualizador debe seleccionar solo etiquetas explícitas de versión');
  assert.doesNotMatch(app, /querySelectorAll\(["']\.footnote,\.app-footer-version["']\)/,
    'el actualizador no debe sobrescribir mensajes de diagnóstico que usen estilo footnote');
  assert.match(auth, /window\.__BC_AUTH_DIAGNOSTIC__ = diagnostic/);
  assert.doesNotMatch(auth, /Diagnóstico de sesión:/,
    'los detalles técnicos de sesión no deben aparecer en el login');
});


test('index, Service Worker and offline E2E share the same-origin Supabase UMD pin', () => {
  const sdkUrl = 'vendor/supabase.js?v=2.117.3';
  assert.ok(index.includes('<script src="' + sdkUrl + '"></script>'), 'index.html must load the same-origin pinned Supabase SDK');
  assert.ok(sw.includes('"./' + sdkUrl + '"'), 'Service Worker must precache the same-origin Supabase SDK');
  assert.ok(sw.includes('var BC_OFFLINE_EXTERNAL = [];'), 'the offline shell must not require a third-party Supabase CDN');
  assert.ok(e2e.includes('const SUPABASE_LOCAL_URL = "/' + sdkUrl + '";'), 'offline E2E must verify the same-origin local SDK');
});



test('M74 keeps Ventas navigable and applies the session guard inside the panel', () => {
  assert.ok(app.includes('["hotfix-turno-forceclose-20260902.js","20261030.1"]'), 'the overdue-turn recovery control must load after M33');
  assert.ok(sw.includes("./js/hotfix-turno-forceclose-20260902.js?v=20261030.1"), 'the recovery control must be available in the offline shell');
  assert.ok(app.includes('["m74-pos-archive-retail.js","74.6"]'), 'M74 must load after the existing modules');
  assert.ok(app.includes('["turno-api.js","9.4.9"]'), 'the turn API cache key must invalidate the new recovery RPC wrapper');
  assert.ok(app.includes('["m33-turnos-final.js","33.22"]'), 'the turn detail modal cache key must load the audited recovery action');
  assert.ok(app.includes('["m29-turnos-organizacion.js","29.23"]'), 'M29 full-day default flow must be loaded dynamically');
  assert.ok(sw.includes("./js/m29-turnos-organizacion.js?v=29.23"), 'M29 full-day default flow must be available offline');
  assert.equal((app.match(/\["hotfix-turno-forceclose-20260902\.js","20261030\.1"\]/g) || []).length, 1, 'the audited recovery module must load exactly once');
  assert.ok(sw.includes("./js/m74-pos-archive-retail.js?v=74.6"), 'M74 must be precached for offline startup');
  assert.ok(m74.includes("function hasActiveSalesSession()"), 'the session hint supports retail and wholesale');
  assert.ok(m74.includes("window.__BC_POS_NEEDS_SESSION__"), 'the policy exposes a session-required hint');
  assert.ok(m74.includes("button.disabled = false;"), 'the Sales navigation route is never natively disabled');
  assert.ok(m74.includes("button.setAttribute('aria-disabled', 'false')"), 'Sales remains accessible as a navigable section');
  assert.ok(!m74.includes("stopImmediatePropagation"), 'M74 must not cancel a tap when no session is open');
  assert.ok(!m74.includes("display:none!important"), 'M74 must not hide the Sales panel');
  assert.ok(visibilityNormalizer.includes('var LABELS = { config: "Administración", ciclos: "Turnos" }'), 'the normalizer is limited to labels');
  assert.ok(!visibilityNormalizer.includes("ventas"), 'the global normalizer must not rewrite Sales visibility or styles');
  assert.ok(index.includes('<section id="tab-ventas" class="tab-panel">'), 'the sales panel must remain in the application');
  assert.ok(index.includes('<div id="lista-ventas" class="lista"></div>'), 'the sales history container must be preserved');
});


test('movement operations load multi-product transfer before the compact modal', () => {
  const multiAt = app.indexOf('["movimiento-multiple.js","20261229.1"]');
  const modalAt = app.indexOf('["hotfix-16-5-movimientos-operaciones-flotantes-20260902.js","16.15"]');
  assert.notEqual(multiAt, -1, 'the multi-transfer module must load dynamically');
  assert.ok(multiAt < modalAt, 'the multi-transfer module must load before the modal');
  assert.ok(sw.includes('./js/movimiento-multiple.js?v=20261229.1'));
  assert.ok(sw.includes('./js/hotfix-16-5-movimientos-operaciones-flotantes-20260902.js?v=16.15'));
  assert.ok(app.includes('["m51-movimientos-centro.js","51.13"]'), 'M51 must load the refreshed data-change listener');
  assert.ok(sw.includes("./js/m51-movimientos-centro.js?v=51.13"), 'the offline shell must precache the refreshed movement listener');
  assert.ok(app.includes('["inventario-detalle.js","75"]'), 'the mixed minimum editor must refresh');
  assert.ok(app.includes('["m53-inventario-centro.js","53.21"]'), 'M53 must resolve warehouse IDs for mixed variants');
  assert.ok(app.includes('["ui-operaciones-hub.js","43.6"]'), 'the Operations hub must refresh');
  assert.ok(app.includes('["operaciones-financieras.js","20261227.1"]'), 'the finance operations form must refresh');
  assert.ok(sw.includes("./js/operaciones-financieras.js?v=20261227.1"), "offline finance operations must use the refreshed module");
  const approvalVersion = '20261228.1';
  assert.ok(app.includes(`["aprobaciones-admin.js","${approvalVersion}"]`), 'the approval form must refresh');
  assert.ok(sw.includes(`"./js/aprobaciones-admin.js?v=${approvalVersion}"`), 'offline approvals must match the loader');
  assert.ok(app.includes('["bc7-periodo-apertura-ui.js","1.11"]'), 'the retroactive Jornada opening form must load');
  assert.ok(sw.includes('./js/bc7-periodo-apertura-ui.js?v=1.11'), 'the retroactive Jornada opening form must be precached');
  assert.ok(app.includes('["bajas-multiple.js","1.9"]'), 'Bajas list payload must be refreshed');
  assert.ok(sw.includes('./js/bajas-multiple.js?v=1.9'), 'the updated Bajas list module must be precached');
  assert.ok(index.includes('js/whatsapp-redirections.js?v=1.1'), 'the redirect runtime must load in the authenticated shell');
  assert.ok(sw.includes('./js/whatsapp-redirections.js?v=1.1'), 'the redirect runtime must be precached');
  assert.ok(app.includes('["jornada-price-changes.js","1.0.18"]'), 'the price-change share UI cache must be refreshed');
  assert.ok(sw.includes('./js/jornada-price-changes.js?v=1.0.18'), 'the refreshed price-change share UI must be precached');
  assert.ok(sw.includes("./js/inventario-detalle.js?v=75"), 'the offline shell must precache the mixed minimum editor');
  assert.ok(app.includes('["bc-owner-quick-actions.js","1.5"]'), 'the Control Center shortcuts must load');
  assert.ok(sw.includes("./js/bc-owner-quick-actions.js?v=1.5"), 'the Control Center shortcuts must be available offline');
  assert.ok(index.includes('js/productos.js?v=20261220.1'), 'the product editor must refresh saved mixed-family state');
  assert.ok(index.includes('js/almacenes.js?v=20261220.3'), 'the warehouse view must refresh its tab subscriber');
  assert.ok(sw.includes("./js/productos.js?v=20261220.1"), 'the product view must refresh offline');
  assert.ok(sw.includes("./js/catalogos.js?v=20261106.1"), 'the category editor must refresh offline');
  assert.ok(m68.includes("bc:data-changed"), "the sales POS must subscribe to stock, product and category changes");
  assert.ok(m68.includes("__BC_M68_DATA_CHANGE_BOUND__"), "the sales POS listener must initialize only once");
  assert.ok(almacenes.includes("bc:data-changed"), "the warehouse screen must subscribe to data changes");
  assert.ok(app.includes('["compra-multiple.js","27.21"]'), "the purchase module must load its reactive catalog listener");
  assert.ok(compra.includes("__BC_COMPRA_DATA_EVENTS__"), "the active purchase modal must refresh its dependent catalog after changes");
  assert.ok(compra.includes("bcNotificarCambioDatos('compra', false)"), "atomic multi-purchases must publish a stock change");
  assert.ok(productos.includes("bcNotificarCambioDatos(estabaEditando ?"), "direct catalog saves must publish product changes");
  assert.ok(sw.includes("./js/compra-multiple.js?v=27.21"), "the purchase module's reactive listener must be available offline");
  assert.ok(transferencias.includes("bc:data-changed"), "transfer and voucher history must refresh after relevant operations");
  assert.ok(index.includes('js/transferencias.js?v=20261225.2'), "transfer history must load its reactive subscriber");
  assert.ok(sw.includes('./js/transferencias.js?v=20261225.2'), "transfer history must be cached with its reactive subscriber");
});

// PWA 9.5.88 uses warehouse-specific movement summary windows and aligns release cache keys.
test('fixed LIVE scripts use refreshed cache keys and release version', () => {
  assert.ok(app.includes('["permisos-navegacion.js","67.13"]'));
  assert.ok(sw.includes("./js/permisos-navegacion.js?v=67.13"));
  assert.ok(app.includes('const VERSION="' + releaseVersion + '"'));
  assert.ok(sw.includes('BC_SW_VERSION = "' + releaseVersion + '"'));
  assert.ok(app.includes('["m27-7-almacenes-modal.js","27.7f"]'),
    "warehouse modal loader must use the corrected RPC-contract build");
  assert.ok(sw.includes("./js/m27-7-almacenes-modal.js?v=27.7f"),
    "the offline shell must precache the exact corrected warehouse modal build");
  assert.match(app, /\["hotfix-secciones-visibles-20260903\.js","20261030\.1"\]/);
  assert.match(sw, /\.\/js\/hotfix-secciones-visibles-20260903\.js\?v=20261030\.1/, "the sidebar visibility policy must be available in the offline shell");
  assert.match(app, /\["section-scope-fix\.js","20261030\.1"\]/);
  assert.match(app, /\["hotfix-pulido-20260903\.js","20261105\.5"\]/);
  assert.match(app, /\["hotfix-pulido-20260903b\.js","20261105\.2"\]/);
  assert.match(app, /\["hotfix-17-final-loader-20260903\.js","20261030\.2"\]/);
  assert.doesNotMatch(app, /\["hotfix-17-13-configuracion-admin-visible-20260903\.js"/, "the legacy config label helper must not participate in route visibility");
  assert.match(sw, /\.\/js\/hotfix-17-13-configuracion-admin-visible-20260903\.js\?v=20261030\.3/, "the label-only helper remains available to the offline shell");
  assert.match(adminVisibilityNormalizer, /function normalizeLabel\(\)/);
  assert.match(adminVisibilityNormalizer, /data-bc-permiso/);
  assert.doesNotMatch(adminVisibilityNormalizer, /MutationObserver|\.style\.display\s*=|removeAttribute\(/, "the legacy helper must not override permission visibility");
  assert.ok(sw.includes('BC_SW_VERSION = "' + releaseVersion + '"'));
  assert.match(sw, /\.\/js\/hotfix-pulido-20260903\.js\?v=20261105\.5/);
  assert.match(sw, /\.\/js\/hotfix-pulido-20260903b\.js\?v=20261105\.2/);
  assert.match(sw, /\.\/js\/section-scope-fix\.js\?v=20261030\.1/);
  assert.doesNotMatch(app, /\["ui-ajustes-panel\.js","96\.2"\]/, "legacy settings drawer must not load with the Preferences tab");
  assert.match(index, /<script src="js\/hotfix-configuracion-20260902\.js\?v=20261229\.1"><\/script>/);
  assert.match(app, /\["configuracion\.js","20261209\.1"\]/, "connectivity panel must bypass stale cached layout");
  assert.ok(index.includes('<script src="js/navegacion.js?v=9.5.66"></script>'), "canonical Jornada navigation needs a cache-busted script");
  assert.match(index, /<script src="js\/operacion-humana\.js\?v=9\.5\.65"><\/script>/, "Turnos history must load the fixed warehouse-filter script");
  assert.match(sw, /\.\/js\/operacion-humana\.js\?v=9\.5\.65/, "the fixed Turnos module must be available in the offline shell");
  assert.ok(index.includes('<script src="js/bc-modal-manager.js?v=1.1"></script>'));
  assert.ok(sw.includes("./js/navegacion.js?v=9.5.66"), "Android Back navigation must be available offline");
  assert.ok(sw.includes("./js/bc-modal-manager.js?v=1.1"), "the modal back handler must be available offline");
  assert.match(index, /<script src="js\/mi-cuenta\.js\?v=1\.3"><\/script>/);
  assert.ok(index.indexOf("js/bc-modal-manager.js?v=1.1") < index.indexOf("js/mi-cuenta.js?v=1.3"));
  assert.match(app, /\["bc7-jornada-ui\.js","8.26"\]/, "the Step 7 jornada UI must be loaded dynamically");
  assert.match(app, /\["bc7-visual-intelligent-planner\.js","1.13"\]/, "the planner must load its refreshed responsive/touch implementation");
  assert.match(sw, /\.\/js\/bc7-visual-intelligent-planner\.js\?v=1.13/, "the offline shell must precache the refreshed planner");
  assert.match(app, /\["m26-ui-integridad\.js","26\.43"\]/);
  assert.match(app, /\["hotfix-17-2-productos-save-20260903\.js","17\.4"\]/, "the legacy compatibility module must refresh without duplicating product save");
  assert.match(sw, /\.\/js\/hotfix-17-2-productos-save-20260903\.js\?v=17\.4/, "the single-owner compatibility module must be cached for offline use");
  assert.match(sw, /\.\/js\/m26-ui-integridad\.js\?v=26\.43/, "the unified commercial-options panel must be available offline");
  assert.match(sw, /\.\/js\/catalogos\.js\?v=20261106\.1/, "the updated master catalog loader must be available offline");
  assert.ok(app.includes('["m27-5-ventas-precio-politica.js","27.5b7"]'));
  assert.ok(app.includes('["m27-6-ventas-presentaciones.js","27.6g"]'));
  assert.ok(sw.includes("./js/m27-5-ventas-precio-politica.js?v=27.5b7"));
  assert.ok(sw.includes("./js/m27-6-ventas-presentaciones.js?v=27.6g"));
  assert.ok(app.includes('["m75-productos-ui-compacto.js","75.19"]'));
  assert.ok(app.includes('["m76-movimientos-operaciones.js","76.8"]'), "M76 must group the movement history by operation");
  assert.ok(sw.includes("./js/m76-movimientos-operaciones.js?v=76.8"), "M76 must be precached for offline use");
  assert.ok(sw.includes("./js/m75-productos-ui-compacto.js?v=75.19"));
  assert.match(m26, /function fijarNomenclaturaSoloProductos\(\) \{ return false; \}/, "M26 must leave the single presentations panel in Administration");
  assert.match(index, /<script src="js\/productos\.js\?v=20261220.1"><\/script>/);
  assert.match(sw, /\.\/js\/productos\.js\?v=20261220.1/, "the offline shell must precache the updated product module version");
  assert.match(index, /<script src="js\/ventas\.js\?v=20261105\.2"><\/script>/);
  assert.match(index, /<script src="js\/auth\.js\?v=9\.5\.267-update-version-gate"><\/script>/);
  assert.match(sw, /\.\/js\/auth\.js\?v=9\.5\.267-update-version-gate/);
  assert.match(index, /<script src="js\/catalogos\.js\?v=20261106\.1"><\/script>/);
  assert.match(index, /<script src="js\/hotfix-configuracion-20260902\.js\?v=20261229\.1"><\/script>/);
  assert.match(index, /<script src="js\/bc-modal-manager\.js\?v=1\.1"><\/script>/);
  assert.match(index, /<script src="js\/mi-cuenta\.js\?v=1\.3"><\/script>/);
  assert.ok(index.indexOf("js/bc-modal-manager.js?v=1.1") < index.indexOf("js/mi-cuenta.js?v=1.3"));
  assert.match(index, /<script src="js\/network-core\.js\?v=20261211\.1"><\/script>/);
  assert.match(sw, /\.\/js\/network-core\.js\?v=20261211\.1/);
  assert.match(sw, /\.\/js\/offline\.js/, "offline queue coordinator must be precached for fast resume recovery");
  assert.ok(app.includes('// v' + releaseVersion));
  assert.ok(index.includes('<script src="app.js?v=' + releaseVersion + '"></script>'));
  for (const asset of [
    'style.css?v=' + styleVersion,
    'js/centro-control.js?v=9.5.267-dashboard',
    'js/navegacion.js?v=9.5.66',
    'js/mando.js?v=9.5.139',
    'js/operacion-humana.js?v=9.5.65',
    'js/comunicacion.js?v=9.5.238-alerts',
  ]) assert.ok(index.includes(asset), 'index must load versioned preview asset ' + asset);
  for (const asset of [
    './js/centro-control.js?v=9.5.267-dashboard',
    './js/navegacion.js?v=9.5.66',
    './js/mando.js?v=9.5.139',
    './js/operacion-humana.js?v=9.5.65',
    './js/comunicacion.js?v=9.5.238-alerts',
  ]) assert.ok(sw.includes(asset), 'Service Worker must precache versioned preview asset ' + asset);
  assert.match(index, /<script src="js\/reportes\.js\?v=20261210\.2"><\/script>/, "Reportes renderer must use a fresh cache key");
  assert.match(sw, /\.\/js\/bc-modal-manager\.js\?v=1\.1/);
  assert.match(sw, /\.\/js\/mi-cuenta\.js\?v=1\.3/);
  assert.match(sw, /\.\/js\/bc7-jornada-ui\.js\?v=8.26/, "the Step 7 workflow is available in the offline static cache");
  assert.match(sw, /\.\/js\/hotfix-configuracion-20260902\.js\?v=20261229\.1/);

  const networkCore = fs.readFileSync('public/js/network-core.js', 'utf8');
  const config = fs.readFileSync('public/js/configuracion.js', 'utf8');
  assert.match(networkCore, /window\.__BC_BACKEND_PROBE__/);
  assert.match(networkCore, /registrarDiagnosticoSondeo\("degraded", reason/);
  assert.ok(networkCore.includes('baseUrl + "/auth/v1/health"'), "Supabase Auth health is the public connectivity probe");
  assert.ok(!networkCore.includes('baseUrl + "/rest/v1/"'), "publishable keys must not probe the secret-only REST schema root");
  assert.match(networkCore, /PROBE_TIMEOUT_MS = 12000/);
  assert.match(networkCore, /fallosSondeoSeguidos >= 3/, "one isolated probe failure must not flip the app offline");
  assert.match(config, /cfg-backend-probe-note/);
  assert.match(config, /await sondearBackend\(\)/);
  assert.match(config, /no incluye credenciales ni tokens/);
  assert.ok(m68.includes("const VER = String(window.__BC_VERSION__ || '" + m68CacheVersion + "');"));
});


test("Jornada POS payments, exact session provenance and offline queue are version aligned", () => {
  assert.ok(index.includes('<script src="js/venta-turno-ui.js?v=9.4.46"></script>'));
  assert.ok(app.includes('["m27-6b-venta-payload-pres.js","27.6b3"]'));
  assert.ok(sw.includes("./js/venta-turno-ui.js?v=9.4.46"));
  assert.ok(sw.includes("./js/m27-6b-venta-payload-pres.js?v=27.6b3"));
  assert.ok(sw.includes("./js/ventas.js?v=20261105.2"));
  assert.ok(sw.includes("./js/m68-ventas-pos-definitivo.js?v=" + m68CacheVersion));
  assert.ok(index.includes('id="venta-metodo-pago"'));
  assert.ok(index.includes('id="venta-jornada-payment-wrap"'));
});

test("Paso 4 Turnos: el archivo y sus dependencias críticas están en el precache offline", () => {
  const assets = [
    "./js/turno-api.js?v=9.4.9",
    "./js/turnos-maestro.js?v=9.4.9",
    "./js/m29-turnos-organizacion.js?v=29.23",
    "./js/m33-turnos-final.js?v=33.22",
    "./js/bc7-legacy-history.js?v=1.0",
    "./js/m22-sesiones-en-m21.js?v=25.6",
    "./js/m49-turnos-layout-definitivo.js?v=49.7",
    "./js/hotfix-regresiones-20260902.js?v=20261219.2",
    "./js/hotfix-17-4-turnos-tarde-visible-20260903.js?v=17.5",
    "./js/m54-movimientos-client-bridge.js?v=54.1",
    "./js/m51-movimientos-centro.js?v=51.13",
    "./js/m52-movimientos-auth-retry.js?v=52.2"
  ];
  for (const asset of assets) assert.ok(sw.includes(asset), "faltó el precache offline de " + asset);
  for (const key of [
    '["turno-api.js","9.4.9"]',
    '["turnos-maestro.js","9.4.9"]',
    '["m29-turnos-organizacion.js","29.23"]',
    '["m33-turnos-final.js","33.22"]',
    '["bc7-legacy-history.js","1.0"]',
    '["m22-sesiones-en-m21.js","25.6"]',
    '["m49-turnos-layout-definitivo.js","49.7"]',
    '["hotfix-regresiones-20260902.js","20261219.2"]',
    '["hotfix-17-4-turnos-tarde-visible-20260903.js","17.5"]',
    '["m54-movimientos-client-bridge.js","54.1"]',
    '["m51-movimientos-centro.js","51.13"]',
    '["m52-movimientos-auth-retry.js","52.2"]'
  ]) assert.ok(app.includes(key), "el cargador debe conservar la versión " + key);
});


test('Step 4 modal and Turnos layout invalidate their production cache keys', () => {
  assert.match(app, /\["hotfix-16-5-movimientos-operaciones-flotantes-20260902\.js","16\.15"\]/);
  assert.match(sw, /hotfix-16-5-movimientos-operaciones-flotantes-20260902\.js\?v=16\.15/);
  assert.match(app, /\["m49-turnos-layout-definitivo\.js","49\.7"\]/);
  assert.ok(app.includes('const VERSION="' + releaseVersion + '"'));
  assert.ok(sw.includes('BC_SW_VERSION = "' + releaseVersion + '"'));
});


test('Conectividad compacta: estilos y recursos críticos comparten caché renovada', () => {
  assert.ok(index.includes('style.css?v=' + styleVersion));
  assert.ok(index.includes('app.js?v=' + releaseVersion));
  assert.ok(sw.includes('./style.css?v=' + styleVersion));
  assert.ok(sw.includes('./app.js?v=' + releaseVersion));
  assert.ok(sw.includes('./js/configuracion.js?v=20261209.1'));
  assert.ok(app.includes('["configuracion.js","20261209.1"]'));
});


test('Administration UI modules refresh their cache keys', () => {
  assert.match(app, /\["m26-ui-integridad\.js","26\.43"\]/);
  assert.match(app, /\["roles-en-usuarios\.js","33\.7"\]/);
  assert.ok(app.includes('["m75-productos-ui-compacto.js","75.19"]'));
  assert.match(sw, /m26-ui-integridad\.js\?v=26\.43/);
  assert.ok(sw.includes("./js/m75-productos-ui-compacto.js?v=75.19"));
  assert.match(sw, /catalogos\.js\?v=20261106\.1/);
});


test('Light theme cache is pinned and low-glare styles do not use white surfaces', () => {
  assert.match(index, /<script src="js\/m27-5-theme-dark-reset\.js\?v=27\.5a3"><\/script>/);
  assert.ok(sw.includes('./js/m27-5-theme-dark-reset.js?v=27.5a3'));
  assert.ok(index.includes('js/core.js?v=9.5.267-currency-compact'));
  assert.ok(index.includes('js/auth.js?v=9.5.267-update-version-gate'));
  assert.ok(sw.includes('./js/core.js?v=9.5.267-currency-compact'));
  assert.ok(sw.includes('./js/auth.js?v=9.5.267-update-version-gate'));
  assert.ok(theme.includes('--stone:#efede5;'));
  assert.ok(theme.includes('--stone-2:#e2ded3;'));
  assert.ok(theme.includes('--text:#202722;'));
  assert.ok(theme.includes('background:#f1eee5!important; color:var(--text)!important;'));
});


test("M75 keeps the account/logout SVG buttons intact while applying accessible labels", () => {
  const m75 = fs.readFileSync("public/js/m75-productos-ui-compacto.js", "utf8");
  assert.ok(!m75.includes("logout.textContent = 'Salir'"));
  assert.ok(!m75.includes("account.textContent = 'Mi cuenta'"));
  assert.match(m75, /logout\.setAttribute\('aria-label', 'Cerrar sesión'\)/);
  assert.match(m75, /account\.setAttribute\('aria-label', 'Mi cuenta'\)/);
  assert.ok(app.includes('["m75-productos-ui-compacto.js","75.19"]'));
  assert.ok(sw.includes("./js/m75-productos-ui-compacto.js?v=75.19"));
});

