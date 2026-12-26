"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const fs = require("node:fs");
const path = require("node:path");

const SOURCE = fs.readFileSync(
  path.join(__dirname, "..", "public", "js", "m51-movimientos-centro.js"),
  "utf8"
);

const FIXTURES = [
  { producto: "Agua", usuario: "Dueño", tipo: "compra", almacen: "Principal", almacen_id: "alm-1", operacion_id: "op-compra-1", fecha: "2026-10-20T10:00:00Z", cantidad: 10, costo_unitario: 2 },
  { producto: "Agua", usuario: "Dueño", tipo: "venta", almacen: "Principal", almacen_id: "alm-1", operacion_id: "op-venta-1", fecha: "2026-10-20T11:00:00Z", cantidad: 2, costo_unitario: 2 },
  { producto: "Azúcar", usuario: "Dueño", tipo: "venta", almacen: "Reserva", almacen_id: "alm-2", operacion_id: "op-venta-2", fecha: "2026-10-21T12:00:00Z", cantidad: 1, costo_unitario: 3 },
  { producto: "Harina", usuario: "Dueño", tipo: "vale", almacen: "Principal", almacen_id: "alm-1", operacion_id: "op-vale-1", fecha: "2026-10-22T13:00:00Z", cantidad: 1 }
];

async function waitFor(predicate, timeout = 1200) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return Boolean(predicate());
}

function setup(t, fixtures = FIXTURES, pendingSummaryMove = null) {
  const dom = new JSDOM(
    "<!doctype html><html lang='es'><head></head><body>" +
    "<section id='tab-movimientos' class='tab-panel visible'>" +
      "<div class='pendientes-header'><h3>Movimientos</h3><span id='mov-conn-info'></span></div>" +
      "<div class='mando-filtros'>" +
        "<input id='mov-filtro-desde' type='date' value='2026-10-20'>" +
        "<input id='mov-filtro-hasta' type='date' value='2026-10-22'>" +
        "<select id='mov-filtro-almacen'>" +
          "<option value=''>Todos los almacenes</option>" +
          "<option value='alm-1'>Principal</option><option value='alm-2'>Reserva</option>" +
        "</select>" +
        "<select id='mov-filtro-tipo'>" +
          "<option value=''>Todos los tipos</option><option value='compra'>Compra</option>" +
          "<option value='venta'>Venta</option><option value='vale'>Vale</option>" +
        "</select>" +
        "<button type='button' id='mov-refrescar-btn'>Aplicar</button>" +
      "</div>" +
      "<div id='mov-detalle'></div>" +
    "</section></body></html>",
    { url: "https://battlecruiser-movements.test/", runScripts: "outside-only", pretendToBeVisual: true }
  );
  const { window } = dom;
  const rpcCalls = [];
  window.tienePermiso = () => true;
  window.poblarSelectAlmacenes = () => {};
  window.money = (value) => Number(value || 0).toFixed(2);
  window.fechaHora = (value) => String(value || "");
  window.client = {
    rpc: async (name, params) => {
      rpcCalls.push({ name, params: { ...params } });
      if (name !== "movimientos_producto") return { data: [], error: null };
      const rows = fixtures.filter((row) => {
        const typeMatches = !params.p_tipo ||
          (params.p_tipo === "movimiento_interno"
            ? row.tipo === "transferencia_salida" || row.tipo === "transferencia_entrada"
            : params.p_tipo === "baja"
              ? row.tipo === "baja" || row.tipo === "merma"
              : row.tipo === params.p_tipo);
        return typeMatches &&
          (!params.p_almacen_id || row.almacen_id === params.p_almacen_id) &&
          (!params.p_desde || row.fecha.slice(0, 10) >= params.p_desde) &&
          (!params.p_hasta || row.fecha.slice(0, 10) <= params.p_hasta);
      });
      return { data: rows.map((row) => ({ ...row })), error: null };
    }
  };
  window.setTimeout = (callback) => { callback(); return 1; };
  if (pendingSummaryMove) window.__BC_M51_PENDING_SUMMARY_MOVE = pendingSummaryMove;
  window.eval(SOURCE);
  window.document.dispatchEvent(new window.Event("DOMContentLoaded"));
  t.after(() => window.close());
  return { window, dom, rpcCalls };
}

function visibleRows(window) {
  return Array.from(window.document.querySelectorAll("#mov-detalle .bc-m51-card"))
    .map((row) => row.textContent.replace(/\s+/g, " ").trim());
}

