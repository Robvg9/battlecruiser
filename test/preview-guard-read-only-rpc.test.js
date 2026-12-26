"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const ROOT = path.join(__dirname, "..");
const GUARD = fs.readFileSync(path.join(ROOT, "public/js/preview-guard.js"), "utf8");
const SUPABASE_ORIGIN = "https://papxnkkjtkxsitcsvcme.supabase.co";
const PREVIEW_ORIGIN = "https://bc-pr-224-battlecruiser.robvg9.workers.dev";

function createGuardContext(origin) {
  const dom = new JSDOM("<!doctype html><html><body><div id=\"app-shell\"></div></body></html>", {
    url: origin + "/",
    runScripts: "outside-only",
  });
  const calls = [];
  const w = dom.window;
  w.Response = Response;
  w.fetch = (input, init = {}) => {
    calls.push({
      url: typeof input === "string" ? input : input.url,
      method: String(init.method || (input && input.method) || "GET").toUpperCase(),
    });
    return Promise.resolve(new Response("upstream-ok", { status: 200 }));
  };
  w.eval(GUARD);
  return { dom, window: w, calls };
}

function rpcUrl(name) {
  return SUPABASE_ORIGIN + "/rest/v1/rpc/" + name;
}

test("preview allows the exact read-only pending-transfer lookup RPC", async () => {
  const { dom, window, calls } = createGuardContext(PREVIEW_ORIGIN);
  try {
    assert.equal(window.__BC_PREVIEW_READ_ONLY__, true);
    assert.equal(window.__BC_PREVIEW_GUARD_VERSION__, "1.4");
    const response = await window.fetch(rpcUrl("bc7_transferencias_pendientes_vinculo_jornada"), {
      method: "POST",
    });
    assert.equal(response.status, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, rpcUrl("bc7_transferencias_pendientes_vinculo_jornada"));
  } finally {
    dom.window.close();
  }
});

test("preview allows only the exact read-only Movimientos summary and history RPCs", async () => {
  const { dom, window, calls } = createGuardContext(PREVIEW_ORIGIN);
  try {
    for (const name of ["bc_movimientos_resumen_ventanas", "movimientos_producto"]) {
      const response = await window.fetch(rpcUrl(name), { method: "POST" });
      assert.equal(response.status, 200, name + " should be allowed as an exact read-only RPC");
    }

    for (const name of ["bc_movimientos_resumen_ventanas_admin", "movimientos_producto_admin"]) {
      const response = await window.fetch(rpcUrl(name), { method: "POST" });
      assert.equal(response.status, 403, name + " must not inherit the allowlist");
      assert.equal((await response.json()).code, "BC_PREVIEW_READ_ONLY");
    }
    assert.equal(calls.length, 2, "only the two exact read-only RPCs may reach Supabase");
  } finally {
    dom.window.close();
  }
});

test("preview allows exact read-only Inventory and price-history RPCs, not lookalikes", async () => {
  const { dom, window, calls } = createGuardContext(PREVIEW_ORIGIN);
  try {
    const allowedNames = [
      "inventario_enriquecido",
      "inventario_mixto_enriquecido",
      "inventario_ultimo_cuadre_final",
      "bc_movimientos_historial_cambios_precio",
      "bc_inventory_archived_products"
    ];
    for (const name of allowedNames) {
      const response = await window.fetch(rpcUrl(name), { method: "POST" });
      assert.equal(response.status, 200, name + " is a verified read-only RPC");
    }
    const blockedNames = [
      "inventario_enriquecido_actualizar",
      "inventario_mixto_enriquecido_admin",
      "inventario_ultimo_cuadre_final_registrar",
      "bc_movimientos_historial_cambios_precio_aplicar",
      "bc_inventory_archived_products_restore",
      "bc_producto_restaurar"
    ];
    for (const name of blockedNames) {
      const response = await window.fetch(rpcUrl(name), { method: "POST" });
      assert.equal(response.status, 403, name + " must remain blocked");
      assert.equal((await response.json()).code, "BC_PREVIEW_READ_ONLY");
    }
    assert.equal(calls.length, allowedNames.length, "only exact approved reads may reach Supabase");
  } finally {
    dom.window.close();
  }
});

