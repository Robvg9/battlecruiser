"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const RUNTIME_GUARDS = read("public/js/runtime-guards.js");
const ONLINE_OFFLINE_GUARD = read("public/js/online-offline-guard.js");
const NETWORK_CORE = read("public/js/network-core.js");

function runtimeGuardFixture(t, visibilityState = "visible", watchdogInstalled = false) {
  const dom = new JSDOM(
    '<!doctype html><html><head></head><body><aside id="sidebar"></aside><div id="app-shell" class="visible"></div></body></html>',
    { url: "https://battlecruiser.test/", runScripts: "outside-only" }
  );
  const { window } = dom;
  if (watchdogInstalled) window.__BC_CONNECTIVITY_WATCHDOG_INSTALLED__ = true;
  Object.defineProperty(window.document, "readyState", {
    configurable: true,
    value: "complete"
  });
  Object.defineProperty(window.document, "visibilityState", {
    configurable: true,
    value: visibilityState
  });
  Object.defineProperty(window.document, "hidden", {
    configurable: true,
    value: visibilityState === "hidden"
  });

  let probes = 0;
  const intervals = [];
  window.sondearBackend = () => {
    probes += 1;
    return Promise.resolve(true);
  };
  window.marcarConectividadReal = () => {};
  window.setInterval = (callback, delay) => {
    const item = { callback, delay: Number(delay) || 0 };
    intervals.push(item);
    return intervals.length;
  };
  window.clearInterval = () => {};
  window.setTimeout = () => 1;

  window.eval(RUNTIME_GUARDS);
  t.after(() => window.close());
  return { window, intervals, get probes() { return probes; } };
}

function onlineOfflineFixture(t, watchdogInstalled = false) {
  const dom = new JSDOM(
    '<!doctype html><html><head></head><body><div id="app-shell" class="visible"></div></body></html>',
    { url: "https://battlecruiser.test/", runScripts: "outside-only" }
  );
  const { window } = dom;
  if (watchdogInstalled) window.__BC_CONNECTIVITY_WATCHDOG_INSTALLED__ = true;
  Object.defineProperty(window.document, "readyState", {
    configurable: true,
    value: "complete"
  });
  Object.defineProperty(window.document, "visibilityState", {
    configurable: true,
    value: "visible"
  });
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    value: true
  });

  let now = 1000;
  window.Date.now = () => now;
  const timeouts = [];
  const intervals = [];
  let authUserReads = 0;
  let backendHealthProbes = 0;
  let queueSyncs = 0;
  let legacyQueueSyncs = 0;
  const queueReasons = [];
  let clearedIntervals = 0;

  window.setTimeout = (callback, delay) => {
    const item = { callback, delay: Number(delay) || 0 };
    timeouts.push(item);
    return timeouts.length;
  };
  window.clearTimeout = () => {};
  window.setInterval = (callback, delay) => {
    const item = { callback, delay: Number(delay) || 0 };
    intervals.push(item);
    return intervals.length;
  };
  window.clearInterval = () => { clearedIntervals += 1; };
  window.client = {
    auth: {
      getUser: async () => {
        authUserReads += 1;
        return { data: { user: { id: "test-user" } }, error: null };
      }
    }
  };
  window.withNetworkTimeout = async (work) => work();
  window.esErrorDeRed = () => false;
  window.marcarConectividadReal = () => {};
  window.sondearBackend = async () => {
    backendHealthProbes += 1;
    return true;
  };
  window.usuarioIdParaCola = () => "test-user";
  window.sincronizarCola = async () => {
    legacyQueueSyncs += 1;
    return { ok: true };
  };
  window.bcAutoSyncQueue = async (reason) => {
    queueSyncs += 1;
    queueReasons.push(reason);
    return { ok: true };
  };

  window.eval(ONLINE_OFFLINE_GUARD);

  async function flush() {
    for (let i = 0; i < 30; i += 1) await Promise.resolve();
  }
  function setNow(value) { now = value; }

  t.after(() => window.close());
  return {
    window,
    timeouts,
    intervals,
    flush,
    setNow,
    get authUserReads() { return authUserReads; },
    get backendHealthProbes() { return backendHealthProbes; },
    get queueSyncs() { return queueSyncs; },
    get legacyQueueSyncs() { return legacyQueueSyncs; },
    queueReasons,
    get clearedIntervals() { return clearedIntervals; }
  };
}

