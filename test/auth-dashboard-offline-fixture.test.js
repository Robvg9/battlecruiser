"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const { IDBFactory } = require("fake-indexeddb");
const { leerAppJsConcatenado } = require("./_leer-app-js");

const FIXTURE_USER_ID = "auth-dashboard-fixture-user";
const FIXTURE_SESSION = {
  access_token: "fixture-only-not-a-real-token",
  refresh_token: "fixture-only-not-a-real-refresh-token",
  token_type: "bearer",
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: {
    id: FIXTURE_USER_ID,
    email: "owner.fixture@app.test",
    aud: "authenticated",
    role: "authenticated"
  }
};

const SECTIONS = [
  "productos", "stock", "compras", "ventas", "transferencias", "vales",
  "almacenes", "reportes", "turnos", "usuarios", "auditoria",
  "comunicacion", "gastos", "mermas", "reinversiones",
  "responsabilidades", "incidencias"
];
const FIXTURE_PERMISSIONS = SECTIONS.flatMap((seccion) =>
  ["ver", "crear", "editar", "borrar"].map((accion) => ({
    seccion,
    accion,
    permitido: true
  }))
);

function rpcFixture(name) {
  if (name === "perfil_usuario_actual") {
    return {
      data: [{
        id: FIXTURE_USER_ID,
        nombre: "Owner Fixture",
        activo: true,
        role_id: "auth-dashboard-fixture-role",
        rol: "Dueño"
      }],
      error: null
    };
  }
  if (name === "permisos_usuario_actual") return { data: FIXTURE_PERMISSIONS, error: null };
  if (name === "usuario_esta_activo") return { data: true, error: null };
  return { data: [], error: null };
}

function createQueryBuilder(table) {
  const result = { data: [], error: null };
  const builder = {};
  const chain = [
    "select", "eq", "neq", "gt", "gte", "lt", "lte", "in", "is", "not",
    "like", "ilike", "match", "or", "filter", "range", "order", "limit",
    "insert", "update", "upsert", "delete", "csv", "contains", "containedBy",
    "overlaps", "textSearch", "abortSignal"
  ];
  for (const method of chain) builder[method] = () => builder;
  builder.single = () => Promise.resolve({ data: null, error: null });
  builder.maybeSingle = () => Promise.resolve({ data: null, error: null });
  builder.then = (resolve, reject) => Promise.resolve(result).then(resolve, reject);
  builder.catch = (reject) => Promise.resolve(result).catch(reject);
  builder.finally = (handler) => Promise.resolve(result).finally(handler);
  builder.__fixtureTable = table;
  return builder;
}

function mountAuthenticatedDashboardFixture() {
  let html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  html = html.replace(/<script[^>]*src="https:\/\/cdn[^>]*><\/script>/g, "");
  html = html.replace(/<script[^>]*src="app\.js(?:\?[^"]*)?[^"]*"><\/script>/g, "");
  html = html.replace(/<script[^>]*src="js\/[^"]*\.js(?:\?[^"]*)?[^"]*"><\/script>/g, "");

  const dom = new JSDOM(html, {
    runScripts: "dangerously",
    url: "https://app.test/",
    pretendToBeVisual: true
  });
  const { window } = dom;
  const rpcCalls = [];
  const tableCalls = [];
  const authCallbacks = new Set();
  let currentSession = null;
  let authEventAt = null;

  Object.defineProperty(window, "fetch", {
    configurable: true,
    value: async function () {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true }),
        text: async () => "fixture-ok",
        headers: { get: () => null }
      };
    }
  });
  Object.defineProperty(window.navigator, "onLine", { configurable: true, value: true });
  Object.defineProperty(window, "indexedDB", { configurable: true, value: new IDBFactory() });
  Object.defineProperty(window, "caches", {
    configurable: true,
    value: { keys: async () => [], delete: async () => true }
  });
  Object.defineProperty(window, "serviceWorker", {
    configurable: true,
    value: {
      getRegistrations: async () => [],
      register: async () => ({ unregister: async () => true }),
      addEventListener() {}
    }
  });

  const client = {
    auth: {
      getSession: async () => ({ data: { session: currentSession }, error: null }),
      getUser: async () => ({ data: { user: currentSession ? currentSession.user : null }, error: null }),
      onAuthStateChange(callback) {
        authCallbacks.add(callback);
        Promise.resolve().then(() => callback("INITIAL_SESSION", currentSession));
        return {
          data: { subscription: { unsubscribe: () => authCallbacks.delete(callback) } },
          error: null
        };
      },
      signInWithPassword: async () => {
        currentSession = FIXTURE_SESSION;
        for (const callback of authCallbacks) callback("SIGNED_IN", currentSession);
        return { data: { session: currentSession, user: currentSession.user }, error: null };
      },
      signOut: async () => {
        currentSession = null;
        for (const callback of authCallbacks) callback("SIGNED_OUT", null);
        return { error: null };
      },
      updateUser: async () => ({ data: { user: FIXTURE_SESSION.user }, error: null }),
      refreshSession: async () => ({ data: { session: currentSession }, error: null }),
      setSession: async ({ access_token, refresh_token } = {}) => ({
        data: { session: currentSession || FIXTURE_SESSION },
        error: null
      })
    },
    async rpc(name, params) {
      rpcCalls.push({
        name,
        params: params || {},
        authStatus: window.__BC_AUTH_REQUEST_GUARD__?.getStatus() || "not-installed",
        at: window.performance.now()
      });
      await new Promise((resolve) => window.setTimeout(resolve, 1));
      return rpcFixture(name);
    },
    from(table) {
      tableCalls.push({
        table,
        authStatus: window.__BC_AUTH_REQUEST_GUARD__?.getStatus() || "not-installed",
        at: window.performance.now()
      });
      return createQueryBuilder(table);
    },
    storage: { from: () => ({ upload: async () => ({ data: null, error: null }), download: async () => ({ data: null, error: null }) }) },
    functions: { invoke: async () => ({ data: null, error: null }) }
  };

  window.supabase = { createClient: () => client };
  window.addEventListener("bc:auth-session-state", (event) => {
    if (event.detail && event.detail.authenticated && authEventAt === null) {
      authEventAt = window.performance.now();
    }
  });

  global.window = window;
  global.document = window.document;
  global.navigator = window.navigator;
  global.crypto = window.crypto || global.crypto;

  const appSource = leerAppJsConcatenado(__dirname);
  const script = window.document.createElement("script");
  script.textContent = appSource;
  window.document.body.appendChild(script);

  function emit(event, session) {
    currentSession = session;
    for (const callback of authCallbacks) callback(event, session);
  }

  return { dom, window, client, rpcCalls, tableCalls, emit, getAuthEventAt: () => authEventAt };
}

