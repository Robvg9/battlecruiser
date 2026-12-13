"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const SOURCE = fs.readFileSync(
  path.join(__dirname, "../public/js/jornada-owner-review.js"),
  "utf8"
);

const PRODUCT_ID = "12345678-1234-4234-9234-123456789abc";
const SESSION_ID = "session-bulk-costs";
const TURN_ID = "turn-bulk-costs";

function fixture(cost = null) {
  return {
    turno: {
      id: TURN_ID,
      almacen_nombre: "La Cueva",
      fecha: "2026-11-10",
      estado: "ABIERTO",
      estado_maestro: "ABIERTO",
      dias_turno: 1
    },
    sesiones: [{
      id: SESSION_ID,
      estado: "COMPLETADA",
      fecha: "2026-11-10",
      fecha_fin: "2026-11-10",
      salario_porcentaje: 5,
      efectivo: {},
      entregas_diarias: [],
      liquidacion: {
        faltan_cortes: false,
        calculable: false,
        ventas_estimadas: 100,
        ganancia_bruta_parcial: null,
        ganancia_bruta_es_total: false,
        costos_sin_cobertura: 1,
        costos_con_cobertura: 0,
        familias_total_costo: 1,
        familias_sin_precio: 0,
        familias_con_vendidas_negativas: 0,
        movimientos_posteriores_pendientes: 0,
        pendientes: {},
        movimientos_posteriores_corte: [],
        lineas: [{
          producto_id: PRODUCT_ID,
          nombre: "Producto de prueba",
          unidades_vendidas: 2,
          inventario_inicial: 3,
          inventario_final: 1,
          entradas: 0,
          salidas: 0,
          bajas_aprobadas: 0,
          precio_unitario: 50,
          importe_estimado: 100,
          costo_unitario_estimado: cost,
          costo_vendido_estimado: null,
          ganancia_bruta_estimada: null,
          margen_bruto_estimado: null
        }]
      }
    }]
  };
}

function setup(t, { adjustmentResult, reviewFixture = fixture, reviewFailsOn = 0 } = {}) {
  const dom = new JSDOM(
    "<!doctype html><html><head></head><body></body></html>",
    {
      url: "https://battlecruiser-bulk-costs.test/",
      runScripts: "outside-only",
      pretendToBeVisual: true
    }
  );
  const { window } = dom;
  const calls = [];
  let reviewCount = 0;

  window.confirm = () => true;
  window.client = {
    rpc: async (name, args) => {
      calls.push({ name, args });
      if (name === "bc7_previsualizar_reconciliacion_final_sucesora") {
        return { data: { has_reconciliation: false, reason: "NO_SUCCESSOR_RECEIPT" }, error: null };
      }
      if (name === "bc7_obtener_revision_jornada_rectificada") {
        reviewCount += 1;
        if (reviewFailsOn === reviewCount) {
          return { data: null, error: new Error("temporary refresh failure") };
        }
        return { data: reviewFixture(), error: null };
      }
      if(name==="bc7_guardar_momento_baja"||name==="bc7_guardar_tramos_precio_jornada")return {data:{ok:true},error:null};
      if (name === "bc7_ajustar_valores_producto_jornada") {
        return {
          data: adjustmentResult || {
            ok: true,
            productos_ajustados: args.p_ajustes.length,
            catalogo_modificado: false,
            valores_producto_persistidos: true
          },
          error: null
        };
      }
      return { data: null, error: new Error("Unexpected RPC: " + name) };
    }
  };

  window.eval(SOURCE);
  t.after(() => window.close());

  async function openEditor() {
    const loaded = await window.bcAbrirRevisionJornada(TURN_ID);
    assert.equal(loaded, true);
    const open = window.document.querySelector("[data-bcjr-open-bulk-costs]");
    assert.ok(open, "eligible completed Jornada exposes the bulk-cost action");
    open.click();
    const box = window.document.querySelector(".bcjr-values-modal");
    assert.ok(box, "bulk-cost editor opens");
    return box;
  }

  return { dom, window, calls, openEditor };
}