test("preview keeps direct authenticated table reads but blocks every table write", async () => {
  const { dom, window, calls } = createGuardContext(PREVIEW_ORIGIN);
  try {
    for (const table of ["productos", "almacenes"]) {
      const response = await window.fetch(SUPABASE_ORIGIN + "/rest/v1/" + table, { method: "GET" });
      assert.equal(response.status, 200, table + " SELECT should reach RLS-protected Supabase");
    }
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
      const response = await window.fetch(SUPABASE_ORIGIN + "/rest/v1/productos", { method });
      assert.equal(response.status, 403, method + " table writes must remain blocked");
      assert.equal((await response.json()).code, "BC_PREVIEW_READ_ONLY");
    }
    assert.equal(calls.length, 2, "only authenticated table reads may reach Supabase");
  } finally {
    dom.window.close();
  }
});

test("preview still blocks mutating RPCs and similarly named RPCs", async () => {
  const { dom, window, calls } = createGuardContext(PREVIEW_ORIGIN);
  try {
    const mutating = await window.fetch(rpcUrl("bc7_registrar_reinversion"), { method: "POST" });
    assert.equal(mutating.status, 403);
    assert.equal((await mutating.json()).code, "BC_PREVIEW_READ_ONLY");

    const lookalike = await window.fetch(rpcUrl("bc7_transferencias_pendientes_vinculo_jornada_admin"), {
      method: "POST",
    });
    assert.equal(lookalike.status, 403);
    assert.equal((await lookalike.json()).code, "BC_PREVIEW_READ_ONLY");
    assert.equal(calls.length, 0, "blocked calls must never reach the Supabase transport");
  } finally {
    dom.window.close();
  }
});

test("preview read-only guard remains scoped to preview origins", async () => {
  const { dom, window, calls } = createGuardContext("https://battlecruiser.robvg9.workers.dev");
  try {
    assert.equal(window.__BC_PREVIEW_READ_ONLY__, undefined);
    const response = await window.fetch(rpcUrl("bc7_registrar_reinversion"), { method: "POST" });
    assert.equal(response.status, 200);
    assert.equal(calls.length, 1);
  } finally {
    dom.window.close();
  }
});

test("the bumped preview-guard asset is referenced by the document and Service Worker", () => {
  const indexHtml = fs.readFileSync(path.join(ROOT, "public/index.html"), "utf8");
  const serviceWorker = fs.readFileSync(path.join(ROOT, "public/service-worker.js"), "utf8");
  assert.ok(indexHtml.includes('src="js/preview-guard.js?v=1.4"'));
  assert.ok(serviceWorker.includes('"./js/preview-guard.js?v=1.4"'));
  assert.ok(!indexHtml.includes('src="js/preview-guard.js?v=1.2"'));
  assert.ok(!serviceWorker.includes('"./js/preview-guard.js?v=1.2"'));
});

test("preview does not allow GET to bypass the RPC allowlist or writes through Edge Functions", async () => {
  const { dom, window, calls } = createGuardContext(PREVIEW_ORIGIN);
  try {
    const readViaGet = await window.fetch(rpcUrl("bc7_transferencias_pendientes_vinculo_jornada"), {
      method: "GET",
    });
    assert.equal(readViaGet.status, 403);
    assert.equal((await readViaGet.json()).code, "BC_PREVIEW_READ_ONLY");

    const edgeFunction = await window.fetch(SUPABASE_ORIGIN + "/functions/v1/bc-jornada-transfer", {
      method: "POST",
    });
    assert.equal(edgeFunction.status, 403);
    assert.equal((await edgeFunction.json()).code, "BC_PREVIEW_READ_ONLY");
    assert.equal(calls.length, 0, "blocked GET and Edge Function calls must not reach Supabase");
  } finally {
    dom.window.close();
  }
});
