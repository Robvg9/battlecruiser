"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.join(__dirname, "..");
const read = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), "utf8");

const core = read("public/js/core.js");
const app = read("public/app.js");
const indexHtml = read("public/index.html");
const serviceWorker = read("public/service-worker.js");
const hotfix14 = read("public/js/hotfix-14-regresiones-20260902.js");
const hotfix17 = read("public/js/hotfix-17-final-loader-20260903.js");
const integration = read("public/js/hotfix-integracion-final-20260902.js");
const liveOfflineE2E = read("test/live-offline-e2e.js");

function registryEntries() {
  const start = app.indexOf("const modules=[");
  assert.ok(start >= 0, "app.js must expose its authoritative module registry");
  const end = app.indexOf("];", start);
  assert.ok(end > start, "app.js module registry must be closed");
  return [...app.slice(start, end).matchAll(/\["([^"]+\.js)",\s*(null|"([^"]*)")\]/g)]
    .map((match) => ({ name: match[1], version: match[3] === undefined ? null : match[3] }));
}

function precacheEntries() {
  return [...serviceWorker.matchAll(/["']\.\/([^"']+)["']/g)]
    .map((match) => {
      const [assetPath, query = ""] = match[1].split("?");
      return { path: assetPath, version: new URLSearchParams(query).get("v") || null };
    });
}

function childEntries(source) {
  return [...source.matchAll(/\[['"]([^'"]+\.js)['"],\s*['"]([^'"]*)['"]\]/g)]
    .map((match) => ({ name: match[1], version: match[2] }));
}

function hasStaticScript(name) {
  return [...indexHtml.matchAll(/<script\s+src=["']([^"']+)["']/gi)]
    .some((match) => match[1].includes(name));
}

const registry = registryEntries();
const registeredNames = new Set(registry.map((item) => item.name));
const precache = precacheEntries();
const getRegistered = (name) => registry.filter((item) => item.name === name);
const getPrecached = (name) => precache.filter((item) => item.path.endsWith("/" + name) || item.path === name);


test("PWA loader: all 120 app registry entries map to exactly one exact-version SW precache key", () => {
  assert.equal(registry.length, 120);
  assert.equal(new Set(registry.map((entry) => entry.name)).size, 120);
  assert.match(app, /const CORE_MODULE_COUNT=23/);
  assert.equal(registry.slice(0, 23).length, 23);
  assert.equal(registry.slice(23).length, 97);

  const mismatches = registry.filter((entry) => {
    const exact = getPrecached(entry.name).filter((asset) => asset.version === entry.version);
    return exact.length !== 1;
  });
  assert.deepEqual(mismatches, [],
    "every registered module must have exactly one matching SW path/version, including intentional null versions");

  assert.deepEqual(getRegistered("online-offline-guard.js"), [
    { name: "online-offline-guard.js", version: "1.2" }
  ]);
  assert.deepEqual(getPrecached("online-offline-guard.js"), [
    { path: "js/online-offline-guard.js", version: "1.2" }
  ]);
});

test("PWA loader: core.js owns the two dynamic JS helpers outside HTML and app.js", () => {
  const owners = [
    { name: "compra-vale-style.js", version: "61", dataset: "battlecruiserCompraValeStyle", precacheVersion: "61" },
    { name: "runtime-guards.js", version: "62", dataset: "battlecruiserRuntimeGuards", precacheVersion: null },
  ];

  for (const owner of owners) {
    const assignment = "s.src='js/" + owner.name + "?v=" + owner.version + "'";
    assert.equal(core.split(assignment).length - 1, 1,
      owner.name + " must have exactly one core.js source assignment");
    assert.ok(core.includes("s.async=false;s.dataset." + owner.dataset + "='1'"),
      owner.name + " must retain its idempotent core.js marker");
    assert.equal(getRegistered(owner.name).length, 0,
      owner.name + " is actually owned by core.js, not the app.js registry");
    assert.equal(hasStaticScript(owner.name), false,
      owner.name + " must not be included again as a static HTML script");
    const expectedPrecache = owner.precacheVersion === null ? [] : [
      { path: "js/" + owner.name, version: owner.precacheVersion }
    ];
    assert.deepEqual(getPrecached(owner.name), expectedPrecache,
      owner.name + " precache ownership must match the exact current Service Worker entry");
  }
});

