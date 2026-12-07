"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const NAV = fs.readFileSync(path.join(__dirname, "..", "public/js/navegacion.js"), "utf8");

function makeApp() {
  const dom = new JSDOM(`<!doctype html><html><body>
    <main id="app-shell" data-bc-permisos-cargados="1">
      <nav id="tabs">
        <button class="tab-btn active" data-tab="resumen" data-bc-permiso="1">Resumen</button>
        <button class="tab-btn" data-tab="reportes" data-bc-permiso="1">Reportes</button>
      </nav>
      <section id="tab-resumen" class="tab-panel visible"></section>
      <section id="tab-reportes" class="tab-panel"></section>
    </main>
    <script data-bc-m18></script>
  </body></html>`, { runScripts: "outside-only", url: "https://battlecruiser.test/" });
  dom.window.safeInit = (_name, initialize) => initialize();
  dom.window.eval(NAV);
  return dom;
}

function activeTab(window) {
  return window.document.querySelector(".tab-btn.active").getAttribute("data-tab");
}

function tick(window) {
  return new Promise(resolve => window.setTimeout(resolve, 20));
}

test("Android-style Back restores the prior in-app tab", async () => {
  const dom = makeApp();
  try {
    const win = dom.window;
    assert.equal(win.history.state.bcBattleCruiser, true);
    win.document.querySelector('[data-tab="reportes"]').click();
    assert.equal(activeTab(win), "reportes");
    assert.equal(win.history.state.tab, "reportes");

    win.history.back();
    await tick(win);
    assert.equal(activeTab(win), "resumen");
    assert.equal(win.history.state.tab, "resumen");
  } finally {
    dom.window.close();
  }
});

test("Back closes the top modal and keeps the current tab before navigating away", async () => {
  const dom = makeApp();
  try {
    const win = dom.window;
    let closeCount = 0;
    win.BCModalManager = { closeTopmost: () => { if (closeCount > 0) return false; closeCount += 1; return true; } };
    win.document.querySelector('[data-tab="reportes"]').click();
    win.history.back();
    await tick(win);

    assert.equal(closeCount, 1);
    assert.equal(activeTab(win), "reportes");
    assert.equal(win.history.state.tab, "reportes");

    win.history.back();
    await tick(win);
    assert.equal(activeTab(win), "resumen");
  } finally {
    dom.window.close();
  }
});


test("Back distinguishes Turnos and Jornada routes", async () => {
  const dom = makeApp();
  try {
    const win = dom.window;
    const tabs = win.document.getElementById("tabs");
    for (const tab of ["jornada", "turnos"]) {
      const button = win.document.createElement("button");
      button.className = "tab-btn";
      button.setAttribute("data-tab", tab);
      button.setAttribute("data-bc-permiso", "1");
      tabs.appendChild(button);
      const panel = win.document.createElement("section");
      panel.id = "tab-" + tab;
      panel.className = "tab-panel";
      win.document.body.appendChild(panel);
    }

    win.document.querySelector('[data-tab="jornada"]').click();
    win.document.querySelector('[data-tab="turnos"]').click();
    assert.equal(win.history.state.tab, "turnos");

    win.history.back();
    await tick(win);
    assert.equal(activeTab(win), "jornada");
    win.history.back();
    await tick(win);
    assert.equal(activeTab(win), "resumen");
  } finally {
    dom.window.close();
  }
});
