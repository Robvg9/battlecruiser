"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ui = fs.readFileSync(path.join(__dirname, "..", "public", "js", "bc7-jornada-ui.js"), "utf8");
const app = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
const serviceWorker = fs.readFileSync(path.join(__dirname, "..", "public", "service-worker.js"), "utf8");
const index = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");

test("release 9.5.240 versions the deferred Jornada UI consistently", () => {
  assert.match(app, /const VERSION="9.5.240"/);
  assert.match(serviceWorker, /BC_SW_VERSION = "9.5.240"/);
  assert.match(index, /app\.js\?v=9\.5\.240/);
  assert.ok(app.includes('["bc7-jornada-ui.js","8.01"]'));
  assert.ok(serviceWorker.includes("./js/bc7-jornada-ui.js?v=8.01"));
});

test("opening a workspace defers Operation and liquidation data until that tab is active", () => {
  const renderStart = ui.indexOf("function renderWorkspace(detail){");
  const renderEnd = ui.indexOf("\n  async function openWorkspace(sessionId){", renderStart);
  assert.ok(renderStart >= 0 && renderEnd > renderStart, "workspace renderer and boundary must exist");
  const render = ui.slice(renderStart, renderEnd);
  assert.ok(render.includes("activateWorkspaceTab(state.workspaceTab);"));
  assert.doesNotMatch(render, /ensureWorkspaceOperationData\(detail\)/,
    "render must not eagerly fetch Operation, checklist, catalog, or liquidation data");

  const activateStart = ui.indexOf("function activateWorkspaceTab(name){");
  const activateEnd = ui.indexOf("\n  async function openCurrentSession", activateStart);
  assert.ok(activateStart >= 0 && activateEnd > activateStart, "tab activation boundary must exist");
  const activate = ui.slice(activateStart, activateEnd);
  assert.ok(activate.includes("if(tab==='operacion'&&state.detail)"));
  assert.ok(activate.includes("ensureWorkspaceOperationData(state.detail);"));

  assert.match(ui, /if\(state\.workspaceOperationLoaded\)return Promise\.resolve\(true\);if\(state\.workspaceOperationPromise\)return state\.workspaceOperationPromise;/,
    "the existing per-session loaded/promise guards must remain in place");
  assert.ok(ui.includes("state.workspaceOperationSessionId!==sessionId"),
    "changing sessions must reset the prior session's operation-data guard");
});