test("Paso 4 movimientos: filtrar por tipo y almacén envía los parámetros correctos y muestra solo el resultado", async (t) => {
  const c = setup(t);
  const { window } = c;
  assert.ok(await waitFor(() => visibleRows(window).length === 4),
    "la carga inicial debe pintar los cuatro movimientos fixture");
  window.document.getElementById("mov-filtro-almacen").value = "alm-1";
  window.document.getElementById("mov-filtro-tipo").value = "compra";
  window.document.getElementById("mov-refrescar-btn").click();
  assert.ok(await waitFor(() => visibleRows(window).length === 1),
    "tipo=venta y almacén Principal deben mostrar una sola fila");
  const latest = c.rpcCalls.filter((call) => call.name === "movimientos_producto" && call.params.p_tipo === "compra" && call.params.p_almacen_id === "alm-1").at(-1);
  assert.ok(latest);
  assert.equal(latest.params.p_tipo, "compra");
  assert.equal(latest.params.p_almacen_id, "alm-1");
  assert.match(visibleRows(window)[0], /Agua/);
  assert.match(visibleRows(window)[0], /Compra/);
  assert.doesNotMatch(window.document.getElementById("mov-detalle").textContent, /Azúcar|Harina/);
});

test("Paso 4 movimientos: Limpiar restablece filtros y recupera la lista completa", async (t) => {
  const { window } = setup(t);
  assert.ok(await waitFor(() => visibleRows(window).length === 4));
  window.document.getElementById("mov-filtro-almacen").value = "alm-1";
  window.document.getElementById("mov-filtro-tipo").value = "compra";
  window.document.getElementById("mov-refrescar-btn").click();
  assert.ok(await waitFor(() => visibleRows(window).length === 1));
  window.document.getElementById("mov-limpiar-btn").click();
  assert.ok(await waitFor(() => visibleRows(window).length === 4),
    "Limpiar debe recargar los cuatro movimientos fixture");
  assert.equal(window.document.getElementById("mov-filtro-almacen").value, "");
  assert.equal(window.document.getElementById("mov-filtro-tipo").value, "");
  assert.equal(window.document.getElementById("mov-buscar").value, "");
});

test("Paso 4 movimientos: búsqueda se aplica a los datos cargados y muestra estado vacío recuperable", async (t) => {
  const { window } = setup(t);
  assert.ok(await waitFor(() => visibleRows(window).length === 4));
  const search = window.document.getElementById("mov-buscar");
  search.value = "azúcar";
  search.dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.equal(visibleRows(window).length, 1);
  assert.match(visibleRows(window)[0], /Azúcar/);
  search.value = "no-existe-fixture";
  search.dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.match(window.document.getElementById("mov-detalle").textContent, /No encontramos movimientos para los filtros seleccionados/i);
  assert.ok(window.document.getElementById("mov-empty-clear"),
    "el estado vacío ofrece una ruta para limpiar filtros");
});

test("Paso 4 movimientos: rango Desde/Hasta filtra días frontera y envía ambos parámetros", async (t) => {
  const c = setup(t);
  const { window, rpcCalls } = c;
  assert.ok(await waitFor(() => visibleRows(window).length === 4),
    "la carga inicial debe pintar los cuatro movimientos fixture");
  window.document.getElementById("mov-filtro-desde").value = "2026-10-20";
  window.document.getElementById("mov-filtro-hasta").value = "2026-10-20";
  window.document.getElementById("mov-refrescar-btn").click();
  assert.ok(await waitFor(() => visibleRows(window).length === 2),
    "el intervalo de un solo día debe incluir todos los movimientos de ese día y excluir los posteriores");
  const latest = rpcCalls.filter((call) => call.name === "movimientos_producto" && call.params.p_desde === "2026-10-20" && call.params.p_hasta === "2026-10-20").at(-1);
  assert.ok(latest);
  assert.equal(latest.params.p_desde, "2026-10-20");
  assert.equal(latest.params.p_hasta, "2026-10-20");
  assert.match(visibleRows(window)[0], /Agua/);
  assert.doesNotMatch(window.document.getElementById("mov-detalle").textContent, /Azúcar|Harina/);
});


