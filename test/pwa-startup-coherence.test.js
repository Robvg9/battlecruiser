"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const read = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), "utf8");
const core = read("public/js/core.js");
const auth = read("public/js/auth.js");
const theme = read("public/js/m27-5-theme-dark-reset.js");
const style = read("public/style.css");
const app = read("public/app.js");
const serviceWorker = read("public/service-worker.js");
const indexHtml = read("public/index.html");
const jornadaUi = read("public/js/bc7-jornada-ui.js");
const inventoryWorkspace = read("public/js/m77-inventory-workspace.js");

function appModules() {
  const start = app.indexOf("const modules=[");
  assert.ok(start >= 0, "app.js must expose its authoritative module registry");
  const end = app.indexOf("];", start);
  assert.ok(end > start, "app.js module registry must be closed");
  return [...app.slice(start, end).matchAll(/\["([^"]+\.js)",\s*"([^"]*)"\]/g)]
    .map((match) => ({ name: match[1], version: match[2] }));
}

function precachedVersion(name) {
  const escaped = name.replace(".", "\\.");
  const match = serviceWorker.match(new RegExp('"\\./js/' + escaped + '\\?v=([^"]+)"'));
  return match ? match[1] : null;
}

test("PWA loader: core.js does not append scripts already owned by index/app", () => {
  for (const name of [
    "compra-multiple.js",
    "movimiento-multiple.js",
    "inventario-detalle.js",
    "historial-detalle.js",
    "loading-guard.js",
  ]) {
    const escaped = name.replace(".", "\\.");
    assert.doesNotMatch(core, new RegExp("s\\.src\\s*=\\s*['\"]js/" + escaped));
  }
  assert.match(core, /style-historiales\.css\?v=56/,
    "removing duplicate history JS must preserve its dedicated stylesheet");
});

test("PWA loader: app.js has one authoritative version per module", () => {
  const modules = appModules();
  const names = modules.map((item) => item.name);
  assert.ok(modules.length >= 118, "the audited base module inventory was unexpectedly reduced");
  assert.equal(new Set(names).size, names.length, "a module must appear once in app.js");
  assert.ok(indexHtml.indexOf("js/bc-modal-manager.js?v=1.1") < indexHtml.indexOf("js/mi-cuenta.js?v=1.3"),
    "the shared modal dependency must precede Mi Cuenta in the static boot list");
  assert.equal(precachedVersion("bc-modal-manager.js"), "1.1",
    "the shared modal manager must be available to a clean offline installation");

  const expected = {
    "compra-multiple.js": "27.21",
    "movimiento-multiple.js": "20261229.1",
    "inventario-detalle.js": "75",
    "m27-3-fe-cierre-entrega.js": "m27-3b11",
    "turno-cash-handover-ui.js": "1.5",
    "m35-turnos-asignaciones-fix.js": "35.3",
    "hotfix-pulido-20260903.js": "20261105.5",
    "m73-reportes-ux-modal.js": "73.7",
    "jornada-price-changes.js": "1.0.18",
    "bc7-jornada-ui.js": "8.27",
    "m-f8-trf-selects-preserve.js": "F8.3",
    "m29-turnos-organizacion.js": "29.23",
  };
  for (const [name, version] of Object.entries(expected)) {
    const matches = modules.filter((item) => item.name === name);
    assert.equal(matches.length, 1, name + " must have one app.js entry");
    assert.equal(matches[0].version, version, name + " app.js version drifted");
    assert.equal(precachedVersion(name), version, name + " Service Worker precache version drifted");
  }
});

test("Service Worker registration starts during Auth boot without waiting for window.load",()=>{
  assert.ok(auth.includes("function bcRegisterServiceWorker()"));
  assert.ok(auth.includes("function bcRegisterServiceWorker()"));
  assert.ok(auth.includes("bc-app-version"));
  assert.ok(auth.includes('bcServiceWorkerURL.searchParams.set("bc_release", bcReleaseVersion)'));
  assert.ok(auth.includes('navigator.serviceWorker.register(bcServiceWorkerURL.href, { updateViaCache: "none" })'));
  assert.ok(auth.includes("bcRegisterServiceWorker();"));
  assert.ok(!auth.includes('window.addEventListener("load", function() {\n    navigator.serviceWorker.register'),
    "Service Worker registration must not wait for window.load or optional dynamic modules");
});

