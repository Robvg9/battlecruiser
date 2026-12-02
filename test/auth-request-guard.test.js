"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const core = fs.readFileSync(path.join(__dirname, "../public/js/core.js"), "utf8");

function createGuardHarness() {
  let authListener = null;
  let rpcCalls = 0;
  let fromCalls = 0;
  const events = [];
  const client = {
    auth: {
      onAuthStateChange(callback) {
        authListener = callback;
        return { data: { subscription: { unsubscribe() {} } } };
      }
    },
    rpc(name) {
      rpcCalls++;
      return Promise.resolve({ data: { name }, error: null });
    },
    from(table) {
      fromCalls++;
      return {
        select() { return this; },
        eq() { return this; },
        order() { return this; },
        then(resolve, reject) {
          return Promise.resolve({ data: [{ table }], error: null }).then(resolve, reject);
        }
      };
    }
  };
  const window = {
    CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; },
    setTimeout,
    dispatchEvent(event) { events.push(event); }
  };
  const start = core.indexOf("function installBCAuthRequestGuard(");
  const marker = "window.__BC_AUTH_REQUEST_GUARD__ = installBCAuthRequestGuard(client, window);";
  const end = core.indexOf(marker, start);
  assert.ok(start >= 0 && end > start, "core.js must install the auth request guard after creating Supabase client");
  vm.runInNewContext(core.slice(start, end + marker.length), { client, window });
  return {
    client,
    guard: window.__BC_AUTH_REQUEST_GUARD__,
    events,
    emit(event, session) { assert.equal(typeof authListener, "function"); authListener(event, session); },
    counts() { return { rpcCalls, fromCalls }; }
  };
}

test("unauthenticated RPC calls are suppressed before reaching Supabase", async () => {
  const h = createGuardHarness();
  const result = await h.client.rpc("protected_read");
  assert.equal(result.data, null);
  assert.equal(result.error.code, "BC_AUTH_REQUIRED");
  assert.equal(result.error.bcAuthRequestBlocked, true);
  assert.equal(result.error.kind, "rpc");
  assert.deepEqual(h.counts(), { rpcCalls: 0, fromCalls: 0 });
});

test("unauthenticated table query builders remain awaitable and suppress the network call", async () => {
  const h = createGuardHarness();
  const result = await h.client.from("protected_table").select("id").eq("active", true).order("id");
  assert.equal(result.data, null);
  assert.equal(result.error.code, "BC_AUTH_REQUIRED");
  assert.equal(result.error.kind, "from");
  assert.deepEqual(h.counts(), { rpcCalls: 0, fromCalls: 0 });
});

test("SIGNED_IN enables protected reads and dispatches the auth event after the callback", async () => {
  const h = createGuardHarness();
  h.emit("SIGNED_IN", { user: { id: "fixture-user" } });
  assert.equal(h.guard.isAuthenticated(), true);
  assert.equal(h.guard.getStatus(), "authenticated");
  const rpc = await h.client.rpc("allowed_read");
  const rows = await h.client.from("allowed_table").select("id").eq("active", true);
  assert.equal(rpc.data.name, "allowed_read");
  assert.equal(rows.data[0].table, "allowed_table");
  assert.deepEqual(h.counts(), { rpcCalls: 1, fromCalls: 1 });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(h.events.length, 1);
  assert.equal(h.events[0].type, "bc:auth-session-state");
  assert.equal(h.events[0].detail.authenticated, true);
  assert.equal(h.events[0].detail.event, "SIGNED_IN");
});

test("SIGNED_OUT immediately blocks new reads and publishes a non-authenticated event", async () => {
  const h = createGuardHarness();
  h.emit("SIGNED_IN", { user: { id: "fixture-user" } });
  h.emit("SIGNED_OUT", null);
  assert.equal(h.guard.isAuthenticated(), false);
  assert.equal(h.guard.getStatus(), "anonymous");
  const result = await h.client.rpc("after_logout");
  assert.equal(result.error.code, "BC_AUTH_REQUIRED");
  assert.deepEqual(h.counts(), { rpcCalls: 0, fromCalls: 0 });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(h.events.length, 2);
  assert.equal(h.events[1].detail.authenticated, false);
  assert.equal(h.events[1].detail.status, "anonymous");
});

test("auth callback schedules the application event instead of dispatching inside the callback", async () => {
  const h = createGuardHarness();
  h.emit("INITIAL_SESSION", null);
  assert.equal(h.events.length, 0);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(h.events.length, 1);
  assert.equal(h.events[0].detail.event, "INITIAL_SESSION");
});

