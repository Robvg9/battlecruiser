"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { MessageChannel } = require("node:worker_threads");

const AUTH = fs.readFileSync(path.join(__dirname, "..", "public", "js", "auth.js"), "utf8");
const HELPERS_START = AUTH.indexOf("function compararVersionesPWA(");
const START = AUTH.indexOf("async function actualizarApp(btn) {");
const END = AUTH.indexOf('\nsafeInit("actualizar-app-login"', START);

assert.ok(HELPERS_START >= 0 && START > HELPERS_START && END > START,
  "auth.js debe contener el único helper de actualización de app y sus verificadores");
const UPDATE_SOURCE = AUTH.slice(HELPERS_START, END).trim();

function createWorker(version, scriptURL, initialState) {
  const listeners = new Set();
  return {
    version,
    scriptURL,
    state: initialState || "activated",
    addEventListener(type, listener) {
      if (type === "statechange") listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === "statechange") listeners.delete(listener);
    },
    postMessage(message, ports) {
      if (message && message.type === "BC_GET_VERSION") {
        const port = ports && ports[0];
        if (port) port.postMessage({ type: "BC_SW_VERSION", version });
        return;
      }
      if (message && message.type === "SKIP_WAITING") {
        this.state = "activated";
        Array.from(listeners).forEach(listener => listener());
      }
    }
  };
}

function createHarness({ online = true, fail = false } = {}) {
  let updates = 0;
  let reloads = 0;
  let registrations = 0;
  let fetches = 0;
  let lastProbeURL = "";
  let lastRegisterURL = "";
  const removed = [];
  const unregistered = [];

  const active = createWorker("9.5.261", "https://battlecruiser.test/service-worker.js", "activated");
  const waiting = createWorker("9.5.263", "https://battlecruiser.test/service-worker.js?bc_release=9.5.263", "installed");
  const registration = {
    scope: "https://battlecruiser.test/",
    active,
    waiting,
    installing: null,
    update: async () => { updates += 1; },
    addEventListener() {},
    removeEventListener() {},
    unregister: async () => unregistered.push("shell")
  };
  const caches = { delete: async name => removed.push(name) };
  const win = {
    __BC_VERSION__: "9.5.261",
    caches,
    confirm: () => true,
    location: {
      href: "https://battlecruiser.test/",
      origin: "https://battlecruiser.test",
      reload: () => { reloads += 1; }
    }
  };
  const nav = {
    onLine: online,
    serviceWorker: {
      getRegistration: async () => registration,
      register: async url => {
        registrations += 1;
        lastRegisterURL = String(url);
        return registration;
      }
    }
  };
  const fetcher = async (url, options) => {
    fetches += 1;
    lastProbeURL = String(url);
    if (fail) throw new Error("network unavailable");
    assert.equal(options.cache, "no-store");
    return {
      ok: true,
      text: async () => 'var BC_SW_VERSION = "9.5.263";'
    };
  };
  const setTimeoutNoop = () => 0;
  const update = new Function(
    "window", "navigator", "fetch", "setTimeout", "MessageChannel",
    UPDATE_SOURCE + ";return actualizarApp;"
  )(win, nav, fetcher, setTimeoutNoop, MessageChannel);

  return {
    update,
    button: { disabled: false, textContent: "Comprobar actualizaciones", isConnected: true },
    removed,
    unregistered,
    get updates() { return updates; },
    get reloads() { return reloads; },
    get registrations() { return registrations; },
    get fetches() { return fetches; },
    get lastProbeURL() { return lastProbeURL; },
    get lastRegisterURL() { return lastRegisterURL; }
  };
}

test("Paso 4 RWHT 006: el worker activo atrasado se actualiza al release publicado sin borrar el shell", async () => {
  const h = createHarness();
  assert.equal(await h.update(h.button), true);
  assert.equal(h.fetches, 1);
  assert.match(h.lastProbeURL, /bc_update_probe=/);
  assert.equal(h.updates, 1);
  assert.equal(h.registrations, 1);
  assert.match(h.lastRegisterURL, /bc_release=9\.5\.263/);
  assert.equal(h.reloads, 1);
  assert.deepEqual(h.unregistered, []);
  assert.deepEqual(h.removed, []);
  assert.equal(h.button.disabled, false);
});

test("Paso 4 RWHT 006: offline o servidor inaccesible conserva el shell local", async () => {
  for (const h of [createHarness({ online: false }), createHarness({ online: true, fail: true })]) {
    assert.equal(await h.update(h.button), false);
    assert.deepEqual(h.removed, []);
    assert.deepEqual(h.unregistered, []);
    assert.equal(h.reloads, 0);
    assert.equal(h.button.disabled, false);
  }
});

test("Paso 4 RWHT 006: el botón de login está vinculado al helper único de actualización", () => {
  assert.match(
    AUTH,
    /safeInit\("actualizar-app-login",\s*\(\)\s*=>\s*\{\s*const btn = document\.getElementById\("update-app-btn-login"\);\s*if \(btn\) btn\.addEventListener\("click", \(\) => actualizarApp\(btn\)\);/
  );
});