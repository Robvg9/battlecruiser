"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const repoRoot = path.join(__dirname, "..");
const guardSource = fs.readFileSync(path.join(repoRoot, "public", "js", "preview-guard.js"), "utf8");
const authSource = fs.readFileSync(path.join(repoRoot, "public", "js", "auth.js"), "utf8");

async function runGuard(origin, options) {
  options = options || {};
  let getRegistrationsCalls = 0;
  let unregisterCalls = 0;
  let replacedUrl = null;
  const registrations = options.registrations || [];
  const serviceWorker = {
    controller: options.controller === false ? null : {},
    async getRegistrations() {
      getRegistrationsCalls += 1;
      return registrations;
    }
  };
  const window = {
    location: {
      origin,
      href: options.href || origin + "/",
      replace(value) { replacedUrl = value; }
    },
    fetch: async () => new Response("ok"),
    addEventListener() {}
  };
  const document = {
    readyState: "loading",
    getElementById() { return null; },
    addEventListener() {}
  };
  vm.runInNewContext(guardSource, {
    window,
    document,
    navigator: { serviceWorker },
    URL,
    Set,
    Promise,
    Response,
    console
  });
  await new Promise((resolve) => setImmediate(resolve));
  return {
    window,
    getRegistrationsCalls,
    unregisterCalls,
    replacedUrl,
    registrations
  };
}

test("branch preview unregisters its same-origin PWA worker and reloads once with a bypass marker", async () => {
  let unregisterCalls = 0;
  const origin = "https://fix-dashboard-owner-console-20261228-battlecruiser.robvg9.workers.dev";
  const registration = {
    scope: origin + "/",
    async unregister() { unregisterCalls += 1; return true; }
  };
  const result = await runGuard(origin, { registrations: [registration] });

  assert.equal(result.window.__BC_PREVIEW_READ_ONLY__, true);
  assert.equal(result.window.__BC_PREVIEW_SW_DISABLED__, true);
  assert.equal(result.window.__BC_PREVIEW_GUARD_VERSION__, "1.5");
  assert.equal(result.getRegistrationsCalls, 1);
  assert.equal(unregisterCalls, 1);
  assert.ok(result.replacedUrl);
  assert.equal(new URL(result.replacedUrl).searchParams.get("__bc_preview_sw_bypass"), "1");
});

test("preview bootstrap marker unregisters the old worker without causing a reload loop", async () => {
  const origin = "https://fix-dashboard-owner-console-20261228-battlecruiser.robvg9.workers.dev";
  let unregisterCalls = 0;
  const result = await runGuard(origin, {
    href: origin + "/index.html?__bc_preview_sw_bypass=1",
    registrations: [{
      scope: origin + "/",
      unregister: async () => { unregisterCalls += 1; return true; }
    }]
  });
  assert.equal(result.window.__BC_PREVIEW_SW_DISABLED__, true);
  assert.equal(result.getRegistrationsCalls, 1);
  assert.equal(unregisterCalls, 1);
  assert.equal(result.replacedUrl, null);
});

test("production origin does not inspect or unregister the production Service Worker", async () => {
  const origin = "https://battlecruiser.robvg9.workers.dev";
  const result = await runGuard(origin, {
    registrations: [{ scope: origin + "/", unregister: async () => true }]
  });
  assert.equal(result.window.__BC_PREVIEW_READ_ONLY__, undefined);
  assert.equal(result.window.__BC_PREVIEW_SW_DISABLED__, undefined);
  assert.equal(result.getRegistrationsCalls, 0);
  assert.equal(result.replacedUrl, null);
});

test("Auth does not register the persistent PWA Service Worker on preview origins", () => {
  assert.match(authSource, /!bcUsesPreviewAuthProxy\(\) && window\.__BC_PREVIEW_READ_ONLY__ !== true/);
});