function waitFor(predicate, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const poll = () => {
      try {
        if (predicate()) return resolve();
      } catch (_) {}
      if (Date.now() >= deadline) return reject(new Error("Timed out waiting for authenticated fixture readiness"));
      setTimeout(poll, 25);
    };
    poll();
  });
}

async function waitForStableCallBurst(fixture, minimumMs = 750, quietMs = 200, maximumMs = 2500) {
  const started = Date.now();
  let lastCount = fixture.rpcCalls.length + fixture.tableCalls.length;
  let lastChange = started;
  while (Date.now() - started < maximumMs) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const current = fixture.rpcCalls.length + fixture.tableCalls.length;
    if (current !== lastCount) {
      lastCount = current;
      lastChange = Date.now();
    }
    if (Date.now() - started >= minimumMs && Date.now() - lastChange >= quietMs) break;
  }
  return Date.now() - started;
}

test("isolated authenticated dashboard blocks anonymous reads then records the authenticated startup RPC baseline", async (t) => {
  const fixture = mountAuthenticatedDashboardFixture();
  t.after(() => {
    try { fixture.dom.window.close(); } catch (_) {}
    for (const key of ["window", "document", "navigator"]) {
      try { delete globalThis[key]; } catch (_) {}
    }
  });

  await new Promise((resolve) => setTimeout(resolve, 150));
  const guard = fixture.window.__BC_AUTH_REQUEST_GUARD__;
  assert.ok(guard && typeof guard.getStatus === "function", "the real app auth guard must install");
  assert.notEqual(guard.getStatus(), "authenticated", "fixture starts anonymous");
  assert.equal(fixture.rpcCalls.length, 0, "anonymous dashboard must not reach Supabase RPC");
  assert.equal(fixture.tableCalls.length, 0, "anonymous dashboard must not reach Supabase tables");

  const authStartedAt = fixture.window.performance.now();
  fixture.emit("SIGNED_IN", FIXTURE_SESSION);
  await waitFor(() => {
    const user = fixture.window._usuarioActual;
    const userId = user && user.id;
    const shell = fixture.window.document.getElementById("app-shell");
    return guard.getStatus() === "authenticated" &&
      shell && shell.classList.contains("visible") &&
      String(userId || "") === FIXTURE_USER_ID &&
      fixture.rpcCalls.some((call) => call.name === "perfil_usuario_actual") &&
      fixture.rpcCalls.some((call) => call.name === "permisos_usuario_actual");
  });
  const contextReadyAt = fixture.window.performance.now();
  const snapshotWindowMs = await waitForStableCallBurst(fixture);

  assert.ok(fixture.rpcCalls.length >= 2, "authenticated dashboard must execute its context RPCs");
  assert.ok(fixture.rpcCalls.every((call) => call.authStatus === "authenticated"), "every observed RPC must be authenticated");
  assert.ok(fixture.tableCalls.every((call) => call.authStatus === "authenticated"), "every observed table read must be authenticated");
  assert.ok(fixture.rpcCalls.some((call) => call.name === "perfil_usuario_actual"));
  assert.ok(fixture.rpcCalls.some((call) => call.name === "permisos_usuario_actual"));

  const rpcCounts = {};
  for (const call of fixture.rpcCalls) rpcCounts[call.name] = (rpcCounts[call.name] || 0) + 1;
  const baseline = {
    fixture: "isolated-jsdom-mock-supabase",
    userId: FIXTURE_USER_ID,
    noCommercialData: true,
    anonymousRpcCalls: 0,
    anonymousTableReads: 0,
    authenticatedRpcCalls: fixture.rpcCalls.length,
    authenticatedRpcNames: rpcCounts,
    authenticatedTableReads: fixture.tableCalls.length,
    authenticatedTables: [...new Set(fixture.tableCalls.map((call) => call.table))],
    snapshotWindowMs,
    authToContextReadyMs: Number((contextReadyAt - authStartedAt).toFixed(2)),
    transport: "mocked; does not measure live network/RPC latency"
  };
  console.info("[AUTH DASHBOARD FIXTURE BASELINE] " + JSON.stringify(baseline));
});
