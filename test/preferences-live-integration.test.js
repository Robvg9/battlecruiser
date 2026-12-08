"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.join(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const UI_REVISION = read("public/js/ui-revision-2026-08.js");
const PREFERENCES = read("public/js/configuracion-ajustes-migrados-20260903.js");
const THEME = read("public/js/m27-5-theme-dark-reset.js");

const PREFS_KEY = "bc-ui-preferences-v2";

function fixture(t, saved = {}) {
  const dom = new JSDOM(
    '<!doctype html><html><head><meta name="theme-color" content="#0c1c18"></head>' +
      '<body><div id="app-shell"><section id="tab-preferencias"></section></div></body></html>',
    { url: "https://battlecruiser.test/", runScripts: "outside-only", pretendToBeVisual: true }
  );
  const { window } = dom;
  Object.defineProperty(window.document, "readyState", {
    configurable: true,
    value: "complete"
  });
  window.localStorage.setItem(PREFS_KEY, JSON.stringify(saved));

  const intervals = new Map();
  const clearedIntervals = [];
  let nextIntervalId = 1;
  window.setInterval = (callback, delay) => {
    const id = nextIntervalId++;
    intervals.set(id, { callback, delay: Number(delay) || 0 });
    return id;
  };
  window.clearInterval = (id) => {
    if (id != null) clearedIntervals.push(id);
    intervals.delete(id);
  };

  const runtimeHooks = { actualizarEstadoOffline: 0, syncTheme: 0 };
  window.actualizarEstadoOffline = () => { runtimeHooks.actualizarEstadoOffline += 1; };

  window.eval(THEME);
  const originalSyncTheme = window.__BC_syncTheme;
  window.__BC_syncTheme = function () {
    runtimeHooks.syncTheme += 1;
    return originalSyncTheme();
  };

  window.eval(UI_REVISION);
  window.eval(PREFERENCES);
  t.after(() => window.close());

  return {
    window,
    intervals,
    clearedIntervals,
    runtimeHooks,
    get preferences() {
      return JSON.parse(window.localStorage.getItem(PREFS_KEY) || "{}");
    }
  };
}


test("autoRefresh switches live without duplicate timers",(t)=>{
 const ctx=fixture(t,{autoRefresh:true});const w=ctx.window,el=w.document.getElementById("cfg-aj-auto-refresh");
 assert.equal(ctx.intervals.size,1);
 el.checked=false;el.dispatchEvent(new w.Event("change",{bubbles:true}));
 assert.equal(ctx.preferences.autoRefresh,false);assert.equal(ctx.intervals.size,0);
 el.checked=true;el.dispatchEvent(new w.Event("change",{bubbles:true}));
 assert.equal(ctx.intervals.size,1);assert.equal([...ctx.intervals.values()][0].delay,60000);
 w.dispatchEvent(new w.Event("bc:preferences-changed"));assert.equal(ctx.intervals.size,1);
});
test("autoRefresh can be enabled after starting disabled",(t)=>{
 const ctx=fixture(t,{autoRefresh:false});const w=ctx.window,el=w.document.getElementById("cfg-aj-auto-refresh");
 assert.equal(ctx.intervals.size,0);el.checked=true;el.dispatchEvent(new w.Event("change",{bubbles:true}));
 assert.equal(ctx.intervals.size,1);
});
test("same-tab theme applies to body, root and browser theme-color",(t)=>{
 const ctx=fixture(t,{appearance:"dark"});const d=ctx.window.document;
 d.querySelector('.cfg-aj-app[data-app="light"]').click();
 assert.equal(ctx.preferences.appearance,"light");assert.ok(d.body.classList.contains("bc-theme-light"));
 assert.equal(d.documentElement.getAttribute("data-bc-theme"),"light");assert.equal(d.documentElement.style.colorScheme,"light");
 assert.equal(d.querySelector('meta[name="theme-color"]').getAttribute("content"),"#eeeae1");
});
test("cross-tab preference changes reconcile timer and controls",(t)=>{
 const ctx=fixture(t,{autoRefresh:true});const w=ctx.window;
 w.localStorage.setItem(PREFS_KEY,JSON.stringify({autoRefresh:false,appearance:"light"}));
 w.dispatchEvent(new w.StorageEvent("storage",{key:PREFS_KEY}));
 assert.equal(ctx.intervals.size,0);assert.equal(w.document.getElementById("cfg-aj-auto-refresh").checked,false);
});
