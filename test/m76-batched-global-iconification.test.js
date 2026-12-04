"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const M76 = fs.readFileSync(path.join(__dirname, "..", "public", "js", "m76-movimientos-operaciones.js"), "utf8");
const APP_JS = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
const SERVICE_WORKER = fs.readFileSync(path.join(__dirname, "..", "public", "service-worker.js"), "utf8");

function createFixture(t) {
  const html = `<!doctype html><html><head></head><body>
    <header>
      <button id="mi-cuenta-btn">Mi Cuenta</button>
      <button id="logout-btn">Cerrar sesión</button>
    </header>
    <section id="tab-turnos"><button id="turnos-refrescar-btn">Actualizar</button></section>
    <section id="tab-movimientos">
      <button id="mov-refrescar-btn">Generar</button>
      <button id="mov-limpiar-btn">Limpiar</button>
      <div id="mov-detalle"></div>
    </section>
    <section id="tab-auditoria"><button id="aud-limpiar-btn">Limpiar</button></section>
    <section id="tab-comunicacion"><button id="com-volver-btn">Volver</button></section>
    <button id="exact-save-outside">Guardar</button>
  </body></html>`;
  const dom = new JSDOM(html, { url: "https://battlecruiser.test/", runScripts: "outside-only" });
  const { window } = dom;
  Object.defineProperty(window.document, "readyState", { configurable: true, value: "complete" });

  const observers = [];
  const documentQueries = [];
  const elementQueries = [];
  const timeouts = [];
  class CapturingMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.targets = [];
      observers.push(this);
    }
    observe(target, options) { this.targets.push({ target, options }); }
    disconnect() { this.disconnected = true; }
    takeRecords() { return []; }
  }
  Object.defineProperty(window, "MutationObserver", { configurable: true, value: CapturingMutationObserver });
  const originalDocumentQsa = window.Document.prototype.querySelectorAll;
  window.Document.prototype.querySelectorAll = function (selector) {
    documentQueries.push({ root: this, selector });
    return originalDocumentQsa.call(this, selector);
  };
  const originalElementQsa = window.Element.prototype.querySelectorAll;
  window.Element.prototype.querySelectorAll = function (selector) {
    elementQueries.push({ root: this, selector });
    return originalElementQsa.call(this, selector);
  };
  window.setTimeout = (callback, delay) => { timeouts.push({ callback, delay }); return timeouts.length; };
  window.renderMovimientos = function () {};
  window.eval(M76);
  t.after(() => window.close());
  return { window, observers, documentQueries, elementQueries, timeouts };
}

