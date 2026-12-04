"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const VALE_STYLE = fs.readFileSync(
  path.join(__dirname, "..", "public/js/compra-vale-style.js"),
  "utf8"
);

function fixture(t, includeHost) {
  const host = includeHost
    ? '<section class="compra-multiple-panel"><div id="compra-multiple-lineas"></div></section>'
    : '<section class="compra-multiple-panel"></section>';
  const dom = new JSDOM(
    "<!doctype html><html><head></head><body>" + host + "</body></html>",
    { url: "https://battlecruiser.test/", runScripts: "outside-only" }
  );
  const w = dom.window;
  Object.defineProperty(w.document, "readyState", {
    configurable: true,
    value: "complete"
  });

  const observers = [];
  class CapturingMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.targets = [];
      observers.push(this);
    }
    observe(target, options) {
      this.targets.push({ target, options });
    }
    disconnect() {}
    takeRecords() { return []; }
  }
  Object.defineProperty(w, "MutationObserver", {
    configurable: true,
    writable: true,
    value: CapturingMutationObserver
  });

  w.eval(VALE_STYLE);
  t.after(() => w.close());
  return { w, observers };
}

test("el helper tipo vale pierde la oportunidad de inicializarse si el host aparece después", (t) => {
  const { w, observers } = fixture(t, false);
  const document = w.document;
  const observer = observers[0];

  assert.ok(observer, "el helper crea un MutationObserver incluso sin host");
  assert.equal(observer.targets.length, 0,
    "sin host, el helper no observa document.body ni ningún ancestro estable");

  const panel = document.querySelector(".compra-multiple-panel");
  const host = document.createElement("div");
  host.id = "compra-multiple-lineas";
  panel.appendChild(host);

  assert.equal(document.getElementById("compra-multiple-lineas"), host);
  assert.equal(host.dataset.valeStyled, undefined,
    "la aparición posterior del host no provoca una segunda llamada a aplicar()");
  assert.equal(document.querySelector(".vale-lista-head"), null,
    "no se inserta el encabezado DETALLE DE LA COMPRA");
  assert.equal(document.querySelectorAll("style").length, 0,
    "tampoco se inyecta la hoja de estilo tipo vale");
});

test("el helper se aplica correctamente cuando el host ya existe antes de cargarlo", (t) => {
  const { w, observers } = fixture(t, true);
  const document = w.document;
  const host = document.getElementById("compra-multiple-lineas");
  const observer = observers[0];

  assert.equal(host.dataset.valeStyled, "1");
  assert.equal(document.querySelectorAll(".vale-lista-head").length, 1);
  assert.equal(document.querySelectorAll("style").length, 1);
  assert.equal(observer.targets.length, 1);
  assert.equal(observer.targets[0].target, host);
  // MutationObserver options originate in JSDOM; inspect primitive flags instead of realm prototypes.
  assert.equal(observer.targets[0].options.childList, true);

  const child = document.createElement("div");
  host.appendChild(child);
  observer.callback([{ addedNodes: [child] }]);
  assert.equal(document.querySelectorAll(".vale-lista-head").length, 1,
    "la guarda impide duplicar el encabezado en cambios posteriores dentro del host");
  assert.equal(document.querySelectorAll("style").length, 1);
});

