"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { JSDOM } = require("jsdom");

const source = fs.readFileSync("public/js/movimiento-multiple.js", "utf8");

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test("transfer warehouse selectors hydrate from IndexedDB before product and stock requests finish", async () => {
  const localWarehouses = [
    { id: "warehouse-casa", nombre: "Almacen Casa", activo: true },
    { id: "warehouse-cueva", nombre: "Cafeteria La Cueva", activo: true }
  ];
  const productRead = deferred();
  const stockRead = deferred();
  const dom = new JSDOM(
    '<!doctype html><body><section id="tab-transferencias" class="visible">' +
      '<form id="form-transferencia"><button type="submit">Transferir</button></form>' +
    '</section></body>',
    { runScripts: "outside-only", url: "https://battlecruiser.test/" }
  );

  try {
    const win = dom.window;
    const state = { productRequests: 0, stockRequests: 0, warehouseNetworkRequests: 0, localReads: 0 };
    win._cache = { productos: [], almacenes: [], stock: [] };
    win.productosOperativos = rows => rows.filter(p => p && p.activo !== false);
    win.tienePermiso = () => true;
    win.usuarioIdParaCola = () => "test-user";
    win.estaRealmenteDesconectado = () => false;
    win.__BC_OFFLINE_AUTH__ = false;
    win.numberFmt = value => String(value);
    win.leerDeCache = async key => {
      assert.equal(key, "almacenes");
      state.localReads++;
      return localWarehouses;
    };
    win.refrescarAlmacenes = async () => {
      state.warehouseNetworkRequests++;
      throw new Error("The modal must not require the full warehouse-panel refresh.");
    };
    win.client = {
      auth: {
        getSession: async () => ({
          data: { session: { user: { id: "test-user" }, access_token: "fixture" } },
          error: null
        }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
      },
      from: table => ({
        select() {
          assert.equal(table, "productos");
          return this;
        },
        order() {
          state.productRequests++;
          return productRead.promise;
        }
      }),
      rpc: async name => {
        if (name === "listar_receptores_transferencia") return { data: [], error: null };
        if (name === "bc_stock_operativo") {
          state.stockRequests++;
          return stockRead.promise;
        }
        throw new Error("Unexpected RPC " + name);
      }
    };

    win.eval(source);
    if (win.document.readyState === "loading") {
      win.document.dispatchEvent(new win.Event("DOMContentLoaded"));
    }

    await win.__BC_TRANSFER_WAREHOUSES_LOCAL_READY__;
    await new Promise(resolve => setTimeout(resolve, 0));
    const origin = win.document.getElementById("mov-multiple-origen");
    const destination = win.document.getElementById("mov-multiple-destino");
    assert.deepEqual(Array.from(origin.options).map(option => option.value), ["", "warehouse-casa", "warehouse-cueva"]);
    assert.deepEqual(Array.from(destination.options).map(option => option.value), ["", "warehouse-casa", "warehouse-cueva"]);
    assert.equal(state.localReads, 1);
    assert.equal(state.productRequests, 1, "product refresh may still be pending");
    assert.equal(state.stockRequests, 0, "stock refresh must not be a prerequisite for warehouse selection");
    assert.equal(state.warehouseNetworkRequests, 0, "cached warehouses must not trigger the full warehouse panel refresh");

    productRead.resolve({ data: [], error: null });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(state.stockRequests, 1, "authoritative stock validation proceeds after the product catalogue");
    assert.deepEqual(Array.from(origin.options).map(option => option.value), ["", "warehouse-casa", "warehouse-cueva"]);
    stockRead.resolve({ data: [], error: null });
    await win.__BC_MOVIMIENTO_MULTIPLE_REFRESH__();
    assert.equal(win.__BC_TRANSFER_STOCK_CONFIRMED__, true);
  } finally {
    dom.window.close();
  }
});
