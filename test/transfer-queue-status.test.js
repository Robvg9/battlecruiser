"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync("public/js/offline.js", "utf8");
const start = source.indexOf("async function bcConsultarEstadoOperacionPendiente(");
const end = source.indexOf("\nwindow.bcConsultarEstadoOperacionPendiente", start);
assert.ok(start >= 0 && end > start, "queue status helper must exist in offline.js");
const helper = source.slice(start, end) + "\nwindow.bcConsultarEstadoOperacionPendiente = bcConsultarEstadoOperacionPendiente;";

function fixture({ owner = "user-a", row = null, marker = null, failRead = false, switchOwnerOnOpen = false } = {}) {
  let activeOwner = owner;
  const request = {};
  const tx = {
    objectStore() {
      return {
        get() {
          queueMicrotask(() => {
            if (failRead) request.onerror && request.onerror();
            else {
              request.result = row;
              request.onsuccess && request.onsuccess();
            }
          });
          return request;
        }
      };
    },
    onabort: null
  };
  const db = { transaction: () => tx };
  const context = {
    window: { bcLeerConfirmacionTransferenciaSincronizada: async () => marker },
    bcLeerConfirmacionTransferenciaSincronizada: async () => marker,
    IDB_OPS_STORE: "operaciones_pendientes",
    usuarioIdParaCola: () => activeOwner,
    idbAbrir: async () => {
      if (switchOwnerOnOpen) activeOwner = "user-b";
      return db;
    },
    console: { warn() {} }
  };
  vm.runInNewContext(helper, context);
  return { status: id => context.bcConsultarEstadoOperacionPendiente(id) };
}

test("manual deletion without a sync proof remains unknown", async () => {
  const f = fixture({ row: null, marker: null });
  assert.equal(await f.status("op-1"), null);
});

test("an existing pending row reports its actual queue state", async () => {
  const f = fixture({ row: { id: "op-1", usuario_id: "user-a", estado: "PENDIENTE" } });
  const state = await f.status("op-1");
  assert.equal(state.found, true);
  assert.equal(state.estado, "PENDIENTE");
});

test("an existing synchronized row is positive proof of success", async () => {
  const f = fixture({ row: { id: "op-1", usuario_id: "user-a", estado: "SINCRONIZADA" } });
  const state = await f.status("op-1");
  assert.equal(state.found, true);
  assert.equal(state.estado, "SINCRONIZADA");
});

test("a deleted row is considered synchronized only with an explicit owner-scoped proof", async () => {
  const marker = { usuario_id: "user-a", operacion_id: "op-1", sincronizada_en: new Date().toISOString() };
  const f = fixture({ row: null, marker });
  const state = await f.status("op-1");
  assert.equal(state.found, true);
  assert.equal(state.estado, "SINCRONIZADA");
});

test("a queue row belonging to another account is never disclosed", async () => {
  const f = fixture({ row: { id: "op-1", usuario_id: "user-b", estado: "SINCRONIZADA" } });
  assert.equal(await f.status("op-1"), null);
});

test("an IndexedDB read failure is unknown, never mistaken for successful sync", async () => {
  const f = fixture({ failRead: true });
  assert.equal(await f.status("op-1"), null);
});

test("an account change while opening the queue makes the status unknown", async () => {
  const f = fixture({ switchOwnerOnOpen: true, row: null, marker: { usuario_id: "user-a", operacion_id: "op-1", sincronizada_en: new Date().toISOString() } });
  assert.equal(await f.status("op-1"), null);
});