test("core guard is installed before any application module can call RPC or table APIs", () => {
  const creation = core.indexOf("const client = window.supabase.createClient");
  const install = core.indexOf("window.__BC_AUTH_REQUEST_GUARD__ = installBCAuthRequestGuard(client, window)");
  const firstApplicationModule = core.indexOf("(function cargarEstilosHistoriales");
  assert.ok(creation >= 0 && install > creation && firstApplicationModule > install);
});

test("startup modules gate every previously observed protected read behind auth", () => {
  const read = (name) => fs.readFileSync(path.join(__dirname, "../public/js", name), "utf8");
  const contracts = [
    ["m18-ciclos-ux.js", /async function home\(\)\{if\(!authReady\(\)\)/],
    ["turno-cash-handover-ui.js", /async function refresh\(\)\s*\{\s*if \(!authReady\(\)/],
    ["m35-turnos-asignaciones-fix.js", /async function cargarUsuarios\(\)\s*\{\s*if\(!authReady\(\)/],
    ["hotfix-pulido-20260903.js", /async function preloadStock\(force\)\s*\{\s*if\(!authReady\(\)\)/],
    ["m73-reportes-ux-modal.js", /async function fetchRanking\([\s\S]*?if \(!authReady\(\)/],
    ["jornada-price-changes.js", /async function refreshPending\(\)\s*\{\s*if \(!authReady\(\)/],
    ["m29-turnos-organizacion.js", /async function renderHome\(\)\s*\{[\s\S]*?if \(!authReady\(\)\)/],
    ["m27-3-fe-cierre-entrega.js", /async function listarDeclaradas\(\)\s*\{\s*if \(!authReady\(\)/],
    ["hotfix-pulido-20260903c.js", /function load\(\)\s*\{\s*if\(!authReady\(\)\)/],
    ["usuarios-permisos-rest.js", /async function refrescarRoles\(incluirInactivos\)\s*\{\s*if \(!authReadyForAdminReads\(\)/]
  ];
  for (const [name, pattern] of contracts) {
    const source = read(name);
    assert.match(source, pattern, name + " must suppress its protected startup read before a session");
    assert.ok(source.includes("bc:auth-session-state"), name + " must resume or clear its view after session changes");
  }
});

test("anonymous calls are filtered centrally for both RPC and PostgREST table queries", () => {
  assert.match(core, /dbClient\.rpc = function \(name\)[\s\S]*?status !== "authenticated"/);
  assert.match(core, /dbClient\.from = function \(table\)[\s\S]*?status !== "authenticated"/);
  assert.match(core, /code = "BC_AUTH_REQUIRED"/);
});

test("getSession restores an authenticated guard when a test client has no Auth callback", async () => {
  const events = [];
  const window = {
    CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; },
    setTimeout,
    dispatchEvent(event) { events.push(event); }
  };
  const client = {
    auth: {
      onAuthStateChange() { return { data: { subscription: { unsubscribe() {} } } }; },
      getSession: async () => ({ data: { session: { user: { id: "restored-fixture-user" } } }, error: null })
    },
    rpc: async (name) => ({ data: name, error: null })
  };
  const start = core.indexOf("function installBCAuthRequestGuard(");
  const marker = "window.__BC_AUTH_REQUEST_GUARD__ = installBCAuthRequestGuard(client, window);";
  const end = core.indexOf(marker, start);
  vm.runInNewContext(core.slice(start, end + marker.length), { client, window, Promise });
  assert.equal(window.__BC_AUTH_REQUEST_GUARD__.getStatus(), "unknown");
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(window.__BC_AUTH_REQUEST_GUARD__.getStatus(), "authenticated");
  assert.equal((await client.rpc("restored_session_read")).data, "restored_session_read");
  assert.equal(events.length, 1);
  assert.equal(events[0].detail.event, "INITIAL_SESSION");
});

test("guard installs safely when a focused UI fixture omits RPC and table methods", () => {
  const window = {
    CustomEvent: function CustomEvent(type, init) { this.type = type; this.detail = init && init.detail; },
    setTimeout,
    dispatchEvent() {}
  };
  const client = {
    auth: {
      onAuthStateChange() {
        return { data: { subscription: { unsubscribe() {} } } };
      }
    }
  };
  const start = core.indexOf("function installBCAuthRequestGuard(");
  const marker = "window.__BC_AUTH_REQUEST_GUARD__ = installBCAuthRequestGuard(client, window);";
  const end = core.indexOf(marker, start);
  assert.ok(start >= 0 && end > start);
  assert.doesNotThrow(() => vm.runInNewContext(core.slice(start, end + marker.length), { client, window }));
  assert.equal(window.__BC_AUTH_REQUEST_GUARD__.isAuthenticated(), false);
  assert.equal(typeof client.rpc, "undefined");
  assert.equal(typeof client.from, "undefined");
});
