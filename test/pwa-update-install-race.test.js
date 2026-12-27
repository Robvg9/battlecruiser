"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const AUTH = fs.readFileSync(path.join(__dirname, "..", "public", "js", "auth.js"), "utf8");
const START = AUTH.indexOf("function esperarServiceWorkerListo(registration, timeoutMs)");
const END = AUTH.indexOf("\nasync function actualizarApp(btn)", START);
assert.ok(START >= 0 && END > START,
  "auth.js debe exponer el helper que espera la instalación real del Service Worker");
const HELPER_SOURCE = AUTH.slice(START, END).trim();

function makeWorker() {
  const listeners = new Set();
  return {
    state: "installing",
    addEventListener(type, listener) {
      if (type === "statechange") listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === "statechange") listeners.delete(listener);
    },
    transition(state) {
      this.state = state;
      for (const listener of Array.from(listeners)) listener();
    }
  };
}

function createHarness() {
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
    finishInstall(state = "installed") {
      this.waiting = state === "installed" ? worker : null;
      this.installing = null;
      worker.transition(state);
    }
  };
  const wait = new Function(
    "registration", "setTimeout", "clearTimeout",
    HELPER_SOURCE + "\nreturn esperarServiceWorkerListo;"
  )(registration, setTimeout, clearTimeout);
  return { registration, worker, wait };
}

test("el comprobador espera al worker exacto que estaba instalándose y solo resuelve cuando queda en espera", async () => {
  const harness = createHarness();
  const pending = harness.wait(harness.registration, 1000);
  setTimeout(() => harness.registration.finishInstall("installed"), 10);

  const installed = await pending;
  assert.equal(installed, harness.worker);
  assert.equal(harness.registration.waiting, harness.worker);
  assert.equal(harness.worker.state, "installed");
});

test("la instalación reemplazada se informa como error y no como actualización lista", async () => {
  const harness = createHarness();
  const pending = harness.wait(harness.registration, 1000);
  setTimeout(() => harness.registration.finishInstall("redundant"), 10);

  await assert.rejects(pending, /rechazó la instalación/);
  assert.equal(harness.registration.waiting, null);
});

test("la espera termina si el worker se activa antes de que quede pendiente", async () => {
  const harness = createHarness();
  const pending = harness.wait(harness.registration, 1000);
  setTimeout(() => harness.registration.finishInstall("activated"), 10);

  assert.equal(await pending, null);
  assert.equal(harness.worker.state, "activated");
});