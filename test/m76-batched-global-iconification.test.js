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
    <section id="tab-productos"></section>
    <section id="tab-operacion"></section>
    <section id="tab-turnos"><button id="turnos-refrescar-btn">Actualizar</button></section>
    <section id="tab-movimientos">
      <button id="mov-refrescar-btn">Generar</button>
      <button id="mov-limpiar-btn">Limpiar</button>
      <div id="mov-detalle"></div>
    </section>
    <section id="tab-mando"><button id="aud-limpiar-btn">Limpiar filtros</button></section>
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

test("M76 escanea botones del documento y deja la cabecera a app.js", (t) => {
  const { window, documentQueries } = createFixture(t);
  const document = window.document;
  const initialScans = documentQueries.filter(x => x.selector === "button");
  assert.equal(initialScans.length, 1, "the initial pass performs one button scan");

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

test("M76 limita barridos a raíces insertadas y conserva cobertura en pestañas reales", (t) => {
  const { window, observers, elementQueries } = createFixture(t);
  const document = window.document;
  const observer = observers[0];
  assert.equal(observer.targets.length, 1);
  assert.equal(observer.targets[0].target, document.body);
  assert.equal(observer.targets[0].options.childList, true);
  assert.equal(observer.targets[0].options.subtree, true);

  const tabs = [
    "tab-productos", "tab-operacion", "tab-turnos",
    "tab-movimientos", "tab-mando", "tab-comunicacion"
  ];
  const buttons = tabs.map(id => {
    const button = document.createElement("button");
    button.textContent = "Guardar";
    button.dataset.testConsumer = id;
    document.getElementById(id).appendChild(button);
    return button;
  });

  const before = elementQueries.length;
  observer.callback(buttons.map(button => ({ addedNodes: [button] })));
  const scans = elementQueries.slice(before);
  assert.equal(scans.length, tabs.length,
    "one bounded scan is performed for each distinct inserted consumer root");
  for (let i = 0; i < buttons.length; i += 1) {
    const button = buttons[i];
    const buttonScans = scans.filter(x => x.root === button);
    assert.equal(buttonScans.length, 1, tabs[i]);
    assert.equal(buttonScans[0].selector, "button");
    assert.equal(button.dataset.bcIconified, "1", tabs[i] + " remains covered");
    assert.equal(button.getAttribute("aria-label"), "Guardar");
    assert.equal(button.querySelectorAll("svg").length, 1);
  }
  assert.equal(scans.some(x => x.root === document.body), false,
    "the body is never rescanned for a child insertion");

  const tab = document.getElementById("tab-movimientos");
  const parent = document.createElement("div");
  const refresh = document.createElement("button");
  refresh.id = "mov-retry-btn";
  refresh.textContent = "Reintentar";
  const clear = document.createElement("button");
  clear.id = "mov-empty-clear";
  clear.textContent = "Limpiar filtros";
  parent.append(refresh, clear);
  tab.appendChild(parent);
  const beforeNested = elementQueries.length;
  observer.callback([
    { addedNodes: [refresh, clear] },
    { addedNodes: [parent] }
  ]);
  const nestedScans = elementQueries.slice(beforeNested);
  assert.equal(nestedScans.length, 1,
    "nested roots in the same delivery are collapsed to the outermost root");
  assert.equal(nestedScans[0].root, parent);
  for (const button of [refresh, clear]) {
    assert.equal(button.dataset.bcIconified, "1");
    assert.equal(button.querySelectorAll("svg").length, 1);
  }
});

test("M76 no reescanea la mutación exacta de su propio SVG y etiqueta accesible", (t) => {
  const { window, observers, elementQueries } = createFixture(t);
  const document = window.document;
  const observer = observers[0];
  const button = document.getElementById("mov-refrescar-btn");
  assert.equal(button.dataset.bcIconified, "1");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const label = document.createElement("span");
  label.className = "bc-m76-sr-only";
  label.textContent = "Actualizar";
  const before = elementQueries.length;
  observer.callback([{
    type: "childList",
    target: button,
    addedNodes: [svg, label],
    removedNodes: [document.createTextNode("Actualizar")]
  }]);
  assert.equal(elementQueries.length, before,
    "M76's exact owned icon replacement must not feed back into its subtree scanner");
  assert.equal(button.querySelectorAll("svg").length, 1);
  assert.equal(button.querySelector(".bc-m76-sr-only").textContent, "Actualizar");

  const external = document.createElement("em");
  external.textContent = "external";
  const beforeExternal = elementQueries.length;
  observer.callback([{
    type: "childList",
    target: button,
    addedNodes: [external],
    removedNodes: []
  }]);
  assert.equal(elementQueries.length, beforeExternal + 1,
    "a different external mutation on the same iconified button is not suppressed");
});

test("M76 identifica acciones con textContent sin forzar innerText ni layout", (t) => {
  const { window, observers } = createFixture(t);
  const document = window.document;
  const observer = observers[0];
  const tab = document.getElementById("tab-comunicacion");
  const button = document.createElement("button");
  button.textContent = "  Guardar  ";
  Object.defineProperty(button, "innerText", {
    configurable: true,
    get() { throw new Error("M76 must not read innerText"); }
  });
  tab.appendChild(button);

  observer.callback([{ addedNodes: [button] }]);
  assert.equal(button.dataset.bcIconified, "1");
  assert.equal(button.getAttribute("aria-label"), "Guardar");
  assert.equal(button.getAttribute("title"), "Guardar");
  assert.equal(button.querySelectorAll("svg").length, 1);
});

test("M76 conserva la acción de botones cuyo texto se añade dinámicamente dentro del botón", (t) => {
  const { window, observers, elementQueries } = createFixture(t);
  const document = window.document;
  const observer = observers[0];
  const tab = document.getElementById("tab-comunicacion");
  const button = document.createElement("button");
  tab.appendChild(button);
  const label = document.createElement("span");
  label.textContent = "Guardar";
  button.appendChild(label);

  const before = elementQueries.length;
  observer.callback([{ addedNodes: [label] }]);
  const scans = elementQueries.slice(before);
  assert.ok(scans.some(x => x.root === label && x.selector === "button"),
    "the newly-added child subtree is inspected");
  assert.equal(button.dataset.bcIconified, "1",
    "the nearest ancestor button is also inspected");
  assert.equal(button.getAttribute("aria-label"), "Guardar");
  assert.equal(button.querySelectorAll("svg").length, 1);
  assert.equal(scans.some(x => x.root === document.body), false);
});

test("M76 alcanza el botón ancestral cuando una etiqueta se inserta como Text node", (t) => {
  const { window, observers } = createFixture(t);
  const document = window.document;
  const observer = observers[0];
  const tab = document.getElementById("tab-productos");
  const button = document.createElement("button");
  tab.appendChild(button);
  const label = document.createTextNode("Guardar");
  button.appendChild(label);

  observer.callback([{ addedNodes: [label] }]);
  assert.equal(button.dataset.bcIconified, "1");
  assert.equal(button.getAttribute("aria-label"), "Guardar");
  assert.equal(button.querySelectorAll("svg").length, 1);
  assert.equal(button.querySelector(".bc-m76-sr-only").textContent, "Guardar");
});

test("M76 cache key is bumped consistently in app.js and Service Worker precache", () => {
  assert.ok(APP_JS.includes('["m76-movimientos-operaciones.js","76.5"]'));
  assert.ok(SERVICE_WORKER.includes("./js/m76-movimientos-operaciones.js?v=76.5"));
  assert.ok(!APP_JS.includes('["m76-movimientos-operaciones.js","76.4"]'));
  assert.ok(!SERVICE_WORKER.includes("./js/m76-movimientos-operaciones.js?v=76.4"));
  assert.ok(SERVICE_WORKER.includes('var BC_SW_VERSION = "9.5.211";'),
    "the global release advances with the deferred Jornada asset so old app/SW caches cannot mix");
});

test("M76 colapsa nodos anidados y escanea solo la raíz insertada", (t) => {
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
  assert.equal(scans.length, 1);
  assert.equal(scans[0].root, outer);
  assert.equal(scans[0].selector, "button");
  assert.equal(scans.some(x => x.root === document.body || x.root === inner), false);
  for (const button of [back, generic]) {
    assert.equal(button.dataset.bcIconified, "1");
    assert.equal(button.querySelectorAll("svg").length, 1);
  }
});
test("M76 conserva los cinco reintentos M51/M52 sin repetir el escaneo global de iconos", (t) => {
  const { window, timeouts, documentQueries } = createFixture(t);
  assert.deepEqual(timeouts.map(x => x.delay), [80, 280, 700, 1500, 2600]);
  assert.equal(documentQueries.filter(x => x.selector === "button").length, 1,
    "the initial full-document icon pass runs exactly once");

  // Simulate M51/M52 replacing their public hook after M76 boot; a retry must
  // still attach to the late hook even though it no longer scans the whole page.
  window.renderMovimientos = function lateM51Render() {};
  timeouts.forEach(x => x.callback());
  assert.equal(window.renderMovimientos.__bcM76Wrapped, true,
    "the legacy data-hook retry remains effective");
  assert.equal(documentQueries.filter(x => x.selector === "button").length, 1,
    "the global document is not rescanned by any of the five hook retries");
});