test("Paso 4: Historial agrupa movimientos por fecha y almacén", async (t) => {
  const fixtures = [
    { producto: "Compra La Cueva", usuario: "Dueño", tipo: "compra", almacen: "La Cueva", almacen_id: "alm-1", operacion_id: "op-cueva", fecha: "2026-10-20T14:00:00Z", cantidad: 2, costo_unitario: 2 },
    { producto: "Venta Reserva", usuario: "Dueño", tipo: "venta", almacen: "Reserva", almacen_id: "alm-2", operacion_id: "op-reserva", fecha: "2026-10-20T15:00:00Z", cantidad: -1, costo_unitario: 3 },
    { producto: "Compra día siguiente", usuario: "Dueño", tipo: "compra", almacen: "La Cueva", almacen_id: "alm-1", operacion_id: "op-cueva-next", fecha: "2026-10-21T14:00:00Z", cantidad: 1, costo_unitario: 2 }
  ];
  const { window } = setup(t, fixtures);
  const historyButton = window.document.getElementById("mov-view-history");
  assert.ok(historyButton, "Historial debe estar disponible");
  historyButton.click();
  const detail = window.document.getElementById("mov-detalle");
  assert.ok(await waitFor(() => detail.querySelectorAll(".bc-m51-card").length === 3),
    "Historial debe cargar todas las operaciones de las fechas de prueba");
  const dayOne = detail.querySelector('.bc-m51-group-collapsible[data-day="2026-10-20"]');
  const dayTwo = detail.querySelector('.bc-m51-group-collapsible[data-day="2026-10-21"]');
  assert.ok(dayOne && dayTwo, "las fechas deben conservar grupos independientes");
  assert.equal(dayOne.querySelectorAll(".bc-m51-warehouse-group").length, 2);
  assert.match(dayOne.querySelector('[data-warehouse="alm-1"]').textContent, /Compra La Cueva/);
  assert.doesNotMatch(dayOne.querySelector('[data-warehouse="alm-1"]').textContent, /Venta Reserva/);
  assert.match(dayOne.querySelector('[data-warehouse="alm-2"]').textContent, /Venta Reserva/);
  assert.equal(dayTwo.querySelectorAll(".bc-m51-warehouse-group").length, 1);
  assert.match(dayTwo.textContent, /Compra día siguiente/);
});

test("Paso 4 R9: navegación del resumen busca por ID y abre el detalle en Historial autorizado", async (t) => {
  const fixture = {
    producto: "Harina",
    usuario: "Dueño",
    tipo: "transferencia_salida",
    almacen: "La Cueva",
    almacen_id: "alm-la-cueva",
    operacion_id: "transfer-summary-001",
    fecha: "2026-08-15T11:00:00Z",
    cantidad: 2,
    costo_unitario: 3
  };
  const { window, rpcCalls } = setup(t, [fixture], {
    tipo: "transferencia",
    id: "transfer-summary-001"
  });
  assert.ok(await waitFor(() => window.document.querySelector("#mov-detalle .bc-m51-card.is-selected")),
    "debe seleccionar la transferencia identificada por el resumen");
  assert.ok(await waitFor(() => window.document.getElementById("tab-movimientos").classList.contains("bc-m51-detail-open")),
    "debe abrir el panel de detalle");
  assert.equal(window.document.getElementById("mov-filtro-desde").value, "");
  assert.equal(window.document.getElementById("mov-filtro-hasta").value, "");
  assert.equal(window.document.getElementById("mov-buscar").value, "transfer-summary-001");
  assert.match(window.document.getElementById("mov-drawer-body").textContent, /transfer-summary-001/);
  assert.match(window.document.getElementById("mov-drawer-body").textContent, /Harina/);
  assert.ok(rpcCalls.some((call) => call.params.p_desde === null && call.params.p_hasta === null),
    "debe consultar historial sin los límites del día actual");
  assert.equal(window.__BC_M51_PENDING_SUMMARY_MOVE, null,
    "el traspaso de navegación se consume tras abrir el registro");
});

test("Paso 4 R9: navegación desde el resumen conserva el tipo y selecciona un vale por ID", async (t) => {
  const fixture = {
    producto: "Azúcar",
    usuario: "Dueño",
    tipo: "vale",
    almacen: "La Cueva",
    almacen_id: "alm-la-cueva",
    operacion_id: "vale-summary-001",
    fecha: "2026-08-16T12:00:00Z",
    cantidad: 1
  };
  const { window } = setup(t, [fixture], {
    tipo: "vale",
    id: "vale-summary-001"
  });
  assert.ok(await waitFor(() => window.document.querySelector("#mov-detalle .bc-m51-card.is-selected")),
    "debe seleccionar el vale por ID");
  assert.match(window.document.getElementById("mov-drawer-body").textContent, /vale-summary-001/);
  assert.match(window.document.getElementById("mov-drawer-body").textContent, /Azúcar/);
  assert.equal(window.document.getElementById("mov-filtro-tipo").value, "");
});