test("runtime-guards mantiene el sondeo de 15 s incluso cuando document está hidden", (t) => {
  const ctx = runtimeGuardFixture(t, "hidden");

  assert.equal(ctx.probes, 1, "runtime-guards sondea de inmediato al inicializar");
  assert.equal(ctx.intervals.length, 1);
  assert.equal(ctx.intervals[0].delay, 15000);

  ctx.intervals[0].callback();
  assert.equal(ctx.probes, 2,
    "el callback de 15 s vuelve a consultar aunque document.visibilityState sea hidden");
});

test("online-offline-guard conserva su intervalo como fallback sin network-core", async (t) => {
  const ctx = onlineOfflineFixture(t);
  assert.equal(ctx.timeouts.length, 1);
  assert.equal(ctx.timeouts[0].delay, 800,
    "el guard inicia una comprobación diferida tras el arranque");
  assert.equal(ctx.intervals.length, 1);
  assert.equal(ctx.intervals[0].delay, 30000);

  ctx.timeouts[0].callback();
  await ctx.flush();
  assert.equal(ctx.authUserReads, 1);
  assert.equal(ctx.queueSyncs, 1,
    "una respuesta Auth /user correcta delega en el owner de cola");
  assert.equal(ctx.legacyQueueSyncs, 0, "el guard no escribe directamente mediante sincronizarCola");
  assert.deepEqual(ctx.queueReasons, ["open"]);
  assert.equal(ctx.backendHealthProbes, 0,
    "el sondeo de este guard no utiliza window.sondearBackend / Auth Health");

  ctx.setNow(31000);
  ctx.intervals[0].callback();
  await ctx.flush();
  assert.equal(ctx.authUserReads, 2);
  assert.equal(ctx.queueSyncs, 2,
    "el fallback vuelve a validar Auth y delega la recuperación de cola");
  assert.equal(ctx.legacyQueueSyncs, 0);
  assert.deepEqual(ctx.queueReasons, ["open", "reconnect"]);
  assert.equal(ctx.backendHealthProbes, 0);
});

test("los tres owners de conectividad conservan contratos distintos de intervalo, endpoint y visibilidad", () => {
  assert.match(RUNTIME_GUARDS, /setInterval\(sondear, 15000\)/);
  assert.doesNotMatch(RUNTIME_GUARDS, /document\.visibilityState|document\.hidden/,
    "runtime-guards no condiciona su callback de 15 s por visibilidad");
  assert.match(NETWORK_CORE, /POLL_INTERVAL_MS = 60000/);
  assert.match(NETWORK_CORE, /if \(!isVisible\(\)\) return/);
  assert.match(NETWORK_CORE, /window\.sondearBackend\(\)/,
    "network-core reutiliza Auth Health y su single-flight");
  assert.match(ONLINE_OFFLINE_GUARD, /UMBRAL_SONDEO_MS = 30000/);
  assert.match(ONLINE_OFFLINE_GUARD, /client\.auth\.getUser\(\)/,
    "online-offline-guard realiza la comprobación Auth /user separada");
  assert.match(ONLINE_OFFLINE_GUARD, /await window\.bcAutoSyncQueue\(reason==="open"\?"open":"reconnect"\)/,
    "online-offline-guard enlaza su verificación con una sincronización de cola");
});

test("network-core activo desactiva los sondeos legacy y deja la cola al owner canónico", async (t) => {
  const runtime = runtimeGuardFixture(t, "visible", true);
  assert.equal(runtime.probes, 0, "runtime-guards debe salir sin crear sondeos propios");
  assert.equal(runtime.intervals.length, 0, "runtime-guards no instala un intervalo paralelo");

  const fallback = onlineOfflineFixture(t, true);
  assert.equal(fallback.intervals.length, 0, "con watchdog activo el guard sale antes de instalar su intervalo");
  assert.equal(fallback.timeouts.length, 0, "con watchdog activo no agenda probe diferido");
  await fallback.flush();
  assert.equal(fallback.authUserReads, 0, "el watchdog central suprime la lectura Auth legacy");
  assert.equal(fallback.backendHealthProbes, 0, "solo el owner central controla la sonda de salud");
  assert.equal(fallback.queueSyncs, 0, "el legacy no sincroniza la cola directamente");
  assert.equal(fallback.clearedIntervals, 0, "no hay intervalo legacy que limpiar");
});