test("M76 consolida las acciones fijas en una consulta y deja cabecera a app.js", (t) => {
  const { window, documentQueries } = createFixture(t);
  const document = window.document;
  const fixedSelectors = documentQueries.filter(x =>
    x.selector.includes("#turnos-refrescar-btn") ||
    x.selector.includes("#mov-refrescar-btn") ||
    x.selector.includes("#com-volver-btn")
  );
  assert.equal(fixedSelectors.length, 1,
    "los siete botones fijos se buscan con una sola consulta combinada");
  assert.equal((fixedSelectors[0].selector.match(/#[a-z0-9-]+/g) || []).length, 7);
  assert.ok(!fixedSelectors[0].selector.includes("#logout-btn"));
  assert.ok(!fixedSelectors[0].selector.includes("#mi-cuenta-btn"));

  for (const id of [
    "turnos-refrescar-btn", "mov-refrescar-btn", "mov-limpiar-btn",
    "aud-limpiar-btn", "com-volver-btn"
  ]) {
    const button = document.getElementById(id);
    assert.equal(button.dataset.bcIconified, "1", id + " remains iconified by M76");
    assert.equal(button.querySelectorAll("svg").length, 1);
  }
  for (const id of ["logout-btn", "mi-cuenta-btn"]) {
    const button = document.getElementById(id);
    assert.equal(button.dataset.bcIconified, undefined,
      "M76 must not compete with the app.js header owner");
    assert.equal(button.querySelector("svg"), null);
  }

  const generic = document.getElementById("exact-save-outside");
  assert.equal(generic.dataset.bcIconified, "1",
    "generic exact-action affordances outside Movements remain supported");
  assert.equal(generic.getAttribute("aria-label"), "Guardar");
  assert.match(APP_JS, /normalizarAccionesHeader\(\)/,
    "app.js remains the fixed header icon owner");
});

test("M76 deduplica padres por callback de MutationObserver conservando cobertura cross-tab", (t) => {
  const { window, observers, elementQueries } = createFixture(t);
  const document = window.document;
  const observer = observers[0];
  assert.equal(observer.targets.length, 1);
  assert.equal(observer.targets[0].target, document.body);
  assert.equal(observer.targets[0].options.childList, true);
  assert.equal(observer.targets[0].options.subtree, true);

  const tab = document.getElementById("tab-movimientos");
  const parent = document.createElement("div");
  const refresh = document.createElement("button");
  refresh.id = "mov-retry-btn";
  refresh.textContent = "Reintentar";
  const clear = document.createElement("button");
  clear.id = "mov-empty-clear";
  clear.textContent = "Limpiar filtros";
  const generic = document.createElement("button");
  generic.textContent = "Guardar";
  parent.append(refresh, clear, generic);
  tab.appendChild(parent);

  const before = elementQueries.length;
  observer.callback([
    { addedNodes: [refresh, clear] },
    { addedNodes: [generic] }
  ]);
  const queries = elementQueries.slice(before).filter(x => x.root === parent);
  assert.equal(queries.length, 2,
    "three sibling nodes across multiple MutationRecords trigger one fixed-action scan plus one generic button scan");
  assert.equal(queries[0].selector.includes("#mov-retry-btn"), true);
  assert.equal(queries[1].selector, "button");
  for (const button of [refresh, clear, generic]) {
    assert.equal(button.dataset.bcIconified, "1");
    assert.equal(button.querySelectorAll("svg").length, 1);
  }

  const commTab = document.getElementById("tab-comunicacion");
  const commParent = document.createElement("div");
  const back = document.createElement("button");
  back.id = "com-volver-btn";
  back.textContent = "Volver";
  commParent.appendChild(back);
  commTab.appendChild(commParent);
  const beforeOther = elementQueries.length;
  observer.callback([{ addedNodes: [back] }]);
  const otherQueries = elementQueries.slice(beforeOther).filter(x => x.root === commParent);
  assert.equal(otherQueries.length, 2);
  assert.equal(back.dataset.bcIconified, "1");
  assert.equal(back.querySelectorAll("svg").length, 1);
});

test("M76 cache key is bumped consistently in app.js and Service Worker precache", () => {
  assert.ok(APP_JS.includes('["m76-movimientos-operaciones.js","76.5"]'));
  assert.ok(SERVICE_WORKER.includes("./js/m76-movimientos-operaciones.js?v=76.5"));
  assert.ok(!APP_JS.includes('["m76-movimientos-operaciones.js","76.4"]'));
  assert.ok(!SERVICE_WORKER.includes("./js/m76-movimientos-operaciones.js?v=76.4"));
  assert.ok(SERVICE_WORKER.includes('var BC_SW_VERSION = "9.5.188";'),
    "the global release remains 9.5.188; this is an asset cache-key bump only");
});

test("M76 colapsa raíces anidadas dentro del mismo lote sin perder iconos dinámicos", (t) => {
  const { window, observers, elementQueries } = createFixture(t);
  const document = window.document;
  const observer = observers[0];
  const outer = document.createElement("div");
  const inner = document.createElement("section");
  const back = document.createElement("button");
  back.id = "com-volver-btn";
  back.textContent = "Volver";
  const generic = document.createElement("button");
  generic.textContent = "Guardar";
  inner.append(back, generic);
  outer.appendChild(inner);
  document.body.appendChild(outer);

  const before = elementQueries.length;
  observer.callback([
    { addedNodes: [outer] },
    { addedNodes: [back, generic] }
  ]);
  const scans = elementQueries.slice(before);
  assert.equal(scans.filter(x => x.root === document.body).length, 2,
    "the outer root performs one fixed-action scan and one generic scan");
  assert.equal(scans.filter(x => x.root === inner).length, 0,
    "a nested root is covered by its already-scanned ancestor");
  for (const button of [back, generic]) {
    assert.equal(button.dataset.bcIconified, "1");
    assert.equal(button.querySelectorAll("svg").length, 1);
  }
});

test("M76 conserva los cinco reintentos de hooks sin repetir el barrido de iconos por cada nodo", (t) => {
  const { timeouts, documentQueries } = createFixture(t);
  assert.deepEqual(timeouts.map(x => x.delay), [80, 280, 700, 1500, 2600]);
  const initialFixedScans = documentQueries.filter(x => x.selector.includes("#turnos-refrescar-btn")).length;
  assert.equal(initialFixedScans, 1);
  timeouts.forEach(x => x.callback());
  const afterFixedScans = documentQueries.filter(x => x.selector.includes("#turnos-refrescar-btn")).length;
  assert.equal(afterFixedScans, 6,
    "the five legacy M51/M52 hook retries remain, each using one combined fixed-action query");
});
