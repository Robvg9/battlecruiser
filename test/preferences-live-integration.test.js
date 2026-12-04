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
    clearedIntervals.push(id);
    intervals.delete(id);
  };

  const runtimeHooks = { actualizarEstadoOffline: 0, sincronizarCola: 0, syncTheme: 0 };
  window.actualizarEstadoOffline = () => { runtimeHooks.actualizarEstadoOffline += 1; };
  window.sincronizarCola = () => { runtimeHooks.sincronizarCola += 1; };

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

test("Preferencias: desactivar autoRefresh en el panel migrado no detiene el timer privado de UI revision", (t) => {
  const ctx = fixture(t, { autoRefresh: true, appearance: "dark" });
  const { window } = ctx;
  const toggle = window.document.getElementById("cfg-aj-auto-refresh");

  assert.ok(toggle, "el panel nuevo monta el control Actualización automática");
  assert.equal(toggle.checked, true);
  assert.equal(ctx.intervals.size, 1, "ui-revision inicia su timer de 60 segundos al arrancar");
  assert.equal([...ctx.intervals.values()][0].delay, 60000);

  toggle.checked = false;
  toggle.dispatchEvent(new window.Event("change", { bubbles: true }));

  assert.equal(ctx.preferences.autoRefresh, false,
    "la preferencia nueva sí se persiste en localStorage");
  assert.equal(ctx.intervals.size, 1,
    "el timer que mantiene prefs privado en ui-revision sigue activo en esta misma sesión");
  assert.deepEqual(ctx.clearedIntervals, [],
    "el panel migrado no invoca clearInterval/startAutoRefresh del módulo antiguo");
});

test("Preferencias: activar autoRefresh después de arrancar desactivado no crea el timer hasta recargar", (t) => {
  const ctx = fixture(t, { autoRefresh: false, appearance: "dark" });
  const { window } = ctx;
  const toggle = window.document.getElementById("cfg-aj-auto-refresh");

  assert.ok(toggle);
  assert.equal(toggle.checked, false);
  assert.equal(ctx.intervals.size, 0, "UI revision respeta el false leído durante su boot");

  toggle.checked = true;
  toggle.dispatchEvent(new window.Event("change", { bubbles: true }));

  assert.equal(ctx.preferences.autoRefresh, true,
    "el panel migrado guarda el nuevo valor");
  assert.equal(ctx.intervals.size, 0,
    "no crea el timer porque no actualiza el estado privado ni llama startAutoRefresh");
});

test("Preferencias: los switches de sync guardan flags pero el panel no invoca los hooks legacy disponibles", (t) => {
  const ctx = fixture(t, { autoRefresh: false, syncAuto: true, syncOnOpen: true, syncWifiOnly: false });
  const { window } = ctx;
  const syncAuto = window.document.getElementById("cfg-aj-sync-auto");
  const syncOpen = window.document.getElementById("cfg-aj-sync-open");
  const syncWifi = window.document.getElementById("cfg-aj-sync-wifi");
  assert.ok(syncAuto && syncOpen && syncWifi);

  syncAuto.checked = false;
  syncAuto.dispatchEvent(new window.Event("change", { bubbles: true }));
  syncOpen.checked = false;
  syncOpen.dispatchEvent(new window.Event("change", { bubbles: true }));
  syncWifi.checked = true;
  syncWifi.dispatchEvent(new window.Event("change", { bubbles: true }));

  assert.deepEqual({
    syncAuto: ctx.preferences.syncAuto,
    syncOnOpen: ctx.preferences.syncOnOpen,
    syncWifiOnly: ctx.preferences.syncWifiOnly
  }, { syncAuto: false, syncOnOpen: false, syncWifiOnly: true });

  assert.deepEqual(ctx.runtimeHooks, {
    actualizarEstadoOffline: 0,
    sincronizarCola: 0,
    syncTheme: 0
  }, "la pantalla guarda los flags, pero no llama a los hooks instalados en el runtime");
});

test("Preferencias: cambiar tema en la misma pestaña solo actualiza body; el evento storage sincroniza root y meta", (t) => {
  const ctx = fixture(t, { appearance: "dark" });
  const { window } = ctx;
  const document = window.document;
  const light = document.querySelector('.cfg-aj-app[data-app="light"]');
  assert.ok(light, "el panel de Preferencias monta el botón Modo claro");

  assert.equal(document.documentElement.getAttribute("data-bc-theme"), "dark");
  assert.equal(document.documentElement.style.colorScheme, "dark");
  assert.equal(document.querySelector('meta[name="theme-color"]').getAttribute("content"), "#0c1c18");

  light.click();

  assert.equal(ctx.preferences.appearance, "light");
  assert.ok(document.body.classList.contains("bc-theme-light"),
    "el panel migrado cambia la clase del body en la misma pestaña");
  assert.equal(document.documentElement.getAttribute("data-bc-theme"), "dark",
    "la raíz mantiene el valor anterior porque el panel no llama __BC_syncTheme");
  assert.equal(document.documentElement.style.colorScheme, "dark");
  assert.equal(document.querySelector('meta[name="theme-color"]').getAttribute("content"), "#0c1c18");
  assert.equal(ctx.runtimeHooks.syncTheme, 0);

  window.dispatchEvent(new window.StorageEvent("storage", {
    key: PREFS_KEY,
    oldValue: JSON.stringify({ appearance: "dark" }),
    newValue: JSON.stringify({ appearance: "light" }),
    storageArea: window.localStorage,
    url: window.location.href
  }));

  assert.equal(document.documentElement.getAttribute("data-bc-theme"), "light",
    "M27.5 sincroniza la raíz cuando recibe storage");
  assert.equal(document.documentElement.style.colorScheme, "light");
  assert.equal(document.querySelector('meta[name="theme-color"]').getAttribute("content"), "#eeeae1");
  assert.ok(document.body.classList.contains("bc-theme-light"));
  assert.equal(ctx.runtimeHooks.syncTheme, 0,
    "el listener interno de M27.5 ejecuta su propio sincronizador; no es llamado por el panel");
});

test("Preferencias: modo compacto sigue aplicándose en vivo y no forma parte de esta regresión", (t) => {
  const ctx = fixture(t, { compacto: false, autoRefresh: false });
  const { window } = ctx;
  const toggle = window.document.getElementById("cfg-aj-compact");
  assert.ok(toggle);
  assert.equal(window.document.body.classList.contains("bc-compact"), false);

  toggle.checked = true;
  toggle.dispatchEvent(new window.Event("change", { bubbles: true }));

  assert.equal(ctx.preferences.compacto, true);
  assert.equal(window.document.body.classList.contains("bc-compact"), true,
    "el modo compacto sí aplica su cambio en la misma sesión");
});
