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

test("manual PWA updater preserves the last working shell and asks the new worker to update", () => {
  const start=auth.indexOf("async function actualizarApp(btn)");
  const end=auth.indexOf('safeInit("actualizar-app-login"',start);
  const handler=auth.slice(start,end);
  assert.match(handler,/if\(!navigator\.onLine\)/);
  assert.match(handler,/await registration\.update\(\)/);
  assert.match(handler,/bc:pwa-update-ready/);
  assert.doesNotMatch(handler,/\.unregister\(|caches\.delete|location\.replace/);
  assert.doesNotMatch(cacheUpdater,/\.unregister\(|caches\.delete|location\.replace/);
  assert.match(cacheUpdater,/return original\(btn\)/);
});
test("offline update and failed network update retain current cached app",async()=>{
  const source=auth.slice(auth.indexOf("async function actualizarApp(btn)"),auth.indexOf('safeInit("actualizar-app-login"'));
  let attempted=0,events=0;
  const navigator={onLine:false,serviceWorker:{getRegistration:async()=>({update:async()=>{attempted++;throw Error("offline")}})}};
  const window={dispatchEvent:()=>events++};
  const fn=new Function("navigator","window","setTimeout",source+";return actualizarApp;")(navigator,window,()=>0);
  assert.equal(await fn(null),false);assert.equal(attempted,0);
  navigator.onLine=true;assert.equal(await fn(null),false);assert.equal(attempted,1);assert.equal(events,0);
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

test("cache updater and release assets use fresh immutable version keys", () => {
  assert.match(app, /const VERSION="9\.5\.212"/);
  assert.match(app, /\["cache-update-fix\.js","1\.2"\]/);
  assert.match(serviceWorker, /BC_SW_VERSION = "9\.5\.212"/);
  assert.match(serviceWorker, /cache-update-fix\.js\?v=1\.2/);
  assert.match(index, /style\.css\?v=9\.5\.212/);
  assert.match(index, /app\.js\?v=9\.5\.212/);
});
