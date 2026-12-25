"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const MODULES = [
  ["m18-ciclos-ux.js", ["home"], ["authRequired"]],
  ["turno-cash-handover-ui.js", ["refresh"], ["clearForLogout"]],
  ["m35-turnos-asignaciones-fix.js", ["cargarUsuarios"], ["clearUsers"]],
  ["hotfix-pulido-20260903.js", ["ensureWarehouses", "preloadStock", "loadPresentaciones"], []],
  ["m73-reportes-ux-modal.js", ["refreshReports", "refreshTopProducts"], []],
  ["jornada-price-changes.js", ["clearMarkup", "refreshPending", "ensureOwnerButton", "refreshMarkup"], ["clearMarkup"]],
  ["m29-turnos-organizacion.js", ["renderHome"], []],
  ["m27-3-fe-cierre-entrega.js", ["updateCerrarBtn", "cargarEntregasPendientes"], []],
  ["hotfix-pulido-20260903c.js", ["load"], []],
  ["usuarios-permisos-rest.js", ["refrescarUsuarios", "refrescarRolesAdmin"], []]
];

function readModule(name) {
  return fs.readFileSync(path.join(__dirname, "../public/js", name), "utf8");
}

// Extract the actual auth-session callback so this fixture executes its code,
// rather than merely checking that the event name exists in a source string.
function extractAuthListener(source, name) {
  const eventAt = source.indexOf("bc:auth-session-state");
  assert.ok(eventAt >= 0, name + " must subscribe to bc:auth-session-state");
  const start = source.indexOf("function", eventAt);
  assert.ok(start >= 0, name + " must use a function callback for the auth event");
  const bodyStart = source.indexOf("{", start);
  assert.ok(bodyStart >= 0, name + " auth callback must have a body");

  let depth = 0;
  let quote = "";
  let escaped = false;
  let lineComment = false;
  let blockComment = false;

  for (let i = bodyStart; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];

    if (lineComment) {
      if (ch === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (ch === "*" && next === "/") {
        blockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === "/" && next === "/") {
      lineComment = true;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      blockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(name + " auth callback has unbalanced braces");
}

function makeFixture() {
  const calls = [];
  const timers = [];
  const elements = new Map();
  const record = (name) => function () { calls.push(name); };
  function element(id) {
    return {
      id,
      hidden: false,
      innerHTML: "",
      removed: false,
      cleared: false,
      classList: {
        contains(name) { return name === "visible"; },
        add() {},
        remove() { this.wasRemoved = true; }
      },
      setAttribute() {},
      remove() { this.removed = true; },
      replaceChildren() { this.cleared = true; }
    };
  }
  const tab = element("tab-ciclos");
  const window = {
    __BC_M29_STAFF_CACHE__: [],
    __BC_M29_STAFF_CACHE_LOADED__: false,
    __BC_STOCK_MAP: {},
    setTimeout(fn) { timers.push(fn); return timers.length; },
    dispatchEvent() {},
    refrescarReportes: undefined
  };
  const document = {
    body: { style: { overflow: "hidden" } },
    getElementById(id) {
      if (id === "tab-ciclos") return tab;
      if (!elements.has(id)) elements.set(id, element(id));
      return elements.get(id);
    },
    querySelector() { return element("query-selector-result"); }
  };
  const state = {
    authRevision: 0,
    turno: { id: "fixture-turn" },
    sesiones: [{ id: "fixture-session" }],
    entregas: [{ id: "fixture-delivery" }],
    isAdmin: true,
    turnos: [{ id: "fixture-turn" }],
    loadOk: true,
    errorMsg: "fixture"
  };
  const root = element("m29-root");
  const context = {
    window,
    document,
    state,
    HOME_MARK: "data-bc-m29-home",
    CC_BLOCK_ID: "fixture-cash-block",
    NOTIF_ID: "fixture-cash-notice",
    STYLE_ID: "bc-jpc-style",
    MODAL_ID: "bc-jpc-owner-modal",
    GATE_ID: "bc-jpc-attendant-gate",
    NOTICE_ID: "bc-jpc-prestart-notice",
    GATE_ID: "fixture-price-gate",
    priorBodyOverflow: "hidden",
    currentGate: {},
    refreshing: true,
    pendingRevision: 0,
    ownerActionAvailable: true, availabilityRequest: 0, verifiedOwner: 'fixture',
    STOCK_MAP: { fixture: 1 },
    STOCK_READY: true,
    _usuariosCache: [{ id: "fixture-user" }],
    _rolesCache: [{ id: "fixture-role" }],
    _permisosRolActual: ["fixture-permission"],
    _rolExpandidoId: "fixture-role",
    authReadyForAdminReads: () => true,
    root: () => root,
    authRequired: record("authRequired"),
    home: record("home"),
    refresh: record("refresh"),
    clearForLogout: record("clearForLogout"),
    cargarUsuarios: record("cargarUsuarios"),
    clearUsers: record("clearUsers"),
    ensureWarehouses: record("ensureWarehouses"),
    preloadStock: record("preloadStock"),
    loadPresentaciones: record("loadPresentaciones"),
    refreshReports: record("refreshReports"),
    refreshTopProducts: record("refreshTopProducts"),
    refreshPending: record("refreshPending"),
    ensureOwnerButton: record("ensureOwnerButton"),
    clearMarkup: record("clearMarkup"),
    refreshMarkup: record("refreshMarkup"),
    renderHome: record("renderHome"),
    updateCerrarBtn: record("updateCerrarBtn"),
    cargarEntregasPendientes: record("cargarEntregasPendientes"),
    load: record("load"),
    refrescarUsuarios: record("refrescarUsuarios"),
    refrescarRolesAdmin: record("refrescarRolesAdmin"),
    setEmpty: record("setEmpty"),
    setTimeout: window.setTimeout
  };
  function flushTimers() {
    let guard = 0;
    while (timers.length && guard++ < 30) timers.shift()();
    assert.ok(guard < 30, "auth callbacks must not create an endless timer loop");
  }
  return { calls, context, state, window, document, elements, root, flushTimers };
}

function runAuthListener(name, event) {
  const fixture = makeFixture();
  const source = readModule(name);
  const callback = extractAuthListener(source, name);
  const listener = vm.runInNewContext("(" + callback + ")", fixture.context, { filename: name });
  listener(event);
  fixture.flushTimers();
  return fixture;
}

test("isolated authenticated session resumes every protected startup module", () => {
  for (const [name, expected] of MODULES) {
    const fixture = runAuthListener(name, { detail: { authenticated: true, status: "authenticated", event: "SIGNED_IN", revision: 1 } });
    assert.deepEqual([...fixture.calls].sort(), [...expected].sort(), name + " must resume its protected reads after SIGNED_IN");
  }
});

test("logout clears private state in modules with explicit auth cleanup", () => {
  for (const [name, , cleanupCalls] of MODULES) {
    if (!cleanupCalls.length) continue;
    const fixture = runAuthListener(name, { detail: { authenticated: false, status: "anonymous", event: "SIGNED_OUT", revision: 2 } });
    assert.deepEqual([...fixture.calls].sort(), [...cleanupCalls].sort(), name + " must clear its private view after SIGNED_OUT");
  }
  const m18 = runAuthListener("m18-ciclos-ux.js", { detail: { authenticated: false, status: "anonymous", event: "SIGNED_OUT", revision: 2 } });
  assert.equal(m18.state.turno, null);
  assert.equal(m18.state.sesiones.length, 0);
  assert.equal(m18.state.entregas.length, 0);

  const stock = runAuthListener("hotfix-pulido-20260903.js", { detail: { authenticated: false, status: "anonymous", event: "SIGNED_OUT", revision: 2 } });
  assert.equal(stock.context.STOCK_READY, false);
  assert.deepEqual(Object.keys(stock.context.STOCK_MAP), []);

  const price = runAuthListener("jornada-price-changes.js", { detail: { authenticated: false, status: "anonymous", event: "SIGNED_OUT", revision: 2 } });
  assert.equal(price.context.ownerActionAvailable, false);
  assert.equal(price.context.currentGate, null);
  assert.equal(price.context.refreshing, false);

  const m29 = runAuthListener("m29-turnos-organizacion.js", { detail: { authenticated: false, status: "anonymous", event: "SIGNED_OUT", revision: 2 } });
  assert.equal(m29.state.isAdmin, false);
  assert.equal(m29.state.turnos.length, 0);
  assert.equal(m29.root.innerHTML.includes("Inicia sesión"), true);

  const admin = runAuthListener("usuarios-permisos-rest.js", { detail: { authenticated: false, status: "anonymous", event: "SIGNED_OUT", revision: 2 } });
  assert.equal(admin.context._usuariosCache.length, 0);
  assert.equal(admin.context._rolesCache.length, 0);
  assert.equal(admin.context._permisosRolActual.length, 0);
});
