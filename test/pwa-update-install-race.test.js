"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const AUTH = fs.readFileSync(path.join(__dirname, "..", "public", "js", "auth.js"), "utf8");
const START = AUTH.indexOf("function esperarServiceWorkerListo(registration, timeoutMs)");
const END = AUTH.indexOf('\nsafeInit("actualizar-app-login"', START);
assert.ok(START >= 0 && END > START, "auth.js debe exponer el comprobador que espera una instalación en curso");
const UPDATE_SOURCE = AUTH.slice(START, END).trim();

function makeWorker() {
  const listeners = new Map();
  return {
    state: "installing",
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    transition(state) {
      this.state = state;
      for (const listener of listeners.get("statechange") || []) listener();
    }
  };
}

function createHarness() {
  const events = [];
  const worker = makeWorker();
  const registrationListeners = new Map();
  const registration = {
    waiting: null,
    installing: worker,
    addEventListener(type, listener) {
      if (!registrationListeners.has(type)) registrationListeners.set(type, new Set());
      registrationListeners.get(type).add(listener);
    },
    removeEventListener(type, listener) {
      registrationListeners.get(type)?.delete(listener);
    },
    async update() {
      // Simulate register()/update() returning while the worker is still installing.
      await Promise.resolve();
      setTimeout(() => {
        this.waiting = worker;
        this.installing = null;
        worker.transition("installed");
      }, 10);
    }
  };
  const window = {
    dispatchEvent(event) {
      events.push(event);
      return true;
    }
  };
  const navigator = {
    onLine: true,
    serviceWorker: {
      getRegistration: async () => registration
    }
  };
  class TestCustomEvent {
    constructor(type, options) {
      this.type = type;
      this.detail = options?.detail;
    }
  }
  function testSetTimeout(callback, delay) {
    const timer = setTimeout(callback, delay === 60000 ? 1000 : Math.min(delay, 10));
    if (typeof timer.unref === "function") timer.unref();
    return timer;
  }
  const update = new Function(
    "window",
    "navigator",
    "CustomEvent",
    "setTimeout",
    "clearTimeout",
    UPDATE_SOURCE + "\nreturn actualizarApp;"
  )(window, navigator, TestCustomEvent, testSetTimeout, clearTimeout);
  return {
    update,
    registration,
    events,
    button: { disabled: false, textContent: "Comprobar actualizaciones", isConnected: false }
  };
}

test("el comprobador espera un Service Worker que ya estaba instalándose y avisa al quedar listo", async () => {
  const harness = createHarness();

  assert.equal(await harness.update(harness.button), true);
  assert.equal(harness.registration.waiting?.state, "installed");
  assert.equal(harness.events.length, 1);
  assert.equal(harness.events[0].type, "bc:pwa-update-ready");
  assert.equal(harness.events[0].detail.registration, harness.registration);
  assert.equal(harness.button.disabled, false);
  assert.equal(harness.button.textContent, "Nueva versión lista");
});