test("PWA loader: core.js owns the history stylesheet as a dynamically cached asset", () => {
  assert.equal(core.split("css.href='style-historiales.css?v=56'").length - 1, 1);
  assert.ok(core.includes("css.dataset.battlecruiserHistorialesStyle='1'"));
  assert.equal(indexHtml.includes("style-historiales.css"), false,
    "core.js injects this stylesheet; index.html must not become a second owner");
  assert.equal(getRegistered("style-historiales.css").length, 0);
  assert.equal(getPrecached("style-historiales.css").length, 0,
    "this stylesheet is not in the clean-install shell precache; its availability is governed by the runtime cache after online loading");
});

test("PWA loader: the three root subloaders are registered once with exact app/SW versions", () => {
  const roots = [
    { name: "hotfix-14-regresiones-20260902.js", version: "14.2" },
    { name: "hotfix-17-final-loader-20260903.js", version: "20261030.2" },
    { name: "hotfix-integracion-final-20260902.js", version: "20260902.1" },
  ];
  for (const root of roots) {
    assert.deepEqual(getRegistered(root.name), [{ name: root.name, version: root.version }]);
    assert.deepEqual(getPrecached(root.name), [
      { path: "js/" + root.name, version: root.version }
    ]);
    assert.equal(hasStaticScript(root.name), false,
      root.name + " is a child of app.js, not a duplicate static script");
  }
});

test("PWA loader: hotfix-14 owns 19 nested URLs and M68 deduplicates its stale child version", () => {
  const children = childEntries(hotfix14);
  assert.equal(children.length, 19);
  assert.ok(children.every((item) => item.version),
    "every hotfix-14 descendant must carry an explicit URL version");

  const overlaps = children.filter((item) => registeredNames.has(item.name));
  assert.deepEqual(overlaps, [
    { name: "hotfix-16-5-movimientos-operaciones-flotantes-20260902.js", version: "16.5" }
  ]);
  assert.deepEqual(getRegistered(overlaps[0].name), [
    { name: overlaps[0].name, version: "16.13" }
  ]);
  assert.deepEqual(getPrecached(overlaps[0].name), [
    { path: "js/" + overlaps[0].name, version: "16.13" }
  ]);
  assert.ok(hotfix14.includes("document.querySelector('script[src*=\"'+nombre+'\"]')"),
    "hotfix-14 must avoid inserting its child when the registered M68 URL already exists");

  const unregistered = children.filter((item) => !registeredNames.has(item.name));
  assert.equal(unregistered.length, 18);
  for (const child of unregistered) {
    assert.equal(hasStaticScript(child.name), false);
    assert.equal(getPrecached(child.name).length, 0,
      child.name + " remains a dynamically cached descendant, not a clean-install precache entry");
  }
});

test("PWA loader: hotfix-17 owns 11 nested URLs and pins its one precached child", () => {
  const children = childEntries(hotfix17);
  assert.equal(children.length, 11);
  assert.ok(children.every((item) => item.version));
  assert.equal(children.filter((item) => registeredNames.has(item.name)).length, 0);
  assert.equal(children.filter((item) => getPrecached(item.name).length > 0).length, 1);
  const staticChild = children.find((item) => getPrecached(item.name).length > 0);
  assert.deepEqual(staticChild, {
    name: "hotfix-17-13-configuracion-admin-visible-20260903.js",
    version: "20261030.3"
  });
  assert.deepEqual(getPrecached(staticChild.name), [
    { path: "js/" + staticChild.name, version: staticChild.version }
  ]);
  for (const child of children) assert.equal(hasStaticScript(child.name), false);
});

