"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const { webcrypto } = require("node:crypto");
const { TextEncoder } = require("node:util");

const root = path.join(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

test("Almacenes exposes a permission-gated multi-item Baja action for the selected warehouse", () => {
  const warehouse = read("public/js/almacenes.js");

  assert.match(warehouse, /data-bc-alm-stock-baja-lista/);
  assert.match(warehouse, /window\.tienePermiso\('bajas', 'ver'\) && window\.tienePermiso\('bajas', 'crear'\)/);
  assert.match(warehouse, /action\.textContent = 'Registrar baja en lista'/);
  assert.match(warehouse, /listButton\.dataset\.bcAlmStockBajaLista/);
  assert.match(warehouse, /window\.abrirBajasMultiple\(\{ almacenId: warehouseId \}\)/);
  assert.match(warehouse, /warehouseForBajaList\.activo !== false/);
});

test("warehouse Baja entry reuses the one-request multi-product form and preselects that warehouse", () => {
  const module = read("public/js/bajas-multiple.js");

  assert.match(module, /window\.abrirBajasMultiple = async function \(options\)/);
  assert.match(module, /options && options\.almacenId/);
  assert.match(module, /warehouseSelect\.value = requestedWarehouseId/);
  assert.match(module, /api\.rpc\('crear_bajas_multiple'/);
  assert.match(module, /p_lineas: requestLines/);
  assert.doesNotMatch(module, /api\.rpc\('crear_baja'/);
});

test("warehouse context opens one batch, preselects its warehouse and submits several products in one RPC", async t => {
  const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
    url: "https://battlecruiser.test/",
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  const w = dom.window;
  const calls = [];

  Object.defineProperty(w, "crypto", { configurable: true, value: webcrypto });
  w.TextEncoder = TextEncoder;
  w.tienePermiso = (section, action) => section === "bajas" && action === "crear";
  w.client = {
    auth: {
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
    },
    from(table) {
      return {
        select() { return this; },
        eq() { return this; },
        order() {
          const data = table === "productos"
            ? [
                { id: "product-1", nombre: "Producto uno", activo: true, inventario_mixto: false },
                { id: "product-2", nombre: "Producto dos", activo: true, inventario_mixto: false }
              ]
            : [
                { id: "warehouse-1", nombre: "Almacén uno", activo: true },
                { id: "warehouse-2", nombre: "Almacén seleccionado", activo: true }
              ];
          return Promise.resolve({ data, error: null });
        }
      };
    },
    async rpc(name, params) {
      calls.push({ name, params });
      return {
        data: {
          bajas: [
            { id: "baja-1", estado: "PENDIENTE" },
            { id: "baja-2", estado: "PENDIENTE" }
          ]
        },
        error: null
      };
    }
  };

  w.eval(read("public/js/bajas-multiple.js"));
  t.after(() => w.close());

  const opened = await w.abrirBajasMultiple({ almacenId: "warehouse-2" });
  assert.equal(opened, true);
  const modal = w.document.getElementById("bc-bajas-multiple-modal");
  assert.ok(modal);
  assert.equal(modal.hidden, false);
  assert.equal(w.document.getElementById("bc-bajas-warehouse").value, "warehouse-2");

  for (const id of ["product-1", "product-2"]) {
    const checkbox = modal.querySelector('[data-bc-bajas-select="' + id + '"]');
    assert.ok(checkbox);
    checkbox.checked = true;
    checkbox.dispatchEvent(new w.Event("change", { bubbles: true }));
  }

  modal.querySelector("#bc-bajas-next").click();
  const quantities = Array.from(modal.querySelectorAll("[data-bc-baja-quantity]"));
  assert.equal(quantities.length, 2);
  quantities[0].value = "2";
  quantities[0].dispatchEvent(new w.Event("input", { bubbles: true }));
  quantities[1].value = "3";
  quantities[1].dispatchEvent(new w.Event("input", { bubbles: true }));

  const generalReason = modal.querySelector("#bc-bajas-default-reason");
  generalReason.value = "Rotura";
  generalReason.dispatchEvent(new w.Event("change", { bubbles: true }));

  modal.querySelector("#bc-bajas-multiple-form").dispatchEvent(
    new w.Event("submit", { bubbles: true, cancelable: true })
  );

  await new Promise(resolve => w.setTimeout(resolve, 40));
  const requests = calls.filter(call => call.name === "crear_bajas_multiple");
  assert.equal(requests.length, 1, "the whole list must be submitted through one RPC");
  const submittedLines = JSON.parse(JSON.stringify(requests[0].params.p_lineas.map(line => ({
    almacen_id: line.almacen_id,
    producto_id: line.producto_id,
    cantidad: line.cantidad
  }))));
  assert.deepEqual(submittedLines, [
    { almacen_id: "warehouse-2", producto_id: "product-1", cantidad: 2 },
    { almacen_id: "warehouse-2", producto_id: "product-2", cantidad: 3 }
  ]);
  assert.equal(calls.some(call => call.name === "crear_baja"), false);
});

test("warehouse and batch Baja modules are cache-busted in the app shell", () => {
  const app = read("public/app.js");
  const index = read("public/index.html");
  const sw = read("public/service-worker.js");

  assert.ok(app.includes('["bajas-multiple.js","1.9"]'));
  assert.ok(sw.includes("./js/bajas-multiple.js?v=1.9"));
  assert.ok(index.includes("js/almacenes.js?v=20261220.3"));
  assert.ok(sw.includes("./js/almacenes.js?v=20261220.3"));
});
