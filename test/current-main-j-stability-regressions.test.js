"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { JSDOM } = require("jsdom");

const ROOT = path.join(__dirname, "..");
const read = (relativePath) => fs.readFileSync(path.join(ROOT, relativePath), "utf8");

test("offline synchronization indicator stays quiet for an empty queue", () => {
  const source = read("public/js/offline.js");
  const pendingRead = source.indexOf('const operaciones = await obtenerOperacionesPorEstado("PENDIENTE");');
  assert.notEqual(pendingRead, -1);
  const emptyQueueGuard = source.indexOf("if (!operaciones.length) return;", pendingRead);
  const globalSyncStart = source.indexOf("sincronizandoGlobal(true);", pendingRead);
  const indicator = source.indexOf('actualizarIndicadorConexion("sincronizando");', pendingRead);
  assert.ok(emptyQueueGuard > pendingRead, "the empty-queue guard follows the queue read");
  assert.ok(globalSyncStart > emptyQueueGuard, "the global syncing state starts only after the empty-queue guard");
  assert.ok(indicator > globalSyncStart, "the syncing indicator starts only after pending work exists");
  const queueOwnerRead = source.lastIndexOf("const usuarioIdSincronizacion = usuarioIdParaCola();", pendingRead);
  assert.ok(queueOwnerRead >= 0, "the assertion is scoped to the active synchronization pass");
  const beforeQueueRead = source.slice(queueOwnerRead, pendingRead);
  assert.doesNotMatch(beforeQueueRead, /actualizarIndicadorConexion\("sincronizando"\)/);
});

test("Jornada read RPCs use the shared timeout only through the read allowlist", () => {
  const source = read("public/js/bc7-jornada-ui.js");
  assert.match(source, /const r=OFFLINE_JORNADA_READS\.has\(name\)&&typeof window\.withNetworkTimeout==='function'[\s\S]{0,180}withNetworkTimeout\(request,12000,'jornada\.rpc:'\+name\)/);
  assert.match(source, /const OFFLINE_JORNADA_READS=new Set\(\[/);
});

test("price-change owner access survives transient refresh failures but is user scoped", async () => {
  let authenticated = true;
  let ownerId = "owner-1";
  let adminChecks = 0;
  let failAdminChecks = false;
  let nextAdminResult = true;
  const dom = new JSDOM(
    '<!doctype html><html><head></head><body><main id="tab-movimientos"><div class="bc-m51-hero"></div></main></body></html>',
    { url: "https://battlecruiser.test/", runScripts: "outside-only" }
  );
  const { window } = dom;
  window.__BC_AUTH_REQUEST_GUARD__ = { isAuthenticated: () => authenticated };
  window.bcCurrentRefreshOwnerId = () => ownerId;
  Object.defineProperty(window.navigator, "onLine", { configurable: true, value: true });
  window.matchMedia = () => ({ matches: false, addListener() {}, removeListener() {} });
  window.client = {
    rpc(name) {
      if (name === "bc_actor_is_admin") {
        adminChecks += 1;
        if (failAdminChecks) return Promise.reject(new Error("transient network failure"));
        return Promise.resolve({ data: nextAdminResult });
      }
      if (name === "bc7_mis_cambios_precio_pendientes") return Promise.resolve({ data: [] });
      return Promise.resolve({ data: [] });
    }
  };

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    window.eval(read("public/js/jornada-price-changes.js"));
    await wait(900);
    const button = window.document.querySelector("[data-bc-jpc-owner-open]");
    assert.ok(button, "owner action button is installed");
    assert.ok(adminChecks >= 1, "owner permission was checked at startup");
    assert.equal(button.hidden, false, "confirmed owner action is visible");
    assert.equal(window.__BC_JORNADA_PRICE_CHANGES_API__.canOpenOwnerModal(), true);

    failAdminChecks = true;
    const beforeTransientRefresh = adminChecks;
    window.dispatchEvent(new window.CustomEvent("bc:data-changed"));
    assert.equal(adminChecks, beforeTransientRefresh + 1, "a data refresh rechecks permission");
    await wait(0);
    assert.equal(button.hidden, false, "a transient RPC failure retains the last confirmed decision");
    assert.equal(window.__BC_JORNADA_PRICE_CHANGES_API__.canOpenOwnerModal(), true);

    failAdminChecks = false;
    nextAdminResult = false;
    ownerId = "owner-2";
    const beforeOwnerChange = adminChecks;
    window.dispatchEvent(new window.CustomEvent("bc:data-changed"));
    assert.equal(button.hidden, true, "a different owner fails closed while permission is rechecked");
    await wait(0);
    assert.equal(adminChecks, beforeOwnerChange + 1);
    assert.equal(window.__BC_JORNADA_PRICE_CHANGES_API__.canOpenOwnerModal(), false);

    authenticated = false;
    window.dispatchEvent(new window.CustomEvent("bc:auth-session-state", { detail: { authenticated: false } }));
    assert.equal(button.hidden, true, "logout clears the cached permission");
    assert.equal(window.__BC_JORNADA_PRICE_CHANGES_API__.canOpenOwnerModal(), false);
  } finally {
    window.close();
  }
});