async function waitFor(assertion, timeoutMs = 1500) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (assertion()) return true;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  return Boolean(assertion());
}

test("bulk-cost save validates rows, sends one audited payload and closes only after refresh", async t => {
  const c = setup(t);
  const box = await c.openEditor();
  const input = box.querySelector("[data-bcjr-bulk-cost]");
  const save = box.querySelector("[data-bcjr-bulk-costs-save]");
  const reason = box.querySelector("[data-bcjr-bulk-reason]");

  input.value = "12.3456";
  reason.value = "Factura y hoja P.C. verificadas";
  save.click();

  assert.ok(await waitFor(() => !c.window.document.querySelector(".bcjr-values-modal")),
    "successful RPC plus successful refresh closes the list");

  const calls = c.calls.filter(call => call.name === "bc7_ajustar_valores_producto_jornada");
  assert.equal(calls.length, 1, "the entire batch is sent once");
  assert.equal(calls[0].args.p_turno_sesion_id, SESSION_ID);
  assert.equal(calls[0].args.p_ajustes.length, 1);
  assert.equal(JSON.stringify(calls[0].args.p_ajustes[0]), JSON.stringify({
    producto_id: PRODUCT_ID,
    precio_venta_unitario: null,
    costo_unitario: 12.3456
  }));
  assert.equal(calls[0].args.p_comentario, "Factura y hoja P.C. verificadas");
});

test("a confirmed save followed by a failed review refresh never offers a duplicate retry", async t => {
  const c = setup(t, { reviewFailsOn: 2 });
  const box = await c.openEditor();
  const input = box.querySelector("[data-bcjr-bulk-cost]");
  const save = box.querySelector("[data-bcjr-bulk-costs-save]");
  input.value = "15";
  box.querySelector("[data-bcjr-bulk-reason]").value = "Factura verificada del proveedor";
  save.click();

  assert.ok(await waitFor(() => box.querySelector("[data-bcjr-values-status]")?.textContent.includes("Los costos sí se guardaron")));
  assert.equal(save.disabled, true, "a saved batch remains locked even if the visual refresh fails");
  assert.equal(save.textContent, "Guardado");
  assert.equal(c.calls.filter(call => call.name === "bc7_ajustar_valores_producto_jornada").length, 1);
});

test("an unconfirmed RPC receipt blocks retry until the owner reopens the Jornada", async t => {
  const c = setup(t, { adjustmentResult: { ok: true, productos_ajustados: 0, catalogo_modificado: false, valores_producto_persistidos: true } });
  const box = await c.openEditor();
  const save = box.querySelector("[data-bcjr-bulk-costs-save]");
  box.querySelector("[data-bcjr-bulk-cost]").value = "20";
  box.querySelector("[data-bcjr-bulk-reason]").value = "Factura verificada del proveedor";
  save.click();

  assert.ok(await waitFor(() => save.textContent === "Resultado incierto"));
  assert.equal(save.disabled, true);
  assert.match(box.querySelector("[data-bcjr-values-status]").textContent, /no repitas el guardado/i);
  assert.equal(c.calls.filter(call => call.name === "bc7_ajustar_valores_producto_jornada").length, 1);
});

test("duplicate product rows are rejected before any RPC", async t => {
  const c = setup(t);
  const box = await c.openEditor();
  const original = box.querySelector("[data-bcjr-bulk-cost]");
  original.value = "10";
  const duplicate = original.cloneNode(true);
  duplicate.value = "11";
  original.parentElement.parentElement.after(
    Object.assign(c.window.document.createElement("tr"), {
      innerHTML: "<td>Duplicado</td><td></td><td></td>"
    })
  );
  box.querySelector("tbody tr:last-child td:nth-child(2)").appendChild(duplicate);
  box.querySelector("[data-bcjr-bulk-reason]").value = "Factura verificada del proveedor";
  box.querySelector("[data-bcjr-bulk-costs-save]").click();

  assert.match(box.querySelector("[data-bcjr-values-status]").textContent, /duplicados/i);
  assert.equal(c.calls.filter(call => call.name === "bc7_ajustar_valores_producto_jornada").length, 0);
});

