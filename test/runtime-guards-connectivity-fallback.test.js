"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");
const GUARDS = fs.readFileSync(path.join(ROOT, "public/js/runtime-guards.js"), "utf8");
const NETWORK = fs.readFileSync(path.join(ROOT, "public/js/network-core.js"), "utf8");
const CORE = fs.readFileSync(path.join(ROOT, "public/js/core.js"), "utf8");
const HTML = fs.readFileSync(path.join(ROOT, "public/index.html"), "utf8");

function createHarness(watchdogInstalled) {
  const windowListeners = Object.create(null);
  const intervalCalls = [];
  const timeoutCalls = [];
  const sidebarListeners = [];
  const observerCalls = [];
  let probeCalls = 0;
  const sidebar = {
    classList: { contains: () => false },
    addEventListener(name, handler, options) { sidebarListeners.push({ name, handler, options }); }
  };
  class FakeMutationObserver {
    constructor(callback) { this.callback = callback; }
    observe(target, options) { observerCalls.push({ target, options }); }
  }
  const window = {
    __BC_CONNECTIVITY_WATCHDOG_INSTALLED__: watchdogInstalled ? true : undefined,
    addEventListener(name, callback, options) {
      (windowListeners[name] ||= []).push({ callback, options });
    },
    setInterval(callback, delay) {
      intervalCalls.push({ callback, delay });
      return intervalCalls.length;
    },
    clearInterval() {}
  };
  const document = {
    readyState: "complete",
    body: { dataset: {}, style: {} },
    getElementById(id) { return id === "sidebar" ? sidebar : null; }
  };
  const sandbox = {
    window,
    document,
    navigator: { onLine: true },
    sondearBackend() { probeCalls += 1; return Promise.resolve(true); },
    marcarConectividadReal() {},
    MutationObserver: FakeMutationObserver,
    setTimeout(callback, delay) {
      timeoutCalls.push({ callback, delay });
      return timeoutCalls.length;
    },
    clearInterval() {},
    console: { warn() {} }
  };
  vm.runInNewContext(GUARDS, sandbox, { filename: "runtime-guards.js" });
  return {
    window, sidebar, windowListeners, intervalCalls, timeoutCalls,
    sidebarListeners, observerCalls, probeCalls: () => probeCalls
  };
}

test("runtime-guards delegates connectivity scheduling when network-core watchdog is installed", () => {
  const h = createHarness(true);

  assert.equal(h.probeCalls(), 0,
    "runtime-guards must not duplicate the central watchdog's immediate health probe");
  assert.equal(h.intervalCalls.length, 0,
    "the legacy 15-second interval is not installed beside the central 60-second watchdog");
  assert.equal((h.windowListeners.online || []).length, 0);
  assert.equal((h.windowListeners.offline || []).length, 0);

  assert.deepEqual(h.sidebarListeners.map(x => x.name), ["touchstart", "touchmove", "wheel"],
    "sidebar scroll isolation still starts even when connectivity scheduling delegates");
  assert.equal(h.observerCalls.length, 1,
    "sidebar class observer remains installed");
  assert.equal(h.observerCalls[0].target, h.sidebar);
});

test("runtime-guards keeps its 15-second heartbeat only as a fallback when network-core is absent", () => {
  const h = createHarness(false);

  assert.equal(h.probeCalls(), 1,
    "fallback performs its initial health probe");
  assert.deepEqual(h.intervalCalls.map(x => x.delay), [15000],
    "fallback keeps the existing 15-second cadence");
  assert.equal((h.windowListeners.online || []).length, 1,
    "fallback still reacts to browser online");
  assert.equal((h.windowListeners.offline || []).length, 1,
    "fallback still updates offline state");
  assert.equal(h.sidebarListeners.length, 3,
    "connectivity fallback does not own or remove sidebar gestures");
});

test("static load order installs network-core before core.js injects runtime-guards at DOMContentLoaded", () => {
  const networkTag = HTML.indexOf('src="js/network-core.js');
  const coreTag = HTML.indexOf('src="js/core.js');
  assert.ok(coreTag >= 0 && networkTag > coreTag,
    "index.html loads core.js and then network-core.js synchronously before DOMContentLoaded");
  assert.ok(CORE.includes("document.addEventListener('DOMContentLoaded',cargar,{once:true})"),
    "core.js defers runtime-guards injection until DOMContentLoaded");
  assert.ok(CORE.includes("runtime-guards.js?v=61"));
  assert.ok(NETWORK.includes("window.__BC_CONNECTIVITY_WATCHDOG_INSTALLED__ = true"));
  assert.ok(NETWORK.includes("iniciarVigilanciaConectividad();"),
    "network-core installs the watchdog immediately during static script evaluation");
});
