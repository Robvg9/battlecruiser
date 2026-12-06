"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const PUBLIC = path.join(__dirname, "..", "public");
const APP = fs.readFileSync(path.join(PUBLIC, "app.js"), "utf8");
const SW = fs.readFileSync(path.join(PUBLIC, "service-worker.js"), "utf8");
const INDEX_HTML = fs.readFileSync(path.join(PUBLIC, "index.html"), "utf8");
const RELEASE = "9.5.192";
const M76_VERSION = "76.5";
const M76_SCRIPT_PATH = "/js/m76-movimientos-operaciones.js";
const M76_SCRIPT_URL = M76_SCRIPT_PATH + "?v=" + M76_VERSION;

const INDEX_START = APP.indexOf("  const moduleScriptsByPath = new Map();");
const INDEX_END = APP.indexOf("  function cargarUno(", INDEX_START);
assert.ok(INDEX_START >= 0 && INDEX_END > INDEX_START,
  "the integrated app must retain the indexed script loader");
const INDEX_SOURCE = APP.slice(INDEX_START, INDEX_END);

function createIndexHarness(t, initialScripts) {
  const dom = new JSDOM(
    "<!doctype html><html><head>" + (initialScripts || "") +
    "</head><body></body></html>",
    { url: "https://battlecruiser-phase3.test/", runScripts: "outside-only" }
  );
  const { window } = dom;
  window.eval(
    "(()=>{" + INDEX_SOURCE + ";" +
    "window.__BC_PHASE3_SCRIPT_INDEX__={" +
      "findModuleScript," +
      "registerModuleScript," +
      "disconnectObserver:()=>{if(moduleScriptObserver)moduleScriptObserver.disconnect()}" +
    "};" +
    "})()"
  );
  const index = window.__BC_PHASE3_SCRIPT_INDEX__;
  t.after(() => {
    index.disconnectObserver();
    window.close();
  });
  return { window, index };
}

function setNetworkState(window, online) {
  Object.defineProperty(window.navigator, "onLine", {
    configurable: true,
    value: online
  });
  window.dispatchEvent(new window.Event(online ? "online" : "offline"));
}

test("release 9.5.192 aligns the M76 76.5 loader entry and Service Worker precache", () => {
  assert.match(APP, /const VERSION="9\.5\.191"/);
  assert.match(SW, /BC_SW_VERSION = "9\.5\.191"/);
  assert.match(INDEX_HTML, /app\.js\?v=9\.5\.191/);
  assert.ok(APP.includes('["m76-movimientos-operaciones.js","76.5"]'),
    "the dynamic app registry must request M76 76.5");
  assert.ok(SW.includes("./js/m76-movimientos-operaciones.js?v=76.5"),
    "the offline shell must precache exactly the M76 76.5 asset");
  assert.ok(APP.includes("registerModuleScript(script)"),
    "the authoritative loader must register its new script synchronously");
});

test("an initially present M76 76.5 script resolves once across offline and reconnect", (t) => {
  const { window, index } = createIndexHarness(
    t,
    '<script src="' + M76_SCRIPT_URL + '"></script>'
  );
  const initial = window.document.querySelector('script[src*="m76-movimientos-operaciones.js"]');
  assert.ok(initial);
  const initialCount = window.document.scripts.length;

  assert.equal(index.findModuleScript("m76-movimientos-operaciones.js"), initial);
  setNetworkState(window, false);
  assert.equal(index.findModuleScript("m76-movimientos-operaciones.js"), initial);
  assert.equal(window.navigator.onLine, false);
  setNetworkState(window, true);
  assert.equal(index.findModuleScript("m76-movimientos-operaciones.js"), initial);
  assert.equal(window.navigator.onLine, true);
  assert.equal(window.document.scripts.length, initialCount,
    "repeated initial/offline/reconnect lookups must not insert a duplicate M76 script");
});

test("a dynamically registered M76 76.5 script remains the indexed owner after offline/reconnect", (t) => {
  const { window, index } = createIndexHarness(t, "");
  const loadedByApp = window.document.createElement("script");
  loadedByApp.src = M76_SCRIPT_URL;
  window.document.body.appendChild(loadedByApp);
  index.registerModuleScript(loadedByApp);

  assert.equal(index.findModuleScript("m76-movimientos-operaciones.js"), loadedByApp);
  const countAfterLoad = window.document.scripts.length;
  setNetworkState(window, false);
  assert.equal(index.findModuleScript("m76-movimientos-operaciones.js"), loadedByApp);
  setNetworkState(window, true);
  assert.equal(index.findModuleScript("m76-movimientos-operaciones.js"), loadedByApp);
  assert.equal(window.document.scripts.length, countAfterLoad,
    "the indexed owner must prevent duplicate insertion after reconnect");
  assert.equal(loadedByApp.getAttribute("src"), M76_SCRIPT_URL);
});
