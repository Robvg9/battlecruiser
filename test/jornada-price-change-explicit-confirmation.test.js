"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { JSDOM } = require("jsdom");

const migration = fs.readFileSync("supabase/migrations/20261130140000_jornada_price_change_explicit_confirmation.sql", "utf8");
const ui = fs.readFileSync("public/js/jornada-price-changes.js", "utf8");

const automatic = fs.readFileSync("supabase/migrations/20261209212500_automatic_price_count_live_economy.sql", "utf8");
test("Forward migration removes only the additional acknowledgement, preserves canonical allocation", () => {
  assert.match(migration, /v_sold_before>0 AND coalesce/);
  assert.match(automatic, /v_sold_before:=greatest\(0,v_expected-v_counted-coalesce\(v_previous_sold,0\)\);/);
  assert.match(automatic, /EXECUTE replace\(d,a,/);
  const gate=ui.slice(ui.indexOf("function gateHtml"),ui.indexOf("async function refreshPending"));
  assert.doesNotMatch(gate,/confirmar_venta_precio_anterior|data-bc-jpc-confirm-old|data-bc-jpc-preview|missingOldSaleConfirmation/);
  assert.match(gate,/cantidad: Number\(item.cantidad\)/);
  const runner=fs.readFileSync("test/step7-jornada-postgres-windows-ci.js","utf8");
  assert.ok(runner.indexOf('applySql("supabase/migrations/20261209212500_automatic_price_count_live_economy.sql")')<runner.indexOf('applySql("test/jornada-price-changes-contract.sql")'));
});
test("Physical count submits only quantities and activates prices without an acknowledgement", async () => {
  const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
    url: "https://battlecruiser.test/",
    runScripts: "outside-only",
  });
  const w = dom.window;
  const rpcCalls = [];
  let pending = true;

  w.__BC_AUTH_REQUEST_GUARD__ = { isAuthenticated: () => true };
  w.client = {
    rpc: async (name, params) => {
      rpcCalls.push({ name, params });
      if (name === "bc7_mis_cambios_precio_pendientes") {
        return {
          data: pending ? [{
            sesion_id: "session-test",
            fecha: "2026-11-30",
            cambios: [{
              id: "change-test",
              producto_id: "product-test",
              nombre: "Biscochos",
              unidad: "unidad",
              precio_anterior: 60,
              precio_nuevo: 70,
              costo_nuevo: 50,
              stock_sistema: 66,
              unidades_vendidas_precio_anterior_previas: 0,
            }],
          }] : [],
          error: null,
        };
      }
      if (name === "bc7_confirmar_cambios_precio_conteo") {
        pending = false;
        return { data: { ok: true, productos_aplicados: 1 }, error: null };
      }
      return { data: null, error: null };
    },
  };

  try {
    w.eval(ui);
    const waitFor = async (predicate, message) => {
      for (let attempt = 0; attempt < 30; attempt += 1) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      assert.fail(message);
    };

    await waitFor(
      () => w.document.querySelector("#bc-jpc-attendant-gate [data-bc-jpc-count]"),
      "the pending count gate should render after the mocked RPC resolves"
    );

    const gate=w.document.getElementById("bc-jpc-attendant-gate");
    assert.equal(gate.querySelector("h3").textContent,"Cambio de precio");
    assert.equal(gate.querySelector("header p").textContent,"Realiza el conteo y rellena el inventario de cada producto.");
    assert.match(gate.querySelector("s").textContent,/60 CUP/);
    assert.match(gate.querySelector("b[aria-label='Nuevo precio']").textContent,/70 CUP/);
    assert.doesNotMatch(gate.textContent,/Nuevo costo|Saldo teórico del sistema|Antes de activar los nuevos valores/);
    assert.equal(gate.querySelector("[data-bc-jpc-preview]"),null);
    assert.equal(gate.querySelector('input[type="checkbox"]'),null);
    const count=gate.querySelector('[data-bc-jpc-count]'),submit=w.document.getElementById('bc-jpc-confirm-count');
    submit.click();
    assert.equal(rpcCalls.some(x=>x.name==='bc7_confirmar_cambios_precio_conteo'),false,'blank count must not submit');
    count.value="60";
    count.dispatchEvent(new w.Event("input",{bubbles:true}));
    submit.click();
    await waitFor(
      () => rpcCalls.some((call) => call.name === "bc7_confirmar_cambios_precio_conteo"),
      "the confirmed count should reach the backend RPC"
    );
    await waitFor(
      () => !w.document.getElementById("bc-jpc-attendant-gate"),
      "the gate should close only after the successful mocked confirmation returns"
    );

    const confirmation = rpcCalls.find((call) => call.name === "bc7_confirmar_cambios_precio_conteo");
    assert.equal(confirmation.params.p_turno_sesion_id, "session-test");
    assert.deepEqual(
      JSON.parse(JSON.stringify(confirmation.params.p_conteos)),
      [{
        producto_id: "product-test",
        cantidad: 60,
      }]
    );
  } finally {
    dom.window.close();
  }
});
