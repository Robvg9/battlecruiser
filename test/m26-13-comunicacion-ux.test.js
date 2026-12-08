"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const sourcePath = path.join(__dirname, "..", "public", "js", "m26-13-comunicacion-ux.js");

test("M26.13 keeps delayed wrapper retries but installs one pending-notice watchdog", () => {
  const source = fs.readFileSync(sourcePath, "utf8");
  const scheduled = [];
  const intervals = [];
  const listeners = new Map();
  const elements = new Map();
  let timerId = 0;

  const document = {
    readyState: "complete",
    head: {
      appendChild(element) {
        if (element.id) elements.set(element.id, element);
        return element;
      },
    },
    createElement(tagName) {
      return {
        tagName: String(tagName).toUpperCase(),
        id: "",
        textContent: "",
        style: {},
        setAttribute() {},
      };
    },
    getElementById(id) {
      return elements.get(id) || null;
    },
  };

  const context = {
    document,
    console: { log() {}, warn() {}, error() {} },
    setTimeout(callback, delay) {
      const timer = { id: ++timerId, callback, delay };
      scheduled.push(timer);
      return timer.id;
    },
    setInterval(callback, delay) {
      const timer = { id: ++timerId, callback, delay };
      intervals.push(timer);
      return timer.id;
    },
    clearInterval(id) {
      const timer = intervals.find((item) => item.id === id);
      if (timer) timer.cleared = true;
    },
    addEventListener(type, callback) {
      const current = listeners.get(type) || [];
      if (!current.includes(callback)) current.push(callback);
      listeners.set(type, current);
    },
  };
  context.window = context;

  vm.runInNewContext(source, context, { filename: "m26-13-comunicacion-ux.js" });
  const scheduledAfterFirstEvaluation = scheduled.length;
  vm.runInNewContext(source, context, { filename: "m26-13-comunicacion-ux.js" });
  assert.equal(scheduled.length, scheduledAfterFirstEvaluation,
    "the module-level guard must suppress duplicate evaluation and timer installation");

  const delayedBoots = scheduled
    .filter((timer) => timer.delay === 250 || timer.delay === 900)
    .sort((a, b) => a.delay - b.delay);
  assert.deepEqual(delayedBoots.map((timer) => timer.delay), [250, 900]);

  // First boot starts the watchdog before every late-bound helper exists.
  delayedBoots[0].callback();
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].delay, 2000);

  // The second boot must still retry wrappers after a dependency appears,
  // without creating another copy of the periodic watchdog.
  context.setMsg = function setMsg() {};
  delayedBoots[1].callback();

  assert.equal(context.setMsg.__bcM2613, true);
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].cleared, undefined);
  assert.equal((listeners.get("online") || []).length, 1);
});

test("M26.13 source, app loader and Service Worker cache version stay aligned", () => {
  const root = path.join(__dirname, "..");
  const source = fs.readFileSync(path.join(root, "public", "js", "m26-13-comunicacion-ux.js"), "utf8");
  const app = fs.readFileSync(path.join(root, "public", "app.js"), "utf8");
  const serviceWorker = fs.readFileSync(path.join(root, "public", "service-worker.js"), "utf8");

  const sourceVersion = source.match(/^\/\/ v([^\s]+) — pending-notice watchdog idempotent$/m)?.[1];
  const appVersion = app.match(/\["m26-13-comunicacion-ux\.js","([^"]+)"\]/)?.[1];
  const precacheVersion = serviceWorker.match(/["']\.\/js\/m26-13-comunicacion-ux\.js\?v=([^"']+)["']/)?.[1];

  assert.ok(sourceVersion, "M26.13 source must declare its cache version");
  assert.ok(appVersion, "app.js must declare one M26.13 registry version");
  assert.ok(precacheVersion, "Service Worker must precache the exact M26.13 version");
  assert.equal(appVersion, sourceVersion);
  assert.equal(precacheVersion, sourceVersion);
});
