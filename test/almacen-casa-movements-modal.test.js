"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const root = path.join(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

test("Almacen Casa renders both local movements inside a closed floating dialog", () => {
  const source = read("public/js/almacenes.js");
  const start = source.indexOf("function bcAlmacenCasaOperationsHtml(");
  const end = source.indexOf("\nfunction bcAlmacenCasaUpdateTotal", start);
  assert.ok(start >= 0 && end > start, "the local operations renderer must be present");
  const renderer = source.slice(start, end);
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { runScripts: "outside-only" });
  const w = dom.window;
  w.tienePermiso = () => true;
  const setup = [
    'const _stockVistaCargaEstado = "ok";',
    'const _stockVistaCargaOrigen = "online";',
    'const _cache = { productos: [{ id: "p-1", nombre: "Producto de prueba", unidad: "unidad" }] };',
    'function bcNombreClaveAlmacen() { return "almacencasa"; }',
    'function mismoIdAlmacen(a, b) { return String(a) === String(b); }',
    'function stockVisualDelAlmacen() { return [{ producto_id: "p-1", cantidad: 7, unidad: "unidad" }]; }',
    'function escHtml(value) { return String(value == null ? "" : value).replace(/[&<>]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[ch])); }'
  ].join("\n");
  w.eval(setup + "\n" + renderer);
  const markup = w.eval('bcAlmacenCasaOperationsHtml({ nombre: "Almacen Casa", tipo: "Almacenamiento", activo: true }, "warehouse-1")');
  const host = w.document.createElement("div");
  host.innerHTML = markup;
  const section = host.querySelector("[data-bc-alm-local-operations]");
  const dialog = section && section.querySelector("dialog[data-bc-alm-local-modal]");
  assert.ok(dialog, "the actions must be hosted by a native dialog element");
  assert.equal(dialog.open, false, "the dialog must start closed");
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  const consume = dialog.querySelector('form[data-bc-alm-local-form="consumo"]');
  const sale = dialog.querySelector('form[data-bc-alm-local-form="venta"]');
  assert.ok(consume && sale, "both movement forms must be inside the dialog");
  assert.equal(consume.hidden, true);
  assert.equal(sale.hidden, true);
  assert.equal(consume.querySelectorAll("[data-bc-alm-local-product] option").length, 2);
  assert.equal(sale.querySelectorAll("[data-bc-alm-local-product] option").length, 2);
  assert.equal(section.querySelectorAll(":scope > form[data-bc-alm-local-form]").length, 0, "forms must not expand inline in the warehouse panel");
  assert.ok(dialog.querySelector("[data-bc-alm-local-close]"), "the dialog needs a visible close control");
  dom.window.close();
});

test("Almacen Casa modal opens through showModal, closes by button or Escape, and restores focus", () => {
  const source = read("public/js/almacenes.js");
  assert.ok(source.includes("modal.showModal()"));
  assert.ok(source.includes("modal.close()"));
  assert.ok(source.includes('event.target.closest("[data-bc-alm-local-cancel],[data-bc-alm-local-close]")'));
  assert.ok(source.includes('equipoPanel.addEventListener("cancel"'));
  assert.ok(source.includes('equipoPanel.addEventListener("cancel", function (event) {'));
  assert.ok(source.includes("    }, true);"), "Escape cancel handler uses capture because the dialog cancel event does not bubble");
  assert.ok(source.includes("trigger.focus()"));
  const css = read("public/style.css");
  assert.ok(css.includes(".bc-alm-local-modal[open]"));
  assert.ok(css.includes(".bc-alm-local-modal::backdrop"));
});
test("Almacen Casa dialog assets receive new cache keys in both the page and service worker", () => {
  const index = read("public/index.html");
  const sw = read("public/service-worker.js");
  assert.ok(index.includes("style.css?v=9.5.256"));
  assert.ok(sw.includes("./style.css?v=9.5.256"));
  assert.ok(index.includes("js/almacenes.js?v=20261220.3"));
  assert.ok(sw.includes("./js/almacenes.js?v=20261220.3"));
});