test("overlapping price warnings and missing cost provide two product actions", async t => {
  const reviewFixture = () => {
    const data = fixture();
    const l = data.sesiones[0].liquidacion;
    l.salario_porcentaje = 5;
    l.familias_sin_precio = l.productos_vendidos_con_precio_faltante = 1;
    l.lineas[0].precio_unitario = 0;
    return data;
  };
  const { window } = setup(t, { reviewFixture });
  assert.equal(await window.bcAbrirRevisionJornada(TURN_ID), true);
  const card = [...window.document.querySelectorAll("details")].find(d =>
    d.querySelector("summary")?.textContent.includes("Validaciones pendientes"));
  assert.ok(card);
  assert.equal(card.querySelectorAll("li").length, 2);
  assert.match(card.textContent, /ganancia que ves es parcial/);
  const buttons = [...card.querySelectorAll("[data-bcjr-open-values]")];
  assert.deepEqual(buttons.map(b => b.textContent), ["Indicar precio real", "Indicar costo de compra"]);
  for (const b of buttons) assert.equal(b.dataset.product, PRODUCT_ID);
  buttons[0].click();
  const dialog=()=>window.document.querySelector(".bcjr-values-modal");
  assert.match(dialog().textContent,/Falta el precio de venta/);
  assert.equal(dialog().querySelector("[data-bcjr-value-cost]").disabled,true);
  buttons[1].click();
  assert.match(dialog().textContent,/Falta el costo de compra/);
  assert.equal(dialog().querySelector("[data-bcjr-value-price]").disabled,true);
  assert.equal(dialog().querySelector("[data-bcjr-value-cost]").disabled,false);
  assert.match(dialog().textContent,/Guardar no aprueba el turno/);
});

test("a counted price change exceeding total sales opens a balanced split and sends only audited quantities",async t=>{
  const reviewFixture=()=>{
    const d=fixture(100),s=d.sesiones[0],l=s.liquidacion;
    s.estado='CERRADA_OPERATIVAMENTE';
    Object.assign(l,{costos_sin_cobertura:0,salario_porcentaje:5,familias_sin_precio:1,productos_vendidos_con_precio_faltante:1});
    Object.assign(l.lineas[0],{nombre:'Refrescos Frutti',precio_unitario:300,importe_estimado:null,inventario_inicial:86,transferencias_entrada:156,inventario_final:230,inventario_final_original:230,unidades_vendidas:12,precio_cambios_aplicado:true,precio_tramos_inconsistentes:true,precio_cambios:[{precio_anterior:350,precio_nuevo:300,unidades_vendidas_precio_anterior:55}]});
    return d;
  };
  const {window,calls}=setup(t,{reviewFixture});
  await window.bcAbrirRevisionJornada(TURN_ID);
  const doc=window.document,card=doc.querySelector('[data-bcjr-issues]');
  assert.match(card.textContent,/Refrescos Frutti/);
  assert.match(card.textContent,/55.*350.*300/);
  assert.ok(card.querySelector('[data-bcjr-open-count]'));
  card.querySelector('[data-bcjr-open-tranches]').click();
  const fields=doc.querySelectorAll('[data-bcjr-qty]');
  assert.equal(fields.length,2);
  const fill=(i,n)=>{fields[i].value=n;fields[i].dispatchEvent(new window.Event('input',{bubbles:true}));};
  fill(0,13);
  assert.match(doc.querySelector('[data-bcjr-balance]').textContent,/Sobran/);
  doc.querySelector('[data-bcjr-tranches-reason]').value='Registro de prueba';
  doc.querySelector('[data-bcjr-tranches-save]').click();
  assert.ok(!calls.some(c=>c.name==='bc7_guardar_tramos_precio_jornada'));
  fill(0,5);fill(1,7);
  doc.querySelector('[data-bcjr-tranches-save]').click();
  const saved=calls.find(c=>c.name==='bc7_guardar_tramos_precio_jornada');
  assert.equal(saved.args.p_producto_id,PRODUCT_ID);
  assert.deepEqual(JSON.parse(JSON.stringify(saved.args.p_tramos)),[{cantidad:5,precio_unitario:350},{cantidad:7,precio_unitario:300}]);
  assert.ok(!calls.some(c=>c.name==='bc7_resolver_revision_jornada'));
  await waitFor(()=>!doc.querySelector('.bcjr-values-modal'));
});
test("pending expenses, missing salary and missing cash provide a route back to their controls",async t=>{
 const reviewFixture=()=>{const d=fixture();Object.assign(d.sesiones[0].liquidacion,{pendientes:{gastos:1},entregas_diarias_faltantes:1,salario_porcentaje:null});return d;};
 const {window}=setup(t,{reviewFixture});
 await window.bcAbrirRevisionJornada(TURN_ID);
 const doc=window.document;
 for(const key of ['jornada','pendientes','almacenes','refresh'])assert.ok(doc.querySelector('[data-bcjr-issues] [data-target="'+key+'"]'));
 const link=doc.createElement('button');link.className='tab-btn';link.dataset.tab='pendientes';doc.body.appendChild(link);
 let clicked=false;link.onclick=()=>clicked=true;
 doc.querySelector('[data-bcjr-issues] [data-target="pendientes"]').click();
 assert.ok(clicked);
});

