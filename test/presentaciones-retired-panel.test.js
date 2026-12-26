"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "../public/js/presentaciones.js"), "utf8");
const start = source.indexOf("function renderCatalogoPresentaciones() {");
const end = source.indexOf("\nasync function refrescarPresentacionesCatalogo", start);
assert.ok(start >= 0 && end > start, "Presentaciones catalog renderer must remain discoverable");
const rendererSource = source.slice(start, end);
const indexHtml = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");
const serviceWorker = fs.readFileSync(path.join(__dirname, "../public/service-worker.js"), "utf8");

function buildRenderer({ cache, panelPresent }) {
  let emptyCalls = 0;
  const children = [];
  const container = {
    innerHTML: "previous",
    appendChild(element) { children.push(element); }
  };
  const document = {
    getElementById(id) {
      return panelPresent && id === "lista-presentaciones-catalogo" ? container : null;
    },
    createElement() { return { className: "", innerHTML: "" }; }
  };
  const render = new Function(
    "document",
    "_presentacionesCache",
    "setEmpty",
    "mensajeListaVacia",
    "escHtml",
    "_permisosPresentaciones",
    rendererSource + "\nreturn renderCatalogoPresentaciones;"
  )(
    document,
    cache,
    () => { emptyCalls += 1; },
    () => "empty",
    value => String(value),
    { editar: false, borrar: false }
  );
  return { render, container, children, emptyCalls: () => emptyCalls };
}

test("retired Presentaciones panel is a safe no-op with empty and populated caches", () => {
  for (const cache of [[], [{ id: "presentation-1", nombre: "Caja", activo: true }]]) {
    const fixture = buildRenderer({ cache, panelPresent: false });
    assert.doesNotThrow(() => fixture.render());
    assert.equal(fixture.children.length, 0);
    assert.equal(fixture.emptyCalls(), 0);
  }
});

test("Presentaciones catalog still renders when its panel exists", () => {
  const fixture = buildRenderer({
    cache: [{ id: "presentation-1", nombre: "Caja", activo: true }],
    panelPresent: true
  });
  assert.doesNotThrow(() => fixture.render());
  assert.equal(fixture.children.length, 1);
  assert.match(fixture.children[0].innerHTML, /Caja/);
});

test("PWA shell uses fresh cache keys for the guarded Presentaciones asset", () => {
  assert.ok(indexHtml.includes("app.js?v=9.5.259-ux2"));
  assert.ok(indexHtml.includes("js/presentaciones.js?v=20261221.1"));
  assert.ok(serviceWorker.includes("BC_SW_VERSION = \"9.5.259\""));
  assert.ok(serviceWorker.includes("./app.js?v=9.5.259-ux2"));
  assert.ok(serviceWorker.includes("./js/presentaciones.js?v=20261221.1"));
});