test("PWA loader: integration hotfix owns one explicitly versioned descendant outside the registry", () => {
  const matches = [...integration.matchAll(/s\.src\s*=\s*['"]js\/([^'"]+\.js)\?v=([^'"]+)['"]/g)]
    .map((match) => ({ name: match[1], version: match[2] }));
  assert.deepEqual(matches, [
    { name: "hotfix-pruebas-reales-20260902.js", version: "20260902.2" }
  ]);
  assert.ok(integration.includes("data-bc-real-tests-fix"));
  assert.equal(getRegistered(matches[0].name).length, 0);
  assert.equal(hasStaticScript(matches[0].name), false);
  assert.equal(getPrecached(matches[0].name).length, 0);
});


test("PWA loader readiness: registered parent onload does not wait for transitive child script loads", () => {
  assert.match(app, /script\.onload=\(\)=>finish\("loaded"\)/,
    "app.js resolves each registered module when its own script emits load");
  assert.match(app, /const backgroundPromises=backgroundEntries\.map\(\(\[name,version\]\)=>cargarUno\(name,version\)\)/);
  assert.match(app, /Promise\.all\(backgroundPromises\)\.then\(terminarCargaComplementaria\)/,
    "BACKGROUND_MODULES_READY aggregates registered parent scripts");

  assert.match(hotfix14, /cargarCadena\(\)\{\[\[[\s\S]*?\]\]\.forEach\(function\(x\)\{cargar\(x\[0\],x\[1\]\);\}\);\}/,
    "hotfix-14 inserts all child scripts in a synchronous forEach");
  assert.match(hotfix17, /function boot\(\)\{mods\.forEach\(function\(x\)\{load\(x\[0\],x\[1\]\)\}\)\}/,
    "hotfix-17 inserts all child scripts in a synchronous forEach");
  for (const [owner, source] of [
    ["hotfix-14", hotfix14],
    ["hotfix-17", hotfix17],
    ["integration hotfix", integration],
  ]) {
    assert.doesNotMatch(source, /(?:s|script)\.onload\s*=|Promise\.all\s*\(/,
      owner + " does not aggregate child load events");
  }
});


test("PWA readiness: real app.js resolves background readiness while all transitive child scripts remain pending", async (t) => {
  const dom = new JSDOM(
    "<!doctype html><html><head></head><body>" +
      '<button id="mi-cuenta-btn" type="button">Mi cuenta</button>' +
      '<button id="logout-btn" type="button">Cerrar sesión</button>' +
    "</body></html>",
    { url: "https://battlecruiser.test/", runScripts: "outside-only" }
  );
  const { window } = dom;
  const mutationObservers = [];
  const NativeMutationObserver = window.MutationObserver;
  window.MutationObserver = class TrackedMutationObserver extends NativeMutationObserver {
    constructor(callback) {
      super(callback);
      mutationObservers.push(this);
    }
  };
  t.after(() => {
    for (const observer of mutationObservers) observer.disconnect();
    window.close();
  });

  const appendedScripts = [];
  const append = window.document.body.appendChild.bind(window.document.body);
  window.document.body.appendChild = function (node) {
    const result = append(node);
    if (node && node.tagName === "SCRIPT") appendedScripts.push(node);
    return result;
  };

  const readinessEvents = [];
  window.addEventListener("bc:ui-ready", () => readinessEvents.push("ui"));
  window.addEventListener("bc:background-modules-ready", () => readinessEvents.push("background"));

  window.eval(app);

  const coreScripts = appendedScripts.filter((script) => script.dataset.bcModuleName);
  assert.equal(coreScripts.length, 23,
    "app.js inserts exactly the 23 core modules before resolving UI_READY");
  assert.equal(window.__BC_UI_READY_RESOLVED__, false);
  assert.equal(window.__BC_MODULE_LOAD_STATE__.status, "loading");

  coreScripts.forEach((script) => script.dispatchEvent(new window.Event("load")));
  const coreSummary = await window.__BC_UI_READY__;
  assert.equal(window.__BC_UI_READY_RESOLVED__, true);
  assert.equal(coreSummary.core.loaded, 23);
  assert.deepEqual(readinessEvents, ["ui"]);

  const registeredScripts = appendedScripts.filter((script) => script.dataset.bcModuleName);
  const backgroundScripts = registeredScripts.slice(23);
  assert.equal(backgroundScripts.length, 97,
    "after UI_READY, app.js continues with the 97 supporting modules");

  const transitiveEntries14 = childEntries(hotfix14)
    .filter((entry) => !registeredNames.has(entry.name));
  const transitiveEntries17 = childEntries(hotfix17);
  const transitiveEntriesIntegration = [...integration.matchAll(
    /s\.src\s*=\s*['"]js\/([^'"]+\.js)\?v=([^'"]+)['"]/g
  )].map((match) => ({ name: match[1], version: match[2] }));
  const transitiveEntries = [
    ...transitiveEntries14,
    ...transitiveEntries17,
    ...transitiveEntriesIntegration
  ];
  assert.equal(transitiveEntries.length, 30);

  // Model the synchronous appendChild calls made while those three registered
  // parent scripts execute. Their own load events are still outstanding here.
  const transitiveScripts = transitiveEntries.map((entry) => {
    const script = window.document.createElement("script");
    script.src = "js/" + entry.name + "?v=" + entry.version;
    window.document.body.appendChild(script);
    return script;
  });
  assert.equal(transitiveScripts.length, 30);
  assert.ok(transitiveScripts.every((script) => !script.dataset.bcModuleName));
  assert.ok(transitiveScripts.every((script) => !script.dataset.bcModuleState));

  // Resolve only the 97 parent scripts registered in app.js. Do not dispatch
  // load/error for any of the 30 transitive children.
  backgroundScripts.forEach((script) => script.dispatchEvent(new window.Event("load")));
  const backgroundSummary = await window.__BC_BACKGROUND_MODULES_READY__;

  assert.deepEqual(readinessEvents, ["ui", "background"]);
  assert.equal(backgroundSummary.status, "ready");
  assert.equal(backgroundSummary.background.total, 97);
  assert.equal(backgroundSummary.background.loaded, 97);
  assert.equal(backgroundSummary.background.failed, 0);
  assert.equal(backgroundSummary.background.timedOut, 0);
  const registeredResults = [
    ...backgroundSummary.core.results,
    ...backgroundSummary.background.results
  ];
  assert.equal(registeredResults.length, 120);
  assert.ok(registeredResults.every((result) =>
    !transitiveEntries.some((entry) => entry.name === result.name)
  ), "module state reports the 120 registered entries only");

  // Prove child elements are still pending when the ready signal has already fired.
  assert.ok(transitiveScripts.every((script) => script.dataset.bcModuleState === undefined));
  assert.ok(transitiveScripts.every((script) => script.onload === null && script.onerror === null),
    "app.js did not attach load/error handlers to the transitive child resources");
});


test("PWA loader: pinned external Supabase UMD has a separate install and offline-fetch owner", () => {
  const url = "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.117.3/dist/umd/supabase.js";
  assert.ok(serviceWorker.includes('var BC_OFFLINE_EXTERNAL = ["' + url + '"];'),
    "the external runtime dependency is explicitly pinned outside the local shell precache");
  assert.ok(serviceWorker.includes("BC_OFFLINE_EXTERNAL.map(function(assetUrl)"),
    "the Service Worker fetches the pinned external asset during installation");
  assert.ok(serviceWorker.includes("return cache.put(request, response.clone());"),
    "the external response is persisted in the versioned static cache");
  assert.ok(serviceWorker.includes("if (url.origin !== self.location.origin)"),
    "the fetch owner handles external origin requests separately");
  assert.ok(serviceWorker.includes("return cache.match(request);"),
    "the allowlisted external request is looked up by its exact request in CacheStorage");

  assert.ok(liveOfflineE2E.includes("cacheInventory.externalSupabase && cacheInventory.externalSupabase.status === 200"),
    "the browser E2E verifies the external dependency is already cached");
  assert.ok(liveOfflineE2E.includes("supabaseResponse && supabaseResponse.status === 200 && supabaseResponse.fromServiceWorker"),
    "the browser E2E requires the CDN dependency to be served by the Service Worker offline");
  assert.ok(liveOfflineE2E.includes("offline.supabaseAvailable && offline.clientDefined"),
    "the browser E2E verifies both the Supabase UMD API and application client survive offline reload");
});

test("PWA loader ownership inventory remains bounded: 30 script descendants outside app.js", () => {
  const descendants14 = childEntries(hotfix14);
  const descendants17 = childEntries(hotfix17);
  const descendantsIntegration = [...integration.matchAll(/s\.src\s*=\s*['"]js\/([^'"]+\.js)\?v=([^'"]+)['"]/g)];
  const unregistered14 = descendants14.filter((item) => !registeredNames.has(item.name)).length;
  const unregistered17 = descendants17.filter((item) => !registeredNames.has(item.name)).length;
  assert.equal(unregistered14, 18);
  assert.equal(unregistered17, 11);
  assert.equal(descendantsIntegration.length, 1);
  assert.equal(unregistered14 + unregistered17 + descendantsIntegration.length, 30);
});
