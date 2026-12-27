"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(
  path.join(__dirname, "..", "public", "js", "bc7-jornada-ui.js"),
  "utf8"
);

function extractSection(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, "production helper boundaries must exist");
  return source.slice(start, end);
}

test("read-only Jornada RPCs use the shared network timeout", async () => {
  const helpers = extractSection(
    "function withJornadaNetworkTimeout(request,label){",
    "\n  let jornadaSessionRecoveryPromise=null;"
  );
  const calls = [];
  const window = {
    BC_NETWORK_TIMEOUT_MS: 12000,
    withNetworkTimeout: (request, timeoutMs, label) => {
      calls.push({ timeoutMs, label });
      return Promise.resolve().then(request);
    }
  };
  const client = { rpc: async (name, args) => ({ data: { name, args }, error: null }) };
  const request = new Function(
    "window", "client", "OFFLINE_JORNADA_READS",
    helpers + "\nreturn requestJornadaRpc;"
  )(window, client, new Set(["bc7_mis_jornadas_personal"]));

  await request("bc7_mis_jornadas_personal", {}, false);
  assert.deepEqual(calls, [{
    timeoutMs: 12000,
    label: "jornada:bc7_mis_jornadas_personal"
  }]);

  await request("bc7_crear_jornada_unica", {}, false);
  assert.equal(calls.length, 1, "ordinary writes must not enter the read-only timeout path");

  await request("bc7_crear_jornada_unica", {}, true);
  assert.equal(calls.length, 2, "requireFresh calls keep their existing bounded request path");
});

test("Jornada session recovery is single-flight and restricted to the current user", async () => {
  const helpers = extractSection(
    "function withJornadaNetworkTimeout(request,label){",
    "\n  function isJornadaAuthFailure(error){"
  );
  let getSessionCalls = 0;
  let refreshCalls = 0;
  const client = {
    auth: {
      getSession: async () => {
        getSessionCalls++;
        return {
          data: { session: { access_token: "fixture-access", refresh_token: "fixture-refresh", user: { id: "worker-1" } } },
          error: null
        };
      },
      refreshSession: async () => {
        refreshCalls++;
        throw new Error("forced refresh must not be called");
      }
    }
  };
  const window = {
    BC_NETWORK_TIMEOUT_MS: 12000,
    withNetworkTimeout: request => request()
  };
  const createRecovery = new Function(
    "window", "client", "OFFLINE_JORNADA_READS", "currentUser", "esErrorDeRed",
    helpers + "\nreturn recoverJornadaSessionAfterAuthFailure;"
  );
  const recover = createRecovery(
    window, client, new Set(), () => ({ id: "worker-1" }), () => false
  );
  const first = recover();
  const second = recover();
  assert.strictEqual(first, second, "concurrent auth failures share one session reconciliation");
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(getSessionCalls, 1);
  assert.equal(refreshCalls, 0, "recovery must never force a refresh-token rotation");

  const mismatchedClient = {
    auth: {
      getSession: async () => ({
        data: { session: { access_token: "other-access", user: { id: "other-user" } } },
        error: null
      }),
      refreshSession: async () => {
        throw new Error("a different user's session must never be refreshed");
      }
    }
  };
  const mismatchRecovery = createRecovery(
    window, mismatchedClient, new Set(), () => ({ id: "worker-1" }), () => false
  );
  assert.equal(await mismatchRecovery(), false);
});