test("price change losses require a verified period and refresh before approval",async t=>{
  const data=fixture(100),s=data.sesiones[0];
  s.estado="CERRADA_OPERATIVAMENTE";
  const b={id:"loss",nombre:"Pastel Corazon",producto_id:PRODUCT_ID,cantidad:2,base:"basis",revision:0,
    opciones:[{key:"change",precio:130,fecha:"2026-12-09T21:07:39Z"},{key:"after",precio:140,fecha:"2026-12-09T21:07:39Z"}]};
  Object.assign(s.liquidacion,{calculable:true,salario_porcentaje:5,costos_sin_cobertura:0,bajas_por_precio:[b]});
  const {window,calls}=setup(t,{reviewFixture:()=>data});
  await window.bcAbrirRevisionJornada(TURN_ID);
  const q=sel=>window.document.querySelector(sel);
  const save=q('[data-bcjr-action="loss-period"]');
  assert.ok(q('[data-bcjr-action="approve"]').disabled);
  assert.match(q('[data-loss-card]').textContent,/Antes.*130.*Después.*140/);
  save.click();
  assert.match(q('[data-loss-status]').textContent,/Selecciona/);
  q('[data-loss-period]').value="change";save.click();
  assert.match(q('[data-loss-status]').textContent,/comprobante/);
  assert.ok(!calls.some(c=>c.name==="bc7_guardar_momento_baja"));
  q('[data-loss-reason]').value="Hoja de bajas";
  save.click();save.click();
  const sent=calls.filter(c=>c.name==="bc7_guardar_momento_baja");
  assert.equal(sent.length,1);assert.equal(sent[0].args.p_periodo,"change");
  assert.equal(sent[0].args.p_revision,0);
  assert.equal(sent[0].args.p_baja,b.id);
  b.elegido="change";b.precio=130;
  await waitFor(()=>!q('[data-bcjr-action="approve"]').disabled);
  assert.match(q('[data-loss-card]').textContent,/Confirmado/);
  assert.equal(q('[data-bcjr-action="approve"]').disabled,false);
  data.turno.estado_maestro="CERRADO";
  await window.bcAbrirRevisionJornada(TURN_ID);
  assert.equal(q('[data-bcjr-action="loss-period"]'),null);
});