test("PWA shell, app loader and Service Worker use one cache-isolated release version", () => {
  const appVersion = app.match(/const VERSION=["']([^"']+)["']/)?.[1];
  const swVersion = serviceWorker.match(/BC_SW_VERSION\s*=\s*["']([^"']+)["']/)?.[1];
  const htmlAppVersion = indexHtml.match(/app\.js\?v=([^"']+)/)?.[1];
  assert.ok(appVersion, "app.js must declare a release version");
  assert.equal(swVersion, appVersion);
  assert.equal(htmlAppVersion, appVersion);
  assert.match(indexHtml, new RegExp("v" + appVersion));
  assert.ok(serviceWorker.includes('var BC_STATIC = "battlecruiser-static-" + BC_SW_VERSION;'));
});

test("PWA loader: static HTML and dynamic registry have one owner per script", () => {
  const modules = new Set(appModules().map((item) => item.name));
  const directScripts = [...indexHtml.matchAll(/<script\s+src=["']([^"']+)["']/gi)].map((match) => match[1]);
  const localScripts = directScripts.map((src) => new URL(src, "https://battlecruiser.invalid/"))
    .filter((url) => url.origin === "https://battlecruiser.invalid" && url.pathname.startsWith("/js/"));
  const overlaps = localScripts.map((url) => url.pathname.split("/").pop()).filter((name) => modules.has(name));
  assert.deepEqual(overlaps, [], "index.html scripts must not also be owned by app.js");
  for (const url of localScripts) {
    const name = url.pathname.split("/").pop();
    const htmlVersion = url.searchParams.get("v") || "";
    assert.ok(htmlVersion, name + " must have an explicit immutable version");
    assert.equal(precachedVersion(name), htmlVersion, name + " index.html and Service Worker versions must match");
  }
  for (const name of ["venta-turno-ui.js", "m27-5-theme-dark-reset.js", "hotfix-configuracion-20260902.js", "bc-modal-manager.js", "mi-cuenta.js"]) {
    assert.ok(directScripts.some((src) => src.includes(name)), name + " must remain in the synchronous boot list");
  }
  const lookupStart = app.indexOf("function findModuleScript(name)");
  const lookupEnd = app.indexOf("function cargarUno(name,version,timeoutMs)", lookupStart);
  const lookup = app.slice(lookupStart, lookupEnd);
  assert.ok(lookupStart >= 0 && lookupEnd > lookupStart);
  assert.ok(
    lookup.includes('new URL("js/" + name, document.baseURI).pathname'),
    "the expected pathname must be normalized against document.baseURI"
  );
  assert.ok(
    lookup.includes("moduleScriptsByPath.get(expectedPath)"),
    "existing scripts must be matched by exact same-origin pathname, not substring"
  );
});

test("PWA loader indexes same-origin scripts once and reconciles collection changes", () => {
  const indexStart = app.indexOf("const moduleScriptsByPath = new Map()");
  const indexEnd = app.indexOf("function cargarUno(name,version,timeoutMs)", indexStart);
  assert.ok(indexStart >= 0 && indexEnd > indexStart, "the script index must be owned by app.js");
  const indexSource = app.slice(indexStart, indexEnd);
  assert.match(indexSource, /function moduleScriptPath\(script\)/);
  assert.match(indexSource, /url\.origin === location\.origin \? url\.pathname : null/);
  assert.match(indexSource, /function refreshModuleScriptIndex\(\)/);
  assert.match(indexSource, /for \(let i = 0; i < scripts\.length; i \+= 1\)/);
  assert.match(indexSource, /function registerModuleScript\(script\)/);
  assert.match(indexSource, /subtree: false/,
    "script tracking must not watch normal descendant UI mutations");
  assert.ok(
    indexSource.includes("moduleScriptObserver.takeRecords()"),
    "same-task script insertion/removal must be reconciled synchronously"
  );
  assert.match(indexSource, /function findModuleScript\(name\)/);
  assert.match(indexSource, /scripts\.length !== indexedDocumentScriptCount/);
  assert.match(indexSource, /!indexed\.isConnected/);
  const lookup = indexSource.slice(indexSource.indexOf("function findModuleScript"));
  assert.doesNotMatch(lookup, /Array\.from\(document\.scripts\)|scripts\.find\(/,
    "a normal module lookup must use the Map, not walk the HTMLCollection");
  assert.match(app, /document\.body\.appendChild\(script\);\s*registerModuleScript\(script\);/,
    "app.js must register a module before the next registry lookup");
});

test("PWA loader: the core shell releases first, then Inventory workspace, then supporting modules", () => {
  assert.doesNotMatch(app, /setTimeout\(terminarBootUI,\s*1500\)/,
    "UI_READY must not be resolved by an optimistic timer");
  assert.match(app, /const CORE_MODULE_COUNT=23/,
    "the core shell dependency boundary must be explicit");
  assert.match(app, /const coreEntries=modules\.slice\(0,CORE_MODULE_COUNT\)/,
    "core modules must remain the first ordered module group");
  assert.match(app, /const backgroundEntries=modules\.slice\(CORE_MODULE_COUNT\)/,
    "supporting modules must load after the core readiness gate");
  assert.match(app, /const INVENTORY_PRIORITY_MODULES = new Set\(/,
    "Inventory, Products and Movements must have an explicit priority group");
  assert.match(app, /const inventoryEntries=backgroundEntries\.filter/);
  assert.match(app, /const supportingEntries=backgroundEntries\.filter/);
  const inventoryStart = app.indexOf("const inventoryPromises=inventoryEntries.map");
  const inventoryReady = app.indexOf("resolveInventoryModules(inventorySummary)", inventoryStart);
  const inventoryEvent = app.indexOf("bc:inventory-modules-ready", inventoryReady);
  const supportingStart = app.indexOf("const supportingPromises=supportingEntries.map", inventoryEvent);
  const backgroundFinish = app.indexOf(".then(backgroundResults=>terminarCargaComplementaria", supportingStart);
  assert.ok(inventoryStart >= 0 && inventoryReady > inventoryStart &&
    inventoryEvent > inventoryReady && supportingStart > inventoryEvent &&
    backgroundFinish > supportingStart,
    "Inventory readiness must resolve before supporting modules begin and before background completion");
  assert.match(app, /Promise\.all\(pendingCore\)\.then\(terminarBootUI\)/,
    "the authenticated shell must wait for the core modules");
  assert.match(app, /__BC_INVENTORY_MODULES_READY__/,
    "Inventory workspace readiness must remain observable");
  assert.match(app, /__BC_BACKGROUND_MODULES_READY__/,
    "background completion must remain observable");
  assert.match(app, /bc:background-modules-ready/,
    "the application must publish background module completion");
  assert.match(app, /Promise\.all\(\[window\.__BC_UI_READY__,window\.__BC_BACKGROUND_MODULES_READY__\]\)/,
    "old release caches must not be pruned before all supporting modules finish");
  assert.match(app, /__BC_MODULE_LOAD_STATE__/,
    "module readiness diagnostics must be available to the application");
  assert.match(app, /__BC_UI_READY_DEGRADED__/,
    "critical readiness degradation must remain externally observable");
  assert.match(inventoryWorkspace, /window\.__BC_INVENTORY_MODULES_READY__ \|\| window\.__BC_BACKGROUND_MODULES_READY__/,
    "M77 must mount only when the Inventory priority group has settled");
  const backgroundFinishStart = app.indexOf("function terminarCargaComplementaria");
  const backgroundFinishEnd = app.indexOf("complete.headerActions=normalizarAccionesHeader()", backgroundFinishStart);
  assert.ok(backgroundFinishStart >= 0 && backgroundFinishEnd > backgroundFinishStart,
    "background completion must normalize the shared header once after supporting modules settle");
});
test("Jornada: operation-only RPCs load on demand and keep retry available", () => {
  const start = jornadaUi.indexOf("async function openWorkspace(sessionId)");
  const end = jornadaUi.indexOf("async function saveCount(form)", start);
  assert.ok(start >= 0 && end > start, "openWorkspace must be present");
  const pairStart = jornadaUi.indexOf("async function readWorkspacePair(sessionId)");
  assert.ok(pairStart >= 0 && pairStart < start);
  assert.ok(jornadaUi.slice(start, end).includes("await readWorkspacePair(sessionId)"));
  const openWorkspace = jornadaUi.slice(pairStart, end);
  assert.match(openWorkspace, /rpc\('bc7_obtener_inventario_jornada'/);
  assert.match(openWorkspace, /rpc\('bc7_estado_entrega_inventario_jornada'/);
  for (const rpcName of [
    "bc7_estado_confirmaciones_jornada",
    "bc7_productos_ajuste_jornada",
    "bc7_liquidacion_inventario_jornada",
  ]) {
    assert.doesNotMatch(openWorkspace, new RegExp(rpcName),
      rpcName + " must not block the initial inventory workspace");
  }
  assert.match(jornadaUi, /ensureWorkspaceOperationData\(state\.detail\)/,
    "opening the operation tab must trigger deferred data");
  assert.match(jornadaUi, /data-bc7-operation-retry/,
    "a failed deferred load must expose a retry control");
  assert.match(jornadaUi, /settlement=detail\.liquidacion\|\|await rpc\('bc7_liquidacion_inventario_jornada'/,
    "the tab must reuse its deferred liquidation instead of issuing a duplicate RPC");
});

test("Service Worker: offline fallback never ignores an explicit asset version", () => {
  assert.doesNotMatch(serviceWorker, /ignoreSearch\s*:\s*true/,
    "ignoreSearch can serve bytes from an incompatible query-string version");
  const start = serviceWorker.indexOf("function cachedFallback(request)");
  const end = serviceWorker.indexOf("self.addEventListener(\"fetch\"", start);
  assert.ok(start >= 0 && end > start, "cached fallback must be testable");
  const fallback = serviceWorker.slice(start, end);
  assert.match(fallback, /cache\.match\(request\)/,
    "same-version cached assets must be matched by their full request URL");
  assert.match(fallback, /if\s*\(url\.search\)\s*return\s+Response\.error\(\)/,
    "an explicitly versioned request must fail closed when that exact version is absent");
  assert.match(fallback, /candidates\.length !== 1/,
    "unversioned fallback must reject ambiguous cached pathname variants");
});


test("Service Worker installs startup assets first and defers secondary cache warming", () => {
  assert.match(serviceWorker, /function precacheLocalAssets\(cache, assetUrls, options\)/);
  assert.match(serviceWorker, /new Request\(new URL\(assetUrl, self\.location\.href\)\.toString\(\),\s*\{[\s\S]*?cache: "no-store"/);
  assert.match(serviceWorker, /return cache\.put\(request, response\.clone\(\)\)/);
  assert.match(serviceWorker, /precacheLocalAssets\(cache, PRECACHE_STARTUP\.concat\(PRECACHE_STATIC\), \{ concurrency: 4 \}\)/);
  assert.match(serviceWorker, /precacheLocalAssets\(cache, PRECACHE_DEFERRED, \{ skipCached: true, concurrency: 4 \}\)/);
  assert.doesNotMatch(serviceWorker, /(?:^|\n)\s*cache\.addAll\(/,
    "install must not seed this release cache from stale browser HTTP-cache bytes");
});
test("Service Worker bypasses browser HTTP cache for shell navigation HTML", () => {
  const start = serviceWorker.indexOf("if (isAppShellRequest(url))");
  const end = serviceWorker.indexOf("event.respondWith(caches.match(request)", start);
  assert.ok(start >= 0 && end > start, "shell navigation fetch handler must be present");
  const shellFetch = serviceWorker.slice(start, end);
  assert.match(shellFetch, /request.mode === "navigate"/);
  assert.match(shellFetch, /new Request\(request.url/);
  assert.match(shellFetch, /mode: "same-origin"/);
  assert.match(shellFetch, /credentials: "same-origin"/);
  assert.match(shellFetch, /cache: "no-store"/,
    "app-shell HTML must not come from the browser HTTP cache");
  assert.match(shellFetch, /cache-control/);
  assert.match(shellFetch, /return cacheSuccessfulResponse\(request, validated\)/,
    "the fresh response is cached only in this release's versioned SW cache");
});

test("Service Worker updates wait for an explicit, stable handoff", () => {
  const installStart = serviceWorker.indexOf('self.addEventListener("install"');
  const messageStart = serviceWorker.indexOf('self.addEventListener("message"');
  assert.ok(installStart >= 0 && messageStart > installStart, "install and message handlers must exist");
  const installBlock = serviceWorker.slice(installStart, messageStart);
  assert.doesNotMatch(installBlock, /skipWaiting\s*\(/,
    "install must not activate an update while an existing document is booting");
  const activateStart = serviceWorker.indexOf('self.addEventListener("activate"');
  const fetchStart = serviceWorker.indexOf('self.addEventListener("fetch"');
  assert.ok(activateStart >= 0 && fetchStart > activateStart, "activate handler must be present");
  const activateBlock = serviceWorker.slice(activateStart, fetchStart);
  assert.match(activateBlock, /previousReleaseCacheExists/);
  assert.match(activateBlock, /if \(!previousReleaseCacheExists\) return self\.clients\.claim\(\)/,
    "only a first installation with no older release cache may claim the initial document");
  assert.doesNotMatch(activateBlock, /caches\.delete\(/,
    "activation must preserve previous release caches used by open tabs");
  assert.match(serviceWorker, /event\.data\.type === "SKIP_WAITING"/,
    "only an explicit update action may activate the waiting worker");
  assert.match(auth, /updateViaCache:\s*"none"/,
    "browser HTTP cache must not hide a changed Service Worker script");
  assert.match(auth, /bc:pwa-update-ready/,
    "the registration must announce a waiting worker to the UI");
  assert.match(app, /waiting\.postMessage\(\{ type: "SKIP_WAITING" \}\)/,
    "the user-facing update button must trigger worker activation");
  assert.doesNotMatch(core, /CLAIM_CLIENT|recuperarControlServiceWorker/,
    "core.js must not auto-claim a controller mid-boot");
  assert.match(app, /PRUNE_OLD_RELEASES/,
    "old release caches are pruned only after the UI is ready");
  assert.match(serviceWorker, /if \(clients\.length > 1\) return/,
    "older caches must remain while another tab may still use them");
});

test("Saved light/dark preference is applied before first paint", () => {
  const appVersion = app.match(/const VERSION="([^"]+)"/)?.[1];
  const bootstrapAt = indexHtml.indexOf('id="bc-theme-first-paint"');
  const stylesheetAt = indexHtml.indexOf('href="style.css?v=' + appVersion + '"');
  const themeScriptAt = indexHtml.indexOf('js/m27-5-theme-dark-reset.js?v=27.5a3');
  const appScriptAt = indexHtml.indexOf('app.js?v=' + appVersion);
  assert.ok(bootstrapAt >= 0 && bootstrapAt < stylesheetAt,
    "the saved preference bootstrap must execute before the main stylesheet");
  assert.ok(themeScriptAt >= 0 && themeScriptAt < appScriptAt,
    "the full theme module must load before the dynamic module registry");
  assert.match(indexHtml, /localStorage\.getItem\("bc-ui-preferences-v2"\)/);
  assert.match(indexHtml, /data-bc-theme/);
  assert.match(style, /html\[data-bc-theme="light"\]/,
    "critical CSS must render the persisted light theme without waiting for body classes");
  assert.match(theme, /setAttribute\('data-bc-theme', appearance\)/,
    "runtime theme changes must keep the first-paint state synchronized");
  assert.ok(indexHtml.includes('js/core.js?v=9.5.267-currency-compact'));
  const authVersion=indexHtml.split('js/auth.js?v=')[1]?.split('"')[0];
  assert.ok(authVersion,'HTML must expose the current auth script cache version');
  assert.ok(serviceWorker.includes('./js/auth.js?v='+authVersion),
    'the PWA shell must precache the exact auth script version loaded by HTML');
  assert.ok(indexHtml.includes('js/m27-5-theme-dark-reset.js?v=27.5a3'));
  assert.ok(serviceWorker.includes('./js/core.js?v=9.5.267-currency-compact'));
  assert.ok(serviceWorker.includes('./js/m27-5-theme-dark-reset.js?v=27.5a3'));
});

test("Service Worker install precache explicitly revalidates browser and intermediary caches", () => {
  const start = serviceWorker.indexOf("function precacheLocalAssets(cache, assetUrls, options)");
  const end = serviceWorker.indexOf('self.addEventListener("install"', start);
  assert.ok(start >= 0 && end > start, "the release precache helper must remain identifiable");
  const precache = serviceWorker.slice(start, end);
  assert.ok(precache.includes('cache: "no-store"'),
    "the browser HTTP cache must not supply the install response");
  assert.ok(precache.includes('"cache-control": "no-cache, no-store, max-age=0"'),
    "the upstream edge must be asked to revalidate instead of serving stale same-path bytes");
  assert.ok(precache.includes('"pragma": "no-cache"'),
    "legacy intermediaries must also receive an explicit revalidation signal");
  assert.ok(precache.includes("cache.put(request, response.clone())"),
    "only the fetched response for this exact request may populate the release cache");
});
