"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const { IDBFactory } = require("fake-indexeddb");

const SOURCE = fs.readFileSync(
  path.join(__dirname, "..", "public", "js", "hotfix-16-5-movimientos-operaciones-flotantes-20260902.js"),
  "utf8"
);
const MULTIPLE_SOURCE = fs.readFileSync(
  path.join(__dirname, "..", "public", "js", "movimiento-multiple.js"),
  "utf8"
);

function setup(t, opts = {}) {
  const dom = new JSDOM(
    "<!doctype html><html><head></head><body>" +
      '<button class="tab-btn" data-tab="transferencias"></button>' +
      '<section id="tab-movimientos" class="tab-panel visible"><div class="bc-m51-hero"><div><h2>Movimientos</h2></div></div></section>' +
      '<div id="panel-root">' +
        '<section id="tab-transferencias" class="tab-panel" style="display:none!important;visibility:hidden!important;opacity:0!important"><form id="form-transferencia"><label for="trf-origen">Origen</label><select id="trf-origen"><option value="">Origen</option><option value="a">La Cueva</option></select><label for="trf-destino">Destino</label><select id="trf-destino"><option value="">Destino</option><option value="b">Tu mejor opción</option></select><label for="trf-producto">Producto</label><select id="trf-producto"><option value="">Producto</option><option value="p1">Producto 1</option></select><input id="trf-cantidad" type="number"><button type="submit">Transferir</button></form></section>' +
        '<section id="tab-compras" class="tab-panel" style="display:none!important;visibility:hidden!important;opacity:0!important"><form id="purchase-form"><label for="compra-multiple-producto">Producto</label><select id="compra-multiple-producto"><option value="">Producto</option><option value="p1">Producto 1</option></select><button id="compra-multiple-confirmar" type="button">Registrar compra</button></form></section>' +
      "</div></body></html>",
    { runScripts: "outside-only", url: "https://battlecruiser.test/" }
  );
  const { window } = dom;
  if(opts.offline) Object.defineProperty(window.navigator,"onLine",{configurable:true,value:false});
  window.__recipientRpcCalls=0;window.__recipientWrites=0;window.__shareRpcCalls=0;
  Object.defineProperty(window.document, "readyState", { configurable: true, value: "complete" });
  const pendingTimers = [];
  window.setTimeout = (callback, delay) => {
    if (delay === 0) callback();
    else pendingTimers.push({ callback, delay });
    return pendingTimers.length;
  };
  window.__BC165_runPendingTimers = () => {
    const timers = pendingTimers.splice(0);
    timers.forEach((timer) => timer.callback());
    return timers.map((timer) => timer.delay);
  };
  window.clearTimeout = () => {};
  // These transfer fixtures model an owner already signed in with a
  // freshly confirmed inventory snapshot. Separate recovery tests explicitly
  // clear this flag before exercising the retry path.
  window.__directProductCatalogReads = 0;
  window.client = {
    auth: {
      getSession: async () => ({ data: { session: opts.offline ? null : { user: { id: window._usuarioActualId }, access_token: "test-access-token" } }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
    },
    from: (table) => {
      const query = {
        columns: "",
        select(columns) { query.columns = String(columns || ""); return query; },
        order: async (column) => {
          assert.equal(column, "nombre");
          assert.equal(table, "productos");
          window.__directProductCatalogReads++;
          if (opts.catalogOptionalMissing && /inventario_mixto/.test(query.columns)) {
            return { data: null, error: { message: "column inventario_mixto does not exist" } };
          }
          return { data: window.__supabaseProductRows, error: null };
        },
        eq: async (column, value) => {
          if (table === "categorias") {
            assert.equal(column, "activo");
            assert.equal(value, true);
            return { data: [], error: null };
          }
          if (table === "stock") {
            assert.equal(column, "almacen_id");
            return query;
          }
          throw new Error("Unexpected catalog table: " + table);
        },
        in: async (column, values) => {
          assert.equal(table, "stock");
          assert.equal(column, "producto_id");
          assert.ok(Array.isArray(values));
          return { data: [], error: null };
        }
      };
      return query;
    },
    rpc: async (name) => {
      if (name === "listar_receptores_transferencia") {
        window.__recipientRpcCalls++;
        if(window.__recipientReject)return {error:{code:"42501",message:"Denied"},status:403};
        if(opts.deferRecipients)return new Promise(resolve=>{window.__finishRecipient=resolve;});
        return { data: [{ id: "receiver-1", nombre: "Sheila Dependienta" }], error: null };
      }
      if (name === "obtener_transferencia_compartir") {
        window.__shareRpcCalls++;
        return {
          data: {
            fecha: "2026-11-21T10:00:00.000Z",
            almacen: "Tu mejor opción",
            recibe: "Sheila Dependienta",
            lineas: [
              { producto_id: "p1", nombre: "Producto 1", cantidad: 2 },
              { producto_id: "p2", nombre: "Producto 2", cantidad: 3 }
            ]
          },
          error: null
        };
      }
      return { data: opts.emptyStock ? [] : [
        { id: "s1", producto_id: "p1", almacen_id: "a", cantidad: 40, minimo: 0 },
        { id: "s2", producto_id: "p2", almacen_id: "a", cantidad: 25, minimo: 0 }
      ], error: null };
    }
  };
  window.__BC_TRANSFER_STOCK_CONFIRMED__ = true;
  window.__BC_TRANSFER_STOCK_USER_ID__ = "owner-fixture";
  window.__BC_TRANSFER_STOCK_SNAPSHOT__ = null;
  window._cache = {
    productos: [
      { id: "p1", nombre: "Producto 1", activo: true },
      { id: "p2", nombre: "Producto 2", activo: true }
    ],
    almacenes: [{ id: "a", nombre: "La Cueva" }, { id: "b", nombre: "Tu mejor opción" }],
    stock: [
      { producto_id: "p1", almacen_id: "a", cantidad: 40 },
      { producto_id: "p2", almacen_id: "a", cantidad: 25 }
    ]
  };
  // The direct Supabase catalog is independent from the local cache. Tests
  // can empty _cache to simulate an incomplete offline snapshot.
  window.__supabaseProductRows = window._cache.productos.map((product) => ({ ...product }));
  window.productosOperativos = (rows) => rows;
  window.stockDisponibleOrigen = (productId, warehouseId) => {
    const rows = Array.isArray(window.__BC_TRANSFER_STOCK_SNAPSHOT__)
      ? window.__BC_TRANSFER_STOCK_SNAPSHOT__
      : window._cache.stock;
    const row = rows.find((item) => String(item.producto_id) === String(productId) && String(item.almacen_id) === String(warehouseId));
    return row ? { cantidad: row.cantidad, aproximado: false } : { cantidad: 0, aproximado: false };
  };
  window._usuarioActualId = opts.owner || 'owner-fixture';
  window.tienePermiso = () => !opts.denyInitially;
  if (opts.db) {
    window.indexedDB=opts.db;
    const offline=fs.readFileSync(path.join(__dirname,"../public/js/offline.js"),"utf8");
    // Use the real snapshot/IndexedDB implementation, not a mocked local list.
    window.eval(offline.slice(offline.indexOf('const IDB_NAME'),offline.indexOf('const _estadoCacheClaves'))+'\nfunction usuarioIdParaCola(){return window._usuarioActualId;}');
    const remember=window.bcOfflineRememberRpcSnapshot;
    window.bcOfflineRememberRpcSnapshot=async(...args)=>{const ok=await remember(...args);window.__recipientWrites++;return ok;};
  }
  window.confirm = () => true;
  window.__transferCalls = [];
  window.ejecutarOperacion = async (type, payload, uiSummary) => {
    window.__transferCalls.push({ type, payload, uiSummary });
    return { ok: true, offline: !!opts.offline, data: "transfer-test-id", operacion: {creado_en:'2026-12-09T13:29:00Z'} };
  };
  window.refrescarTransferencias = async () => {};
  window.refrescarStockYSelects = async () => {};
  window.refrescarAlmacenes = async () => {};
  const receiptSource=fs.readFileSync(path.join(__dirname,"../public/js/offline.js"),"utf8");
  window.eval(receiptSource.slice(receiptSource.indexOf('function bcPendingName('),receiptSource.indexOf('function bcPendingErrorText(')));
  window.eval(MULTIPLE_SOURCE);
  window.eval(SOURCE);
  t.after(async () => { await new Promise(resolve => setImmediate(resolve)); window.close(); });
  return { window, dom };
}

test("Paso 4: los botones Nueva Transferencia y Nueva Compra se montan en Movimientos", (t) => {
  const { window } = setup(t);
  assert.equal(window.__BC165_verify().newTransfer, true);
  assert.equal(window.__BC165_verify().newPurchase, true);
  assert.equal(window.__BC165_verify().purchaseTabHidden, true, "Compras debe abrirse desde Movimientos y no como pestaña independiente");
  assert.equal(window.document.querySelector('.tab-btn[data-tab="compras"]'), null);
  const css = window.document.getElementById("bc165-css").textContent;
  assert.match(css, /\.bc165-actions\{display:flex/);
  assert.match(css, /flex:0 0 auto/);
  assert.doesNotMatch(css, /\.bc165-actions\{[^}]*flex:1 0 100%/);
  assert.match(css, /#tab-transferencias/);
  assert.match(css, /#tab-compras/);
});

test("Transferencias: el modal usa el panel múltiple real y conserva oculto el formulario heredado", (t) => {
  const { window } = setup(t);
  const originalPanel = window.document.getElementById("tab-transferencias");
  const originalForm = window.document.getElementById("form-transferencia");
  let legacySubmitCalls = 0;
  originalForm.addEventListener("submit", (event) => { event.preventDefault(); legacySubmitCalls += 1; });

  window.document.querySelector('[data-bc165="transferencias"]').click();
  const modal = window.document.getElementById("bc165-overlay");
  assert.ok(modal, "el modal debe abrirse");
  const panel = modal.querySelector("#movimiento-multiple-panel");
  assert.ok(panel, "el modal debe contener el panel de transferencia múltiple");
  assert.ok(panel.querySelector("#mov-multiple-origen"));
  assert.ok(panel.querySelector("#mov-multiple-destino"));
  assert.ok(panel.querySelector("#mov-multiple-producto"));
  assert.ok(panel.querySelector("#mov-multiple-cantidad"));
  assert.ok(panel.querySelector("#mov-multiple-lineas"));
  assert.match(panel.textContent, /Se registra una sola transferencia/);
  assert.equal(modal.querySelector("#form-transferencia"), null, "el flujo individual no debe mostrarse en el modal");
  assert.equal(originalPanel.querySelector("#form-transferencia"), originalForm);
  assert.equal(originalForm.style.display, "none", "el formulario heredado permanece oculto");
  assert.equal(originalPanel.parentElement.id, "panel-root");

  originalForm.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
  assert.equal(legacySubmitCalls, 1, "el nodo heredado conserva sus listeners");
  modal.querySelector(".bc165-close").click();
  assert.equal(window.document.getElementById("bc165-overlay"), null);
  assert.equal(originalPanel.querySelector("#movimiento-multiple-panel"), panel, "el panel múltiple vuelve al panel original");
  assert.equal(originalPanel.querySelector("#form-transferencia"), originalForm);
  assert.equal(originalPanel.parentElement.id, "panel-root");
});test("Paso 4: abrir Nueva Compra dispara la carga de catálogo e historial", async (t) => {
  const { window } = setup(t);
  let calls = 0;
  window.__BC_COMPRAS_ACTIVAR = async () => { calls += 1; };
  window.document.querySelector('[data-bc165="compras"]').click();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(calls, 1, "el modal debe activar la carga al abrirse");
});

test("Paso 4: abrir Nueva Compra muestra el formulario dentro del mismo modal identificable", (t) => {
  const { window } = setup(t);
  window.document.querySelector('[data-bc165="compras"]').click();
  const modal = window.document.getElementById("bc165-overlay");
  assert.ok(modal);
  assert.ok(modal.querySelector("#tab-compras"));
  assert.ok(modal.querySelector("#compra-multiple-confirmar"));
  assert.equal(modal.querySelector("#tab-compras").style.getPropertyValue("display"), "block");
  assert.equal(modal.querySelector("#tab-compras").style.getPropertyPriority("display"), "important");
  const css = window.document.getElementById("bc165-css").textContent;
  assert.match(css, /\.bc165-overlay #tab-compras/);
  modal.querySelector(".bc165-close").click();
  assert.equal(window.document.getElementById("tab-compras").parentElement.id, "panel-root");
  assert.equal(window.document.getElementById("tab-compras").style.getPropertyValue("display"), "none");
});

test("Transferencias: el cargador incluye el módulo múltiple antes del modal y el Service Worker lo precarga", () => {
  const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  const sw = fs.readFileSync(path.join(__dirname, "..", "public", "service-worker.js"), "utf8");
  const multiple = app.indexOf('"movimiento-multiple.js"');
  const modal = app.indexOf('"hotfix-16-5-movimientos-operaciones-flotantes-20260902.js"');
  const purchaseRepair = app.indexOf('"hotfix-17-5-compra-modal-controls-20260903.js"');
  assert.notEqual(multiple, -1, "app.js debe cargar el módulo de transferencias múltiples");
  assert.ok(multiple < modal, "el panel múltiple debe existir antes de inicializar el modal");
  assert.ok(modal < purchaseRepair, "el módulo del modal debe cargarse antes de su reparador");
  assert.match(sw, /movimiento-multiple\.js\?v=20261225\.2/);
});
test("Transferencias: el selector de almacenes se llena desde caché sin esperar productos ni existencias", async (t) => {
  const { window } = setup(t);
  const origin = window.document.getElementById("mov-multiple-origen");
  const destination = window.document.getElementById("mov-multiple-destino");
  origin.innerHTML = '<option value="">Seleccionar origen</option>';
  destination.innerHTML = '<option value="">Seleccionar destino</option>';

  let warehouseLoads = 0;
  let legacyProductLoads = 0;
  let refreshStarted = false;
  let finishRefresh;
  window.refrescarAlmacenes = async () => { warehouseLoads++; };
  window.refrescarStockYSelects = async () => { legacyProductLoads++; };
  window.__BC_MOVIMIENTO_MULTIPLE_REFRESH__ = () => {
    refreshStarted = true;
    return new Promise(resolve => { finishRefresh = resolve; });
  };

  window.document.querySelector('[data-bc165="transferencias"]').click();

  assert.deepEqual(
    Array.from(origin.options).filter(option => option.value).map(option => option.value),
    ["a", "b"],
    "el almacén de origen debe estar disponible sin esperar la red"
  );
  assert.deepEqual(
    Array.from(destination.options).filter(option => option.value).map(option => option.value),
    ["a", "b"],
    "el almacén de destino debe estar disponible sin esperar la red"
  );
  assert.equal(warehouseLoads, 0, "la caché caliente debe evitar una consulta de almacenes");
  assert.equal(legacyProductLoads, 0, "no se debe cargar el selector heredado oculto");

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(refreshStarted, true, "el refresco de productos y stock puede continuar en segundo plano");
  if (finishRefresh) finishRefresh();
});
test("Transferencias: seleccionar primero y definir cantidades después registra una sola operación", async (t) => {
  const { window } = setup(t);
  window.document.querySelector('[data-bc165="transferencias"]').click();
  const modal = window.document.getElementById("bc165-overlay");
  const panel = modal.querySelector("#movimiento-multiple-panel");
  panel.querySelector("#mov-multiple-origen").value = "a";
  panel.querySelector("#mov-multiple-destino").value = "b";
  const receiver = panel.querySelector("#mov-multiple-recibido-por");
  for (let attempt = 0; attempt < 30 && receiver.options.length < 2; attempt++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.ok(receiver.options.length >= 2, "el catálogo debe cargar responsables activos");
  receiver.value = "receiver-1";

  for (const id of ["p1", "p2"]) {
    const checkbox = panel.querySelector('[data-mov-select="' + id + '"]');
    assert.ok(checkbox, "el selector debe mostrar " + id);
    checkbox.checked = true;
    checkbox.dispatchEvent(new window.Event("change", { bubbles: true }));
  }
  assert.equal(panel.querySelectorAll('[data-mov-select]:checked').length, 2);
  panel.querySelector("#mov-transfer-next").click();
  assert.equal(panel.querySelector("#mov-transfer-step-details").hidden, false);
  panel.querySelector('[data-mov-quantity="p1"]').value = "2";
  panel.querySelector('[data-mov-quantity="p2"]').value = "3";
  assert.equal(window.__BC_MOVIMIENTO_MULTIPLE_STATE__().lineas.length, 2);

  panel.querySelector("#mov-multiple-confirmar").click();
  for (let attempt = 0; attempt < 30 && window.__transferCalls.length === 0; attempt++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(window.__transferCalls.length, 1, "la lista completa debe usar una sola operación");
  assert.equal(window.__transferCalls[0].type, "transferencia");
  assert.deepEqual(
    JSON.parse(JSON.stringify(window.__transferCalls[0].payload.p_lineas.map((x) => [x.producto_id, x.cantidad]))),
    [["p1", 2], ["p2", 3]]
  );
  assert.equal(window.__transferCalls[0].payload.p_origen_id, "a");
  assert.equal(window.__transferCalls[0].payload.p_destino_id, "b");
  assert.equal(window.__transferCalls[0].payload.p_recibido_por, "receiver-1");
  await settle(()=>!!panel.querySelector("#mov-transfer-share-btn"));
  assert.match(panel.querySelector("#mov-multiple-msg").textContent, /una sola operación/);
  assert.ok(panel.querySelector("#mov-transfer-share-btn"), "el comprobante solo aparece tras registrar la transferencia");
  assert.match(panel.querySelector("#mov-transfer-share").textContent, /Compartir por WhatsApp/);
});


test("Transferencias: el comprobante conserva todas las líneas cuando el servidor devuelve un recibo incompleto", async t => {
  const { window } = setup(t);
  window.document.querySelector('[data-bc165="transferencias"]').click();
  const panel = window.document.querySelector("#bc165-overlay #movimiento-multiple-panel");
  panel.querySelector("#mov-multiple-origen").value = "a";
  panel.querySelector("#mov-multiple-destino").value = "b";
  const receiver = panel.querySelector("#mov-multiple-recibido-por");
  for (let attempt = 0; attempt < 30 && receiver.options.length < 2; attempt++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  receiver.value = "receiver-1";
  const originalRpc = window.client.rpc.bind(window.client);
  window.client.rpc = async (name, ...args) => {
    if (name === "obtener_transferencia_compartir") {
      window.__shareRpcCalls++;
      return { data: {
        fecha: "2026-11-21T10:00:00.000Z",
        almacen: "Tu mejor opción",
        recibe: "Sheila Dependienta",
        lineas: [{ producto_id: "p1", nombre: "Producto 1", cantidad: 2 }]
      }, error: null };
    }
    return originalRpc(name, ...args);
  };
  for (const id of ["p1", "p2"]) {
    const checkbox = panel.querySelector('[data-mov-select="' + id + '"]');
    assert.ok(checkbox, "el selector debe mostrar " + id);
    checkbox.checked = true;
    checkbox.dispatchEvent(new window.Event("change", { bubbles: true }));
  }
  panel.querySelector("#mov-transfer-next").click();
  panel.querySelector('[data-mov-quantity="p1"]').value = "2";
  panel.querySelector('[data-mov-quantity="p2"]').value = "3";
  panel.querySelector("#mov-multiple-confirmar").click();
  await settle(() => !!panel.querySelector("#mov-transfer-receipt-preview"));
  const preview = panel.querySelector("#mov-transfer-receipt-text");
  assert.ok(preview, "el mensaje completo debe permanecer visible");
  assert.match(preview.textContent, /2 Producto 1/);
  assert.match(preview.textContent, /3 Producto 2/);
  assert.equal(window.__shareRpcCalls, 1);
  const share = panel.querySelector("#mov-transfer-share-btn");
  assert.ok(share, "el botón de compartir permanece disponible");
  const sharedText = new URL(share.href).searchParams.get("text") || "";
  assert.match(sharedText, /2 Producto 1/);
  assert.match(sharedText, /3 Producto 2/);
});

test("Transferencias: permisos y disponibilidad de stock se validan antes de enviar", (t) => {
  const { window } = setup(t);
  window.document.querySelector('[data-bc165="transferencias"]').click();
  const panel = window.document.querySelector("#bc165-overlay #movimiento-multiple-panel");
  panel.querySelector("#mov-multiple-origen").value = "a";
  panel.querySelector("#mov-multiple-destino").value = "b";
  panel.querySelector("#mov-multiple-producto").value = "p1";
  panel.querySelector("#mov-multiple-cantidad").value = "41";
  panel.querySelector("#mov-multiple-add").click();
  assert.equal(window.__BC_MOVIMIENTO_MULTIPLE_STATE__().lineas.length, 0, "no debe aceptar más unidades que el stock");
  assert.match(panel.querySelector("#mov-multiple-msg").textContent, /Stock insuficiente/);
  panel.querySelector("#mov-multiple-cantidad").value = "2";
  panel.querySelector("#mov-multiple-add").click();
  window.tienePermiso = () => false;
  panel.querySelector("#mov-multiple-confirmar").click();
  assert.equal(window.__transferCalls.length, 0, "no debe ejecutar RPC sin permiso");
  assert.match(panel.querySelector("#mov-multiple-msg").textContent, /no tiene permiso/i);
});

test("Transferencias regresión: reintentos del modal no sacan ni duplican el panel múltiple", (t) => {
  const { window } = setup(t);
  const originalPanel = window.document.getElementById("tab-transferencias");
  const multiPanel = window.document.getElementById("movimiento-multiple-panel");
  const legacyForm = window.document.getElementById("form-transferencia");
  window.document.querySelector('[data-bc165="transferencias"]').click();
  let modal = window.document.getElementById("bc165-overlay");
  assert.equal(modal.querySelector("#movimiento-multiple-panel"), multiPanel);
  const delays = window.__BC165_runPendingTimers();
  assert.ok(delays.includes(300));
  modal = window.document.getElementById("bc165-overlay");
  assert.equal(modal.querySelectorAll("#movimiento-multiple-panel").length, 1);
  assert.equal(modal.querySelector("#form-transferencia"), null);
  assert.equal(originalPanel.querySelector("#form-transferencia"), legacyForm);
  modal.querySelector(".bc165-close").click();
  assert.equal(originalPanel.querySelector("#movimiento-multiple-panel"), multiPanel);
  assert.equal(originalPanel.querySelector("#form-transferencia"), legacyForm);
});test("Paso 4 regresión: reintentos de inicialización no vacían un modal de compra abierto", (t) => {
  const { window } = setup(t);
  window.document.querySelector('[data-bc165="compras"]').click();
  let modal = window.document.getElementById("bc165-overlay");
  assert.ok(modal.querySelector("#compra-multiple-confirmar"), "el formulario de compra debe estar en el modal antes del reintento");

  window.__BC165_runPendingTimers();
  modal = window.document.getElementById("bc165-overlay");
  assert.ok(modal, "el modal debe permanecer abierto");
  assert.ok(modal.querySelector("#compra-multiple-confirmar"), "la inicialización repetida no debe ocultar ni sacar el formulario");
  assert.equal(modal.querySelector("#tab-compras").classList.contains("bc165-placeholder"), false,
    "el panel de compra activo nunca debe volver al estado placeholder");

  modal.querySelector(".bc165-close").click();
  assert.equal(window.document.getElementById("tab-compras").parentElement.id, "panel-root",
    "el panel debe volver a su padre original al cerrar");
});


test("Transferencias: recupera catálogos y rellena el panel múltiple al abrir", async (t) => {
  const { window } = setup(t);
  window._cache.productos = [];
  window._cache.almacenes = [];
  window.__BC_STOCK_CONFIRMED__ = false;
  ["mov-multiple-origen", "mov-multiple-destino", "mov-multiple-producto"].forEach((id) => {
    window.document.getElementById(id).innerHTML = '<option value="">Selecciona…</option>';
  });
  let warehouseLoads = 0, productLoads = 0;
  window.refrescarAlmacenes = async () => {
    warehouseLoads++;
    window._cache.almacenes = [{ id: "a", nombre: "La Cueva" }, { id: "b", nombre: "Tu mejor opción" }];
  };
  window.refrescarStockYSelects = async () => {
    productLoads++;
    window._cache.productos = [{ id: "p1", nombre: "Producto 1", activo: true }];
    window.__BC_STOCK_CONFIRMED__ = true;
  };
  window.document.querySelector('[data-bc165="transferencias"]').click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(warehouseLoads, 1);
  assert.equal(productLoads, 0, "el modal múltiple no debe activar el selector de productos heredado");
  const activePanel = window.document.querySelector("#bc165-overlay #movimiento-multiple-panel");
  assert.ok(activePanel, "el modal debe conservar un único panel de transferencia activo");
  assert.equal(activePanel.querySelectorAll("#mov-multiple-origen option[value='a']").length, 1);
  assert.equal(activePanel.querySelectorAll("#mov-multiple-destino option[value='b']").length, 1);
  assert.equal(activePanel.querySelectorAll("#mov-multiple-producto option[value='p1']").length, 1);
  const feedback = window.document.querySelector(".bc165-feedback");
  assert.ok(!feedback || feedback.hidden || !feedback.textContent);
});test("Transfer picker keeps products visible with zero stock and falls back when optional catalog columns are missing", async (t) => {
  const { window } = setup(t, { catalogOptionalMissing: true, emptyStock: true });
  await new Promise((resolve) => setTimeout(resolve, 0));
  window._cache.stock = [];
  const origin = window.document.getElementById("mov-multiple-origen");
  origin.value = "a";
  origin.dispatchEvent(new window.Event("change", { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const picker = window.document.getElementById("mov-transfer-product-picker");
  const item = picker.querySelector('[data-mov-select="p1"]');
  assert.ok(item, "a product with zero origin stock must remain selectable");
  assert.match(picker.textContent, /Disponible: 0/);
  assert.ok(window.__directProductCatalogReads >= 2, "the base catalog query must be retried after optional-column failure");
  item.checked = true;
  item.dispatchEvent(new window.Event("change", { bubbles: true }));
  assert.equal(window.document.getElementById("mov-transfer-next").disabled, false);
});
test("Transferencias: sin catálogos presenta el panel y explica el bloqueo sin habilitar el formulario individual", async (t) => {
  const { window } = setup(t);
  window._cache.productos = []; window._cache.almacenes = [];
  window.__supabaseProductRows = [];
  window.refrescarAlmacenes = undefined; window.refrescarStockYSelects = undefined; window.refrescarProductos = undefined;
  ["mov-multiple-origen", "mov-multiple-destino", "mov-multiple-producto"].forEach((id) => {
    window.document.getElementById(id).innerHTML = '<option value="">Selecciona…</option>';
  });
  window.document.querySelector('[data-bc165="transferencias"]').click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  const modal = window.document.getElementById("bc165-overlay");
  assert.ok(modal.querySelector("#movimiento-multiple-panel"));
  assert.equal(modal.querySelector("#form-transferencia"), null);
  assert.match(modal.querySelector(".bc165-feedback").textContent, /No se pudieron cargar los almacenes/);
});test("Paso 4: M49 preserves the daily jornada layout and removes legacy split wrappers", () => {
  const layout = fs.readFileSync(path.join(__dirname, "..", "public", "js", "m49-turnos-layout-definitivo.js"), "utf8");
  const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  assert.match(layout, /restoreBody/);
  assert.match(layout, /m33-session-grid/);
  assert.doesNotMatch(layout, /Mañana|Tarde|grid-template-columns/);
  assert.match(app, /\["m49-turnos-layout-definitivo\.js","49\.7"\]/);
});

const settle = async (predicate) => {
  for (let i=0;i<100;i++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve,10));
  }
  assert.ok(predicate(),"condition did not settle");
};

test("Transferencias: catálogo de receptores autorizado se conserva tras reiniciar sin red y se encola el receptor", async t => {
  const db = new IDBFactory();
  const first = setup(t,{db,owner:"owner-fixture"});
  const a = first.window;
  await a.__BC_MOVIMIENTO_MULTIPLE_REFRESH__();
  await settle(()=>a.document.querySelector("#mov-multiple-recibido-por").options.length===2);
  await settle(()=>a.__recipientWrites===1);
  const saved = await a.bcOfflineReadRpcSnapshot("listar_receptores_transferencia",{});
  assert.equal(saved.found,true);
  assert.deepEqual(JSON.parse(JSON.stringify(saved.data)),[{id:"receiver-1",nombre:"Sheila Dependienta"}]);

  // A second DOM has no in-memory personnel and no authenticated online session.
  const second = setup(t,{db,owner:"owner-fixture",offline:true});
  const w = second.window;
  w.document.querySelector('[data-bc165="transferencias"]').click();
  const panel=w.document.querySelector("#bc165-overlay #movimiento-multiple-panel");
  const receiver=panel.querySelector("#mov-multiple-recibido-por");
  await settle(()=>receiver.options.length===2&&!receiver.disabled);
  assert.equal(w.__recipientRpcCalls,0);
  assert.match(panel.querySelector("#mov-transfer-receiver-status").textContent,/Lista local/);
  receiver.value="receiver-1";
  panel.querySelector("#mov-multiple-origen").value="a";
  panel.querySelector("#mov-multiple-destino").value="b";
  const check=panel.querySelector('[data-mov-select="p1"]');
  check.checked=true;check.dispatchEvent(new w.Event("change",{bubbles:true}));
  panel.querySelector("#mov-transfer-next").click();
  panel.querySelector('[data-mov-quantity="p1"]').value="2";
  panel.querySelector("#mov-multiple-confirmar").click();
  await settle(()=>w.__transferCalls.length===1);
  assert.equal(w.__transferCalls[0].type,"transferencia");
  assert.equal(w.__transferCalls[0].payload.p_recibido_por,"receiver-1");
  await settle(()=>/guardada localmente/.test(panel.querySelector("#mov-multiple-msg").textContent));
  assert.match(panel.querySelector("#mov-multiple-msg").textContent,/guardada localmente/);
  await settle(()=>!!panel.querySelector("#mov-transfer-share-btn"));
  const share=panel.querySelector("#mov-transfer-share-btn");
  const receipt=decodeURIComponent(share.href.split("text=")[1]);
  assert.match(receipt,/Pendiente de sincronización/);
  assert.match(receipt,/Sheila Dependienta/);
  assert.match(receipt,/- 2 Producto 1/);
  assert.equal(w.__shareRpcCalls,0);
  assert.equal(w.__transferCalls[0].uiSummary.recibe,"Sheila Dependienta");
  assert.equal(w.__transferCalls[0].payload.ui_summary,undefined);

  // A separate account cannot reuse the saved catalog.
  const foreign = setup(t,{db,owner:"other-fixture",offline:true}).window;
  await settle(()=>/Sin copia local/.test(foreign.document.querySelector("#mov-transfer-receiver-status").textContent));
  assert.equal(foreign.document.querySelector("#mov-multiple-recibido-por").disabled,true);
  assert.equal(foreign.document.querySelector("#mov-multiple-recibido-por").options.length,1);
  assert.equal(foreign.__recipientRpcCalls,0);
});
test("Transferencias: permisos tardíos precargan catálogo y rechazo autorizado no restaura la lista anterior",async t=>{
  const db=new IDBFactory(), w=setup(t,{db,owner:"owner-fixture",denyInitially:true}).window;
  assert.equal(w.__recipientRpcCalls,0);
  w.tienePermiso=()=>true;
  w.dispatchEvent(new w.Event("bc:operational-context-ready"));
  await settle(()=>w.__recipientWrites===1);
  assert.equal(w.document.querySelector("#mov-multiple-recibido-por").options.length,2);
  w.__recipientReject=true;
  await w.__BC_MOVIMIENTO_MULTIPLE_REFRESH__();
  await settle(()=>w.__recipientWrites>=2);
  assert.equal(w.document.querySelector("#mov-multiple-recibido-por").disabled,true);
  Object.defineProperty(w.navigator,"onLine",{configurable:true,value:false});
  w.dispatchEvent(new w.Event("offline"));
  await settle(()=>/No hay responsables/.test(w.document.querySelector("#mov-transfer-receiver-status").textContent));
  assert.equal(w.document.querySelector("#mov-multiple-recibido-por").options.length,1);
});
test("Transferencias: respuesta tardía de otra cuenta no se instala ni se guarda",async t=>{
  const db=new IDBFactory(), w=setup(t,{db,owner:"owner-fixture",deferRecipients:true}).window;
  await settle(()=>typeof w.__finishRecipient==="function");
  w._usuarioActualId="other-fixture";
  Object.defineProperty(w.navigator,"onLine",{configurable:true,value:false});
  w.dispatchEvent(new w.Event("bc:operational-context-ready"));
  w.__finishRecipient({data:[{id:"secret-fixture",nombre:"No compartir"}],error:null});
  await settle(()=>/Sin copia local/.test(w.document.querySelector("#mov-transfer-receiver-status").textContent));
  assert.equal(w.document.querySelector("#mov-multiple-recibido-por").options.length,1);
  assert.equal(w.__recipientWrites,0);
  assert.equal(await w.bcOfflineReadRpcSnapshot("listar_receptores_transferencia",{}),null);
});
test("Transferencia con red lenta permite confirmar sin esperar el inventario ni duplicar la operación", async t => {
  const {window:w}=setup(t,{db:new IDBFactory(),owner:"owner-fixture"});
  await w.__BC_MOVIMIENTO_MULTIPLE_REFRESH__();
  w.document.querySelector('[data-bc165="transferencias"]').click();
  const panel=w.document.querySelector("#bc165-overlay #movimiento-multiple-panel");
  const receiver=panel.querySelector("#mov-multiple-recibido-por");
  await settle(()=>receiver.options.length===2&&!receiver.disabled);
  receiver.value="receiver-1";
  panel.querySelector("#mov-multiple-origen").value="a";
  panel.querySelector("#mov-multiple-destino").value="b";
  const check=panel.querySelector('[data-mov-select="p1"]');
  check.checked=true;
  check.dispatchEvent(new w.Event("change",{bubbles:true}));
  w.__BC_TRANSFER_STOCK_CONFIRMED__=false;
  w._cache.stock=[];
  w.client.rpc=()=>new Promise(()=>{});
  panel.querySelector("#mov-transfer-next").click();
  assert.match(panel.querySelector("#mov-multiple-lineas").textContent,/Stock pendiente de validar/);
  panel.querySelector('[data-mov-quantity="p1"]').value="27";
  const confirm=panel.querySelector("#mov-multiple-confirmar");
  confirm.click();
  confirm.click();
  assert.equal(w.__transferCalls.length,1);
  assert.equal(w.__transferCalls[0].payload.p_lineas[0].cantidad,27);
});
