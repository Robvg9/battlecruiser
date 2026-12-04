"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const APP = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
const INDEX_START = APP.indexOf("  const moduleScriptsByPath = new Map();");
const INDEX_END = APP.indexOf("  function cargarUno(", INDEX_START);
assert.ok(INDEX_START >= 0 && INDEX_END > INDEX_START,
  "app.js must expose the indexed script lookup before cargarUno");
const INDEX_SOURCE = APP.slice(INDEX_START, INDEX_END);

function createHarness(t) {
  const dom = new JSDOM(
    "<!doctype html><html><head>" +
      '<script src="/js/preexisting.js?v=1"></script>' +
      '<script src="https://cdn.example.test/js/external-only.js?v=1"></script>' +
    "</head><body></body></html>",
    { url: "https://battlecruiser-index.test/", runScripts: "outside-only" }
  );
  const { window } = dom;
  window.eval(
    "(()=>{" + INDEX_SOURCE + ";" +
    "window.__BC_SCRIPT_INDEX_TEST__={" +
      "findModuleScript," +
      "registerModuleScript," +
      "refreshModuleScriptIndex," +
      "getIndexedCount:()=>indexedDocumentScriptCount," +
      "getSize:()=>moduleScriptsByPath.size," +
      "disconnectObserver:()=>{if(moduleScriptObserver)moduleScriptObserver.disconnect()}" +
    "};" +
    "})()"
  );
  const index = window.__BC_SCRIPT_INDEX_TEST__;
  t.after(() => {
    index.disconnectObserver();
    window.close();
  });
  return { window, index };
}

test("the initial script index matches same-origin exact path independent of query version", (t) => {
  const { window, index } = createHarness(t);
  const existing = window.document.querySelector('script[src^="/js/preexisting.js"]');
  assert.ok(existing);
  assert.equal(index.findModuleScript("preexisting.js"), existing);
  assert.equal(index.findModuleScript("external-only.js"), null,
    "a cross-origin script with the same pathname must not satisfy the module lookup");
  assert.equal(index.getIndexedCount(), window.document.scripts.length);
});

test("the index reconciles a later script insertion only when the document script collection changes", (t) => {
  const { window, index } = createHarness(t);
  const dynamic = window.document.createElement("script");
  dynamic.src = "/js/late-module.js?v=2";
  window.document.head.appendChild(dynamic);

  assert.equal(index.findModuleScript("late-module.js"), dynamic,
    "a same-origin script inserted after initial indexing must be discovered");
  assert.equal(index.getIndexedCount(), window.document.scripts.length);
});

test("scripts inserted by the authoritative app loader are registered immediately", (t) => {
  const { window, index } = createHarness(t);
  const owned = window.document.createElement("script");
  owned.src = "/js/owned-module.js?v=3";
  window.document.body.appendChild(owned);
  index.registerModuleScript(owned);

  assert.equal(index.findModuleScript("owned-module.js"), owned);
  assert.equal(index.getIndexedCount(), window.document.scripts.length,
    "registerModuleScript must keep the cached collection count coherent");
});

test("a new same-origin script is found when an unrelated script is replaced with no collection-count change", (t) => {
  const { window, index } = createHarness(t);
  const existing = window.document.querySelector('script[src^="/js/preexisting.js"]');
  const unrelated = window.document.querySelector('script[src^="https://cdn.example.test/"]');
  const late = window.document.createElement("script");
  late.src = "/js/same-count-late-module.js?v=4";

  unrelated.remove();
  window.document.head.appendChild(late);
  assert.equal(window.document.scripts.length, index.getIndexedCount(),
    "the fixture deliberately preserves the live script collection count");

  assert.equal(index.findModuleScript("same-count-late-module.js"), late,
    "pending MutationObserver records must reconcile unknown additions synchronously");
  assert.equal(index.findModuleScript("preexisting.js"), existing,
    "unaffected indexed paths remain available after reconciliation");
});

test("a disconnected cached script is reconciled even when another script keeps the count unchanged", (t) => {
  const { window, index } = createHarness(t);
  const original = window.document.querySelector('script[src^="/js/preexisting.js"]');
  const replacement = window.document.createElement("script");
  replacement.src = "/js/preexisting.js?v=2";

  original.remove();
  window.document.head.appendChild(replacement);
  assert.equal(window.document.scripts.length, index.getIndexedCount(),
    "the fixture deliberately keeps the script count unchanged");

  assert.equal(index.findModuleScript("preexisting.js"), replacement,
    "a disconnected cached node must trigger a full reconciliation");
});


test("a script src mutation removes the stale pathname and publishes the new path", (t) => {
  const { window, index } = createHarness(t);
  const existing = window.document.querySelector('script[src^="/js/preexisting.js"]');
  existing.setAttribute("src", "/js/renamed-module.js?v=5");

  assert.equal(index.findModuleScript("renamed-module.js"), existing,
    "a direct lookup of the new path must reconcile the script src mutation");
  assert.equal(index.findModuleScript("preexisting.js"), null,
    "the old pathname must stop resolving after the same src mutation");
});

test("a script inside a newly inserted direct host node is included in the index", (t) => {
  const { window, index } = createHarness(t);
  const host = window.document.createElement("div");
  host.innerHTML = '<script src="/js/nested-host-module.js?v=6"></script>';
  const nested = host.querySelector("script");
  window.document.body.appendChild(host);

  assert.equal(index.findModuleScript("nested-host-module.js"), nested,
    "a direct host mutation containing a script must refresh the index");
  assert.equal(index.getIndexedCount(), window.document.scripts.length);
});