test("Paso 4 movimientos: la Dependienta ve cuatro categorías operativas y no clasifica una transferencia como venta", async (t) => {
  const fixtures = [
    { producto: "Aceite", usuario: "Dueño", tipo: "compra", almacen: "Principal", almacen_id: "alm-1", operacion_id: "op-compra-1", fecha: "2026-10-21T09:00:00Z", cantidad: 10, costo_unitario: 4 },
    { producto: "Café", usuario: "Dueño", tipo: "reinversion", almacen: "Principal", almacen_id: "alm-1", operacion_id: "op-reinvest-1", fecha: "2026-10-21T10:00:00Z", cantidad: 3, costo_unitario: 5 },
    { producto: "Malta", usuario: "Dueño", tipo: "baja", almacen: "Principal", almacen_id: "alm-1", operacion_id: "op-writeoff-1", fecha: "2026-10-21T11:00:00Z", cantidad: -2, costo_unitario: 2 },
    { producto: "Azúcar", usuario: "Dueño", tipo: "transferencia_salida", almacen: "Principal", almacen_id: "alm-1", operacion_id: "op-transfer-1", fecha: "2026-10-21T12:00:00Z", cantidad: -4, costo_unitario: 3 },
    { producto: "Azúcar", usuario: "Dueño", tipo: "transferencia_entrada", almacen: "Reserva", almacen_id: "alm-2", operacion_id: "op-transfer-1", fecha: "2026-10-21T12:00:00Z", cantidad: 4, costo_unitario: 3 },
    { producto: "Leche", usuario: "Dueño", tipo: "venta", almacen: "Principal", almacen_id: "alm-1", operacion_id: "op-pos-legacy", fecha: "2026-10-21T13:00:00Z", cantidad: -1, costo_unitario: 2 },
    { producto: "Harina", usuario: "Dueño", tipo: "vale", almacen: "Principal", almacen_id: "alm-1", operacion_id: "op-vale-legacy", fecha: "2026-10-21T14:00:00Z", cantidad: -1, costo_unitario: 1 }
  ];
  const { window, rpcCalls } = setup(t, fixtures);
  assert.ok(await waitFor(() => visibleRows(window).length === fixtures.length));
  const tipoSelect = window.document.getElementById("mov-filtro-tipo");
  const availableTypes = Array.from(tipoSelect.options).map((option) => option.value);
  assert.deepEqual(availableTypes, ["", "compra", "reinversion", "baja", "movimiento_interno", "cambio_precio"]);
  assert.doesNotMatch(tipoSelect.textContent, /Venta|Vale|Transferencia de salida|Transferencia de entrada/);

  const initialSummary = window.document.getElementById("mov-resumen-m51").textContent;
  assert.match(initialSummary, /Compras/);
  assert.match(initialSummary, /Reinversiones/);
  assert.match(initialSummary, /Bajas/);
  assert.match(initialSummary, /Traslados/);
  assert.doesNotMatch(initialSummary, /Movimientos internos/);
  assert.match(tipoSelect.textContent, /Traslados/);
  assert.doesNotMatch(tipoSelect.textContent, /Movimientos internos/);
  assert.doesNotMatch(initialSummary, /Ventas/);

  const scenarios = [
    { type: "compra", expected: 1, product: "Aceite" },
    { type: "reinversion", expected: 1, product: "Café" },
    { type: "baja", expected: 1, product: "Malta" },
    { type: "movimiento_interno", expected: 2, product: "Azúcar" }
  ];
  for (const scenario of scenarios) {
    tipoSelect.value = scenario.type;
    window.document.getElementById("mov-refrescar-btn").click();
    assert.ok(await waitFor(() => {
      const latest = rpcCalls.filter((call) => call.name === "movimientos_producto" && call.params.p_tipo === scenario.type).at(-1);
      return Boolean(latest) && visibleRows(window).length === scenario.expected;
    }), "el filtro " + scenario.type + " debe devolver las filas operativas esperadas");
    const latest = rpcCalls.filter((call) => call.name === "movimientos_producto" && call.params.p_tipo === scenario.type).at(-1);
    assert.equal(latest.params.p_tipo, scenario.type);
    assert.ok(visibleRows(window).every(row => row.includes(scenario.product)));
  }
  const transferCard = window.document.querySelector("#mov-detalle .bc-m51-card");
  assert.ok(transferCard, "el filtro interno debe dejar una transferencia visible");
  transferCard.click();
  const drawer = window.document.getElementById("mov-drawer-body").textContent;
  assert.match(drawer, /Movimiento interno/);
  assert.match(drawer, /Dirección/);
  assert.match(drawer, /Entrada|Salida/);
});
