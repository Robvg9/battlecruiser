"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const read = (relative) => fs.readFileSync(relative, "utf8");
const auth = read("public/js/auth.js");
const cacheUpdater = read("public/js/cache-update-fix.js");
const app = read("public/app.js");
const serviceWorker = read("public/service-worker.js");
const index = read("public/index.html");

const updaterStart = auth.indexOf("function compararVersionesPWA(");
const updaterEnd = auth.indexOf('safeInit("actualizar-app-login"', updaterStart);
const updater = auth.slice(updaterStart, updaterEnd);

test("el actualizador compara la versión publicada con el worker activo y el documento", () => {
  assert.match(updater, /await leerVersionPublicada\(scriptURL\)/);
  assert.match(updater, /await navigator\.serviceWorker\.register\(releaseURL\.href/);
  assert.match(updater, /var activeVersion = registration\.active/);
  assert.match(updater, /var waitingVersion = waiting/);
  assert.match(updater, /state === "current"/);
  assert.match(updater, /state === "update-installation-failed"/);
  assert.doesNotMatch(updater, /status\("Ya tienes la versión más reciente"\)/);
  assert.doesNotMatch(updater, /\.unregister\(|caches\.delete|location\.replace/);
  assert.doesNotMatch(cacheUpdater, /\.unregister\(|caches\.delete|location\.replace/);
  assert.match(cacheUpdater, /return original\(btn\)/);
});

test("offline and failed server probes preserve the current local app and caches", async () => {
  let attempted = 0;
  let registrations = 0;
  const registration = {
    scope: "https://battlecruiser.test/",
    active: { scriptURL: "https://battlecruiser.test/service-worker.js" },
    waiting: null,
    installing: null,
    update: async () => { registrations += 1; },
    addEventListener() {},
    removeEventListener() {}
  };
  const navigator = {
    onLine: false,
    serviceWorker: {
      getRegistration: async () => registration,
      register: async () => { registrations += 1; return registration; }
    }
  };
  const window = { location: { href: "https://battlecruiser.test/", origin: "https://battlecruiser.test" }, __BC_VERSION__: "9.5.265" };
  const failedFetch = async () => { attempted += 1; throw new Error("network unavailable"); };
  const fn = new Function("navigator", "window", "fetch", "setTimeout", updater + ";return actualizarApp;")(
    navigator, window, failedFetch, () => 0
  );

  assert.equal(await fn(null), false);
  assert.equal(attempted, 0);
  assert.equal(registrations, 0);

  navigator.onLine = true;
  assert.equal(await fn(null), false);
  assert.equal(attempted, 1);
  assert.equal(registrations, 0);
});

test("an active old Service Worker cannot prune caches while a new worker is waiting", () => {
  const start = serviceWorker.indexOf('if (event.data.type === "PRUNE_OLD_RELEASES"');
  assert.notEqual(start, -1, "release cache pruning handler must exist");
  const end = serviceWorker.indexOf("\n    }));", start);
  assert.ok(end > start, "release cache pruning handler must have a closing boundary");
  const pruneHandler = serviceWorker.slice(start, end);
  assert.match(
    pruneHandler,
    /self\.registration\s*&&\s*\(self\.registration\.installing\s*\|\|\s*self\.registration\.waiting\)/,
    "the old active worker must defer cleanup while a new worker is waiting"
  );
  assert.ok(
    pruneHandler.indexOf("self.registration.waiting") < pruneHandler.indexOf("self.clients.matchAll"),
    "the waiting-worker guard must run before any cache pruning"
  );
});

test("release assets use fresh immutable version keys", () => {
  assert.match(app, /const VERSION="9\.5\.268"/);
  assert.match(app, /\["cache-update-fix\.js","1\.2"\]/);
  assert.match(serviceWorker, /BC_SW_VERSION = "9\.5\.268"/);
  assert.match(serviceWorker, /cache-update-fix\.js\?v=1\.2/);
  assert.match(index, /style\.css\?v=9\.5\.268/);
  assert.match(index, /app\.js\?v=9\.5\.268/);
  assert.match(index, /auth\.js\?v=9\.5\.267-update-version-gate/);
});