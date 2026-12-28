"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const index = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
const match = index.match(/<script>\s*([\s\S]*?)<\/script>/);
assert.ok(match, "the document must contain its pre-auth boot guard");
const bootSource = match[1];

function createBootContext(origin) {
  origin = origin || "https://fix-dashboard-owner-console-20261228-battlecruiser.robvg9.workers.dev";
  const classes = new Set();
  const attributes = new Set(["aria-busy"]);
  const scheduled = new Map();
  const listeners = Object.create(null);
  const retryListeners = Object.create(null);
  let nextTimer = 1;
  let reloads = 0;
  let assignedUrl = null;
  const root = {
    classList: {
      add(value) { classes.add(value); },
      remove(value) { classes.delete(value); },
      contains(value) { return classes.has(value); }
    }
  };
  const form = {
    removeAttribute(name) { attributes.delete(name); },
    hasAttribute(name) { return attributes.has(name); }
  };
  const error = { textContent: "", hidden: true, dataset: {} };
  const retry = {
    textContent: "Recargar vista previa",
    hidden: true,
    dataset: {},
    addEventListener(name, callback) { retryListeners[name] = callback; }
  };
  const document = {
    documentElement: root,
    getElementById(id) {
      if (id === "login-form") return form;
      if (id === "login-error") return error;
      if (id === "bc-boot-retry") return retry;
      return null;
    }
  };
  const window = {
    location: {
      href: origin + "/",
      origin,
      assign(value) { assignedUrl = value; },
      reload() { reloads += 1; }
    },
    setTimeout(callback, delay) {
      const id = nextTimer++;
      scheduled.set(id, { callback, delay, cleared: false });
      return id;
    },
    clearTimeout(id) {
      const timer = scheduled.get(id);
      if (timer) timer.cleared = true;
    },
    addEventListener(name, callback) {
      (listeners[name] || (listeners[name] = [])).push(callback);
    }
  };
  vm.runInNewContext(bootSource, { window, document, URL, console });
  return {
    window, document, root, form, error, retry, attributes, classes, scheduled, listeners, retryListeners,
    get reloads() { return reloads; },
    get assignedUrl() { return assignedUrl; }
  };
}

test("initial preview splash exits after a bounded timeout and offers a reload", () => {
  const context = createBootContext();
  assert.equal(context.classes.has("bc-auth-booting"), true);
  assert.equal(context.attributes.has("aria-busy"), true);
  assert.equal(context.scheduled.size, 1);
  const timer = [...context.scheduled.values()][0];
  assert.equal(timer.delay, 20000);

  context.listeners.error[0]({
    target: {
      tagName: "SCRIPT",
      src: "https://preview.example/js/core.js?v=1"
    }
  });
  timer.callback();

  assert.equal(context.classes.has("bc-auth-booting"), false);
  assert.equal(context.attributes.has("aria-busy"), false);
  assert.equal(context.error.hidden, false);
  assert.match(context.error.textContent, /js\/core\.js/);
  assert.equal(context.retry.hidden, false);
  assert.equal(typeof context.retryListeners.click, "function");
  context.retryListeners.click();
  assert.equal(context.assignedUrl, "https://fix-dashboard-owner-console-20261228-battlecruiser.robvg9.workers.dev/__bc_preview/start");
  assert.equal(context.reloads, 0);
});

test("production recovery uses a normal reload and does not link to preview infrastructure", () => {
  const context = createBootContext("https://battlecruiser.robvg9.workers.dev");
  const timer = [...context.scheduled.values()][0];
  timer.callback();
  assert.match(context.error.textContent, /BattleCruiser no terminó de iniciar/);
  assert.equal(context.retry.textContent, "Reintentar inicio");
  context.retryListeners.click();
  assert.equal(context.reloads, 1);
  assert.equal(context.assignedUrl, null);
});

test("successful authentication clears the document watchdog without showing a failure", () => {
  const context = createBootContext();
  context.window.__BC_CLEAR_BOOT_FAILSAFE__();

  const timer = [...context.scheduled.values()][0];
  assert.equal(timer.cleared, true);
  assert.equal(context.classes.has("bc-auth-booting"), false);
  assert.equal(context.attributes.has("aria-busy"), false);
  assert.equal(context.error.hidden, true);
  assert.equal(context.retry.hidden, true);
  assert.equal(context.error.textContent, "");
});
