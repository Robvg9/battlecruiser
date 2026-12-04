"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const SOURCE = fs.readFileSync(
  path.join(__dirname, "..", "public", "js", "sync-race-fix.js"),
  "utf8"
);

function createHarness(t, original) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://battlecruiser-sync-race.test/",
    runScripts: "outside-only"
  });
  const { window } = dom;
  if (original) window.sincronizarCola = original;
  window.eval(SOURCE);
  t.after(() => window.close());
  return window;
}

async function flushMicrotasks() {
  for (let index = 0; index < 24; index += 1) await Promise.resolve();
}

test("sync-race wrapper serializes concurrent manual and automatic queue requests", async (t) => {
  const starts = [];
  const completions = [];
  let active = 0;
  let maxActive = 0;

  const original = function () {
    const id = starts.length + 1;
    starts.push(id);
    active += 1;
    maxActive = Math.max(maxActive, active);
    return new Promise((resolve, reject) => {
      completions.push({
        resolve(value) {
          active -= 1;
          resolve(value);
        },
        reject(error) {
          active -= 1;
          reject(error);
        }
      });
    });
  };

  const window = createHarness(t, original);
  const wrapped = window.sincronizarCola;
  assert.notStrictEqual(wrapped, original);
  assert.strictEqual(wrapped.__bcSyncRaceOriginal, original);
  assert.equal(window.__BC_SYNC_RACE_FIX__, true);

  const first = wrapped();
  const second = wrapped();
  const third = wrapped();
  await flushMicrotasks();

  assert.deepEqual(starts, [1],
    "only the first queue execution may enter while its promise is unresolved");
  assert.equal(active, 1);
  assert.equal(maxActive, 1);

  completions[0].resolve("first");
  assert.equal(await first, "first");
  await flushMicrotasks();
  assert.deepEqual(starts, [1, 2],
    "the second request starts only after the first one settles");

  completions[1].resolve("second");
  assert.equal(await second, "second");
  await flushMicrotasks();
  assert.deepEqual(starts, [1, 2, 3],
    "the third request starts only after the second one settles");

  completions[2].resolve("third");
  assert.equal(await third, "third");
  assert.equal(active, 0);
  assert.equal(maxActive, 1,
    "manual and automatic requests never execute the underlying queue concurrently");
});

test("a rejected queue pass does not poison later serialized requests", async (t) => {
  let calls = 0;
  const original = async function () {
    calls += 1;
    if (calls === 1) throw new Error("first queue pass failed");
    return "second queue pass completed";
  };
  const window = createHarness(t, original);

  const first = window.sincronizarCola();
  const second = window.sincronizarCola();

  await assert.rejects(first, /first queue pass failed/);
  assert.equal(await second, "second queue pass completed");
  assert.equal(calls, 2,
    "the serialization tail recovers after a rejection and still invokes the next pass");
});

test("sync-race fix is idempotent and does not wrap its own wrapper again", (t) => {
  const original = async () => true;
  const window = createHarness(t, original);
  const wrapped = window.sincronizarCola;
  const originalReference = wrapped.__bcSyncRaceOriginal;

  window.eval(SOURCE);

  assert.strictEqual(window.sincronizarCola, wrapped);
  assert.strictEqual(window.sincronizarCola.__bcSyncRaceOriginal, originalReference);
  assert.equal(window.__BC_SYNC_RACE_FIX__, true);
});

test("sync-race fix leaves the queue untouched when no original owner exists", (t) => {
  const window = createHarness(t, null);
  assert.equal(window.sincronizarCola, undefined);
  assert.equal(window.__BC_SYNC_RACE_FIX__, undefined);
});