test("shared Jornada auth selector retries explicit JWT failures and only the observed anonymous read", () => {
  const helper = extractSection(
    "function isJornadaAuthFailure(error){",
    "\n  async function rpc(name,params,options){"
  );
  const selectors = new Function(helper + "\nreturn {isJornadaAuthFailure,shouldReconcileJornadaSession};")();
  assert.equal(selectors.isJornadaAuthFailure({code:"BC_AUTH_REQUIRED",message:"Authenticated session required"}),true);
  assert.equal(selectors.isJornadaAuthFailure({code:"PGRST301",message:"JWT expired"}),true);
  assert.equal(selectors.isJornadaAuthFailure({code:"42501",message:"permission denied for function bc7_mis_jornadas_personal"}),false);
  const anonRead = {code:"42501",message:"permission denied for function bc7_mis_jornadas_personal"};
  assert.equal(selectors.shouldReconcileJornadaSession("bc7_mis_jornadas_personal",anonRead),true);
  const anonStart = {code:"42501",message:"permission denied for function bc5_iniciar_jornada"};
  assert.equal(selectors.shouldReconcileJornadaSession("bc5_iniciar_jornada",anonStart),true);
  assert.equal(selectors.shouldReconcileJornadaSession("bc5_iniciar_jornada",{code:"42501",message:"new row violates row-level security policy"}),false);
  assert.equal(selectors.shouldReconcileJornadaSession("update_user_permissions",anonRead),false);
});
test("forced personal-dashboard refreshes coalesce behind one in-flight request", async () => {
  const loadSource = extractSection("function boundedWorkspaceRead(", "async function readWorkspacePair(") + extractSection(
    "async function loadWorkerPersonalJornadas(forceRefresh){",
    "\n  async function refreshTransferReceiptNotices(){"
  );
  const state = {
    admin: false,
    personalRows: [],
    personalLoaded: false,
    personalLoading: false,
    personalLoadError: "",
    personalPromise: null,
    personalRequestVersion: 0,
    personalRefreshQueued: false
  };
  const pending = [];
  const load = new Function(
    "state", "currentUser", "roleOf", "renderWorkerDashboard",
    "rpc", "arr", "friendlyError", "window",
    loadSource + "\nreturn loadWorkerPersonalJornadas;"
  )(
    state,
    () => ({ id: "worker-1", rol: "Dependienta" }),
    () => "dependienta",
    () => {},
    () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
    value => Array.isArray(value) ? value : [],
    error => String(error && error.message || error || ""),
    {}
  );

  const first = load(false);
  const activeRequest = state.personalPromise;
  load(true);
  load(true);
  assert.equal(pending.length, 1, "forced refreshes must not start overlapping RPCs");
  assert.strictEqual(state.personalPromise, activeRequest);
  assert.equal(state.personalRefreshQueued, true);
  assert.equal(state.personalRequestVersion, 1, "an in-flight request must not be invalidated");

  pending[0].resolve([{ id: "first-result", trabaja: true }]);
  await first;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pending.length, 2, "one follow-up refresh should run after the active request");
  assert.equal(state.personalRefreshQueued, false);
  assert.equal(state.personalRequestVersion, 2);

  const secondRequest = state.personalPromise;
  pending[1].resolve([{ id: "fresh-result", trabaja: true }]);
  await secondRequest;
  assert.deepEqual(state.personalRows, [{ id: "fresh-result", trabaja: true }]);
  assert.equal(state.personalLoading, false);
  assert.equal(state.personalPromise, null);
});

test("a failed personal Jornada read always releases the loading state", async () => {
  const loadSource = extractSection("function boundedWorkspaceRead(", "async function readWorkspacePair(") + extractSection(
    "async function loadWorkerPersonalJornadas(forceRefresh){",
    "\n  async function refreshTransferReceiptNotices(){"
  );
  const state = {
    admin: false,
    personalRows: [],
    personalLoaded: false,
    personalLoading: false,
    personalLoadError: "",
    personalPromise: null,
    personalRequestVersion: 0,
    personalRefreshQueued: false
  };
  let rejectRequest;
  const load = new Function(
    "state", "currentUser", "roleOf", "renderWorkerDashboard",
    "rpc", "arr", "friendlyError", "window",
    loadSource + "\nreturn loadWorkerPersonalJornadas;"
  )(
    state,
    () => ({ id: "worker-1", rol: "Dependienta" }),
    () => "dependienta",
    () => {},
    () => new Promise((resolve, reject) => { rejectRequest = reject; }),
    value => Array.isArray(value) ? value : [],
    error => String(error && error.message || error || ""),
    {}
  );

  const request = load(false);
  rejectRequest(new Error("NETWORK_TIMEOUT"));
  await request;
  assert.equal(state.personalLoading, false);
  assert.equal(state.personalPromise, null);
  assert.equal(state.personalLoadError, "NETWORK_TIMEOUT");
});

test("the RPC wrapper retries any Jornada authentication failure once and preserves permission denials", () => {
  const rpcSource = extractSection(
    "async function rpc(name,params,options){",
    "\n  function busy("
  );
  assert.ok(rpcSource.includes("shouldReconcileJornadaSession(name,r.error)"));
  assert.ok(rpcSource.includes("recoverJornadaSessionAfterAuthFailure()"));
  assert.ok(rpcSource.includes("if(recovered)r=await requestJornadaRpc(name,args,requireFresh)"));
  assert.match(rpcSource, /BC_AUTH_SESSION_STALE/);
  assert.match(source, /code==='BC_AUTH_SESSION_STALE'\\|\\|code==='BC_AUTH_REQUIRED'/);
});
