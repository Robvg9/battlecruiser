"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { JSDOM } = require("jsdom");

const migration = fs.readFileSync("supabase/migrations/20261130140000_jornada_price_change_explicit_confirmation.sql", "utf8");
const ui = fs.readFileSync("public/js/jornada-price-changes.js", "utf8");

test("Backend rejects an inferred old-price sale unless the worker explicitly confirms it", () => {
  assert.match(migration, /SELECT x\.value,\(x\.value->>'cantidad'\)::numeric INTO v_item,v_counted/);
  assert.match(migration, /v_sold_before>0 AND coalesce\(\(v_item->>'confirmar_venta_precio_anterior'\)::boolean,false\) IS NOT TRUE/);
  assert.match(migration, /USING ERRCODE='23514'/);
  assert.match(migration, /registra la incidencia o corrige el conteo antes de continuar/);
  assert.match(migration, /SECURITY DEFINER/);
});

test("Price-change gate exposes a per-product old-price acknowledgement and sends it to the server", () => {
  assert.match(ui, /data-bc-jpc-confirm-wrap/);
  assert.match(ui, /data-bc-jpc-confirm-old/);
  assert.match(ui, /Confirmo que las /);
  assert.match(ui, /missingOldSaleConfirmation/);
  assert.match(ui, /confirmar_venta_precio_anterior: !!\(confirmBox&&confirmBox\.checked\)/);
  assert.match(ui, /p_conteos: counts\.map\(function \(item\) \{ return \{ producto_id: item\.producto_id, cantidad: Number\(item\.cantidad\), confirmar_venta_precio_anterior: item\.confirmar_venta_precio_anterior \}; \}\)/);
  assert.match(ui, /Confirma expresamente las ventas al precio anterior/);
  assert.match(ui, /Si fueron bajas o mermas/);
});

test("A new price cannot silently turn an unclassified stock difference into revenue", () => {
  const handler = ui.slice(ui.indexOf("async function confirmWorkerCount"), ui.indexOf("async function refreshPending"));
  assert.ok(handler.indexOf("missingOldSaleConfirmation") < handler.indexOf("workerBusy = true"));
  assert.ok(handler.indexOf("confirmar_venta_precio_anterior") < handler.indexOf("bc7_confirmar_cambios_precio_conteo"));
});

test("PostgreSQL 17 runner applies the guard before the existing live-shape price-change contract", () => {
  const runner = fs.readFileSync("test/step7-jornada-postgres-windows-ci.js", "utf8");
  const contract = fs.readFileSync("test/jornada-price-changes-contract.sql", "utf8");
  const migrationAt = runner.indexOf('applySql("supabase/migrations/20261130140000_jornada_price_change_explicit_confirmation.sql")');
  const contractAt = runner.indexOf('applySql("test/jornada-price-changes-contract.sql")', migrationAt);
  assert.ok(migrationAt >= 0 && contractAt > migrationAt, "PostgreSQL 17 must apply the confirmation migration before exercising the contract");
  assert.match(contract, /backend accepted missing old-price sale confirmation/);
  assert.match(contract, /confirmar_venta_precio_anterior',true/);
  assert.match(contract, /EXCEPTION WHEN check_violation/);
});


test("Physical count input event reveals and submits the per-product old-price acknowledgement", async () => {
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
    assert.equal(gate.querySelector("[data-bc-jpc-preview]").hidden,true);
    const count = w.document.querySelector("#bc-jpc-attendant-gate [data-bc-jpc-count]");
    const row = count.closest("[data-bc-jpc-row]");
    const preview = row.querySelector("[data-bc-jpc-preview]");
    const confirmWrap = row.querySelector("[data-bc-jpc-confirm-wrap]");
    const confirmBox = row.querySelector("[data-bc-jpc-confirm-old]");
    const submit = w.document.getElementById("bc-jpc-confirm-count");
    const status = w.document.getElementById("bc-jpc-gate-status");

    count.value = "66";
    count.dispatchEvent(new w.Event("input", { bubbles: true }));
    assert.equal(confirmWrap.hidden, true, "no acknowledgement is needed when the count matches theoretical stock");

    count.value = "60";
    count.dispatchEvent(new w.Event("input", { bubbles: true }));
    assert.equal(confirmWrap.hidden, false, "the acknowledgement appears as soon as the physical count reveals a shortage");
    assert.match(preview.textContent, /6 ud vendidas al precio anterior/);
    assert.match(row.querySelector("[data-bc-jpc-confirm-text]").textContent, /6 unidad\(es\) faltantes/);

    submit.click();
    assert.match(status.textContent, /Confirma expresamente/);
    assert.equal(
      rpcCalls.some((call) => call.name === "bc7_confirmar_cambios_precio_conteo"),
      false,
      "the client must not call the RPC before the worker explicitly acknowledges the shortage"
    );

    confirmBox.checked = true;
    count.value = '59'; count.dispatchEvent(new w.Event('input',{bubbles:true}));
    assert.equal(confirmBox.checked,false,'changing a count requires fresh acknowledgement');
    count.value = '60'; count.dispatchEvent(new w.Event('input',{bubbles:true}));
    confirmBox.checked = true;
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
        confirmar_venta_precio_anterior: true,
      }]
    );
  } finally {
    dom.window.close();
  }
});
