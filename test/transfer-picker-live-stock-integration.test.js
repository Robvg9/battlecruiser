"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { JSDOM } = require("jsdom");

const source = fs.readFileSync("public/js/movimiento-multiple.js", "utf8");

function product(id, nombre, restriccion, categoria) {
  return {
    id, nombre, activo: true, archivado_at: null, inventario_mixto: false,
    producto_padre_id: null, restringida_por_edad: restriccion,
    categorias: { nombre: categoria, restringida_por_edad: restriccion }
  };
}

function fixture({ catalogFailure = false } = {}) {
  const casa = { id: "warehouse-casa", nombre: "Almacen Casa", activo: true };
  const cueva = { id: "warehouse-cueva", nombre: "Cafeteria La Cueva", activo: true };
  const products = [
    product("chicle", "Chicle Americano", false, "Confituras"),
    product("mani", "Mani Chiquito", false, "Dulces artesanales"),
    product("mantecado-gil", "Mantecado Gil", false, "Dulces artesanales"),
    product("mantecados-estrella", "Mantecados estrella", false, "Dulces artesanales"),
    product("preservativos", "Preservativos", false, "Utiles"),
    product("hupman", "Cigarros Hupman Sin Filtro", true, "Cigarros")
  ];
  const stock = [
    { producto_id: "chicle", almacen_id: casa.id, cantidad: 200 },
    { producto_id: "mani", almacen_id: casa.id, cantidad: 100 },
    { producto_id: "preservativos", almacen_id: casa.id, cantidad: 1000 },
    { producto_id: "hupman", almacen_id: casa.id, cantidad: 50 },
    { producto_id: "chicle", almacen_id: cueva.id, cantidad: 400 },
    { producto_id: "mani", almacen_id: cueva.id, cantidad: 550 },
    { producto_id: "mantecado-gil", almacen_id: cueva.id, cantidad: 300 },
    { producto_id: "mantecados-estrella", almacen_id: cueva.id, cantidad: 300 },
    { producto_id: "preservativos", almacen_id: cueva.id, cantidad: 200 },
    { producto_id: "hupman", almacen_id: cueva.id, cantidad: 111 }
  ];
  const state = { directCatalogReads: 0, legacyCacheReads: 0 };
  const dom = new JSDOM(
    '<body><section id="tab-transferencias" class="visible">' +
    '<form id="form-transferencia"><button type="submit">Transferir</button></form>' +
    '</section></body>',
    { runScripts: "outside-only", url: "https://battlecruiser.test/" }
  );
  const w = dom.window;
  // Simulate a locally cached catalog that is missing four valid products.
  w._cache = { productos: [products[0]], almacenes: [casa, cueva], stock: [] };
  w.productosOperativos = rows => rows.filter(p => p && p.activo !== false && !p.archivado_at && !p.inventario_mixto && !p.producto_padre_id);
  w.tienePermiso = () => true;
  w.usuarioIdParaCola = () => "test-user";
  w.numberFmt = value => String(value);
  w.estaRealmenteDesconectado = () => false;
  w.__BC_OFFLINE_AUTH__ = false;
  // This legacy function intentionally represents a silent stale-cache fallback.
  w.refrescarProductos = async () => {
    state.legacyCacheReads++;
    return { productos: [products[0]], almacenes: [casa, cueva] };
  };
  w.client = {
    auth: {
      getSession: async () => ({ data: { session: { user: { id: "test-user" }, access_token: "fixture", expires_at: Math.floor(Date.now()/1000)+3600 } } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
    },
    from: table => ({
      select() { assert.equal(table, "productos"); return this; },
      order: async () => {
        state.directCatalogReads++;
        return catalogFailure
          ? { data: null, error: { message: "catalog offline" } }
          : { data: products, error: null };
      }
    }),
    rpc: async name => {
      if (name === "listar_receptores_transferencia") return { data: [{ id: "receiver", nombre: "Recepcionista" }], error: null };
      if (name === "bc_stock_operativo") return { data: stock.map((row, index) => ({
        id: "stock-" + index, ...row, minimo: 0,
        producto_nombre: products.find(p => p.id === row.producto_id).nombre,
        almacen_nombre: row.almacen_id === casa.id ? casa.nombre : cueva.nombre
      })), error: null };
      throw new Error("Unexpected RPC " + name);
    }
  };
  return { dom, w, casa, cueva, stock, state };
}

async function settle() {
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setTimeout(resolve, 0));
}

test("multi-transfer picker refreshes stale local catalog, shows products with stock and hides restricted tobacco", async () => {
  const { dom, w, casa, cueva, state } = fixture();
  try {
    w.eval(source);
    if (w.document.readyState === "loading") w.document.dispatchEvent(new w.Event("DOMContentLoaded"));
    await w.__BC_MOVIMIENTO_MULTIPLE_REFRESH__();
    const origin = w.document.getElementById("mov-multiple-origen");
    assert.ok(origin, "multi-transfer panel must initialize");
    assert.equal(w.__BC_TRANSFER_PRODUCT_CATALOG_CONFIRMED__, true);
    assert.ok(state.directCatalogReads >= 1, "catalog must be read directly from Supabase");
    assert.equal(state.legacyCacheReads, 0, "silent local-cache product refresh must not be trusted");
    origin.value = cueva.id;
    origin.dispatchEvent(new w.Event("change", { bubbles: true }));
    await settle();
    const host = w.document.getElementById("mov-transfer-product-picker");
    const names = Array.from(host.querySelectorAll(".mov-transfer-choice strong")).map(el => el.textContent);
    assert.deepEqual(names.sort(), [
      "Chicle Americano", "Mani Chiquito", "Mantecado Gil",
      "Mantecados estrella", "Preservativos"
    ].sort());
    assert.ok(!names.includes("Cigarros Hupman Sin Filtro"));
    assert.equal(w.__BC_TRANSFER_STOCK_CONFIRMED__, true);
    origin.value = casa.id;
    origin.dispatchEvent(new w.Event("change", { bubbles: true }));
    await settle();
    const casaNames = Array.from(host.querySelectorAll(".mov-transfer-choice strong")).map(el => el.textContent);
    assert.deepEqual(casaNames.sort(), [
      "Chicle Americano", "Mani Chiquito", "Preservativos"
    ].sort());
    assert.ok(!casaNames.includes("Cigarros Hupman Sin Filtro"));
  } finally {
    dom.window.close();
  }
});

test("an online catalog refresh error blocks a misleading stale product list", async () => {
  const { dom, w, state } = fixture({ catalogFailure: true });
  try {
    w.eval(source);
    if (w.document.readyState === "loading") w.document.dispatchEvent(new w.Event("DOMContentLoaded"));
    await w.__BC_MOVIMIENTO_MULTIPLE_REFRESH__();
    const host = w.document.getElementById("mov-transfer-product-picker");
    assert.equal(w.__BC_TRANSFER_PRODUCT_CATALOG_CONFIRMED__, false);
    assert.equal(state.directCatalogReads, 1);
    assert.equal(state.legacyCacheReads, 0);
    assert.equal(host.querySelectorAll("[data-mov-select]").length, 0);
    assert.match(host.textContent, /catalog offline/);
    assert.equal(w.document.getElementById("mov-transfer-next").disabled, true);
  } finally {
    dom.window.close();
  }
});
