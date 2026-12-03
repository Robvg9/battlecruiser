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
