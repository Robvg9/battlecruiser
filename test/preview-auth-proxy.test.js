"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const worker = require("../preview-worker.mjs").default;
const authSource = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "public", "js", "auth.js"), "utf8");
const previewGuardSource = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "public", "js", "preview-guard.js"), "utf8");
const previewWorkerSource = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "preview-worker.mjs"), "utf8");
const indexSource = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "public", "index.html"), "utf8");
const serviceWorkerSource = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "public", "service-worker.js"), "utf8");
const fs = require("node:fs");
const path = require("node:path");
const previewWranglerConfig = fs.readFileSync(path.join(__dirname, "..", "wrangler.preview.toml"), "utf8");
const productionWranglerConfig = fs.readFileSync(path.join(__dirname, "..", "wrangler.toml"), "utf8");

const PREVIEW_ORIGIN = "https://bc-pr-224-battlecruiser.robvg9.workers.dev";
const VERSIONED_PREVIEW_ORIGIN = "https://5584a3ac-battlecruiser.robvg9.workers.dev";
const BRANCH_PREVIEW_ORIGIN = "https://feat-intelligent-visual-planner-v1-20261127-battlecruiser.robvg9.workers.dev";
const CURRENT_BRANCH_PREVIEW_ORIGIN = "https://fix-jornada-mobile-ux-polish-20261128-battlecruiser.robvg9.workers.dev";
const PRODUCTION_ORIGIN = "https://battlecruiser.robvg9.workers.dev";
const LOGIN_FUNCTION_URL = "https://papxnkkjtkxsitcsvcme.supabase.co/functions/v1/bc-username-login";
const LOGIN_PROXY_PATH = "/__bc_preview/functions/v1/bc-username-login";
const RECOVERY_FUNCTION_URL = "https://papxnkkjtkxsitcsvcme.supabase.co/functions/v1/bc-password-recovery-admin";
const RECOVERY_PROXY_PATH = "/__bc_preview/functions/v1/bc-password-recovery-admin";

function assetsBinding() {
  return {
    fetch: async () => new Response("static asset", { status: 200 }),
  };
}


test("preview Worker explicitly disables placement and leaves production Worker configuration untouched", () => {
  assert.match(previewWranglerConfig, /^\[placement\]\s*mode = "off"/m);
  assert.doesNotMatch(productionWranglerConfig, /^\[placement\]/m);
});

test("preview admin password recovery POST uses its own allowlisted Edge Function route", async (t) => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = null;
  let capturedInit = null;
  globalThis.fetch = async (url, init) => {
    capturedUrl = String(url);
    capturedInit = init;
    return new Response(JSON.stringify({ accepted: true }), {
      status: 200,
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": PRODUCTION_ORIGIN },
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await worker.fetch(new Request(PREVIEW_ORIGIN + RECOVERY_PROXY_PATH, {
    method: "POST",
    headers: {
      Origin: PREVIEW_ORIGIN,
      apikey: "sb_publishable_test_only",
      authorization: "Bearer fixture-owner-token",
      "content-type": "application/json",
    },
    body: JSON.stringify({ action: "list" }),
  }), { ASSETS: assetsBinding() });

  assert.equal(capturedUrl, RECOVERY_FUNCTION_URL);
  assert.equal(capturedInit.method, "POST");
  assert.equal(capturedInit.headers.get("Origin"), PRODUCTION_ORIGIN);
  assert.equal(capturedInit.headers.get("apikey"), "sb_publishable_test_only");
  assert.equal(capturedInit.headers.get("authorization"), "Bearer fixture-owner-token");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { accepted: true });
});

test("preview admin recovery proxy rejects missing and foreign origins", async (t) => {
  const originalFetch = globalThis.fetch;
  let upstreamCalls = 0;
  globalThis.fetch = async () => {
    upstreamCalls += 1;
    return new Response("unexpected", { status: 200 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  for (const origin of [null, "https://attacker.example"]) {
    const headers = { apikey: "sb_publishable_test_only", "content-type": "application/json" };
    if (origin) headers.Origin = origin;
    const response = await worker.fetch(new Request(PREVIEW_ORIGIN + RECOVERY_PROXY_PATH, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "request", identifier: "sheyla" }),
    }), { ASSETS: assetsBinding() });
    assert.equal(response.status, 403);
  }
  assert.equal(upstreamCalls, 0);
});

test("preview login POST is forwarded to the existing Edge Function with the allowlisted production Origin", async (t) => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = null;
  let capturedInit = null;
  globalThis.fetch = async (url, init) => {
    capturedUrl = String(url);
    capturedInit = init;
    return new Response(JSON.stringify({ error: "Usuario o contraseña incorrectos." }), {
      status: 401,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": PRODUCTION_ORIGIN,
      },
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await worker.fetch(new Request(PREVIEW_ORIGIN + LOGIN_PROXY_PATH, {
    method: "POST",
    headers: {
      Origin: PREVIEW_ORIGIN,
      apikey: "sb_publishable_test_only",
      "content-type": "application/json",
    },
    body: JSON.stringify({ username: "fixture-user", password: "fixture-password" }),
  }), { ASSETS: assetsBinding() });

  assert.equal(capturedUrl, LOGIN_FUNCTION_URL);
  assert.equal(capturedInit.method, "POST");
  assert.equal(capturedInit.headers.get("Origin"), PRODUCTION_ORIGIN);
  assert.equal(capturedInit.headers.get("apikey"), "sb_publishable_test_only");
  assert.equal(capturedInit.headers.get("content-type"), "application/json");
  assert.equal(response.status, 401);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { error: "Usuario o contraseña incorrectos." });
});

test("preview login proxy rejects missing or foreign Origin before making an upstream request", async (t) => {
  const originalFetch = globalThis.fetch;
  let upstreamCalls = 0;
  globalThis.fetch = async () => {
    upstreamCalls += 1;
    return new Response("unexpected", { status: 200 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  for (const origin of [null, "https://attacker.example"]) {
    const headers = {
      apikey: "sb_publishable_test_only",
      "content-type": "application/json",
    };
    if (origin) headers.Origin = origin;
    const response = await worker.fetch(new Request(PREVIEW_ORIGIN + LOGIN_PROXY_PATH, {
      method: "POST",
      headers,
      body: JSON.stringify({ username: "x", password: "y" }),
    }), { ASSETS: assetsBinding() });
    assert.equal(response.status, 403);
  }
  assert.equal(upstreamCalls, 0);
});

test("preview GET diagnostic reaches the Edge Function without counting an auth attempt", async (t) => {
  const originalFetch = globalThis.fetch;
  let capturedInit = null;
  globalThis.fetch = async (_url, init) => {
    capturedInit = init;
    return new Response(JSON.stringify({ error: "Método no permitido." }), {
      status: 405,
      headers: { "Content-Type": "application/json" },
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await worker.fetch(new Request(PREVIEW_ORIGIN + LOGIN_PROXY_PATH, {
    method: "GET",
  }), { ASSETS: assetsBinding() });

  assert.equal(capturedInit.method, "GET");
  assert.equal(capturedInit.headers.get("Origin"), PRODUCTION_ORIGIN);
  assert.equal(response.status, 405);
  assert.deepEqual(await response.json(), { error: "Método no permitido." });
});

test("non-proxy paths remain static assets", async () => {
  const response = await worker.fetch(new Request(PREVIEW_ORIGIN + "/index.html"), {
    ASSETS: assetsBinding(),
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "static asset");
});

test("preview bootstrap route bypasses an old worker's cached root shell", async () => {
  let staticAssetCalls = 0;
  const response = await worker.fetch(new Request(PREVIEW_ORIGIN + "/__bc_preview/start", {
    method: "GET",
  }), {
    ASSETS: {
      fetch: async () => {
        staticAssetCalls += 1;
        return new Response("unexpected static asset", { status: 200 });
      },
    },
  });

  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), PREVIEW_ORIGIN + "/index.html?__bc_preview_sw_bypass=1");
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.equal(staticAssetCalls, 0, "bootstrap must be handled before the static asset binding");
});

test("versioned Cloudflare preview host passes preflight through its isolated Worker", async (t) => {
  const originalFetch = globalThis.fetch;
  let upstreamCalls = 0;
  globalThis.fetch = async () => {
    upstreamCalls += 1;
    return new Response("unexpected", { status: 200 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await worker.fetch(new Request(VERSIONED_PREVIEW_ORIGIN + LOGIN_PROXY_PATH, {
    method: "OPTIONS",
    headers: {
      Origin: VERSIONED_PREVIEW_ORIGIN,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "apikey,content-type",
    },
  }), { ASSETS: assetsBinding() });

  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), VERSIONED_PREVIEW_ORIGIN);
  assert.equal(upstreamCalls, 0, "preflight must not reach Supabase");
});

test("Cloudflare branch preview host passes preflight through its isolated Worker", async (t) => {
  const originalFetch = globalThis.fetch;
  let upstreamCalls = 0;
  globalThis.fetch = async () => {
    upstreamCalls += 1;
    return new Response("unexpected", { status: 200 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await worker.fetch(new Request(BRANCH_PREVIEW_ORIGIN + LOGIN_PROXY_PATH, {
    method: "OPTIONS",
    headers: {
      Origin: BRANCH_PREVIEW_ORIGIN,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "apikey,content-type",
    },
  }), { ASSETS: assetsBinding() });

  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), BRANCH_PREVIEW_ORIGIN);
  assert.equal(upstreamCalls, 0, "branch preview preflight must not reach Supabase");
});

test("current Jornada integration branch preview passes its exact-origin preflight", async (t) => {
  const originalFetch = globalThis.fetch;
  let upstreamCalls = 0;
  globalThis.fetch = async () => {
    upstreamCalls += 1;
    return new Response("unexpected", { status: 200 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await worker.fetch(new Request(CURRENT_BRANCH_PREVIEW_ORIGIN + LOGIN_PROXY_PATH, {
    method: "OPTIONS",
    headers: {
      Origin: CURRENT_BRANCH_PREVIEW_ORIGIN,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "apikey,content-type",
    },
  }), { ASSETS: assetsBinding() });

  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), CURRENT_BRANCH_PREVIEW_ORIGIN);
  assert.equal(upstreamCalls, 0, "preflight must not reach Supabase");
});

test("current Jornada integration branch preview login POST uses the isolated proxy", async (t) => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = null;
  let capturedInit = null;
  globalThis.fetch = async (url, init) => {
    capturedUrl = String(url);
    capturedInit = init;
    return new Response(JSON.stringify({ error: "Usuario o contraseña incorrectos." }), {
      status: 401,
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": PRODUCTION_ORIGIN },
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await worker.fetch(new Request(CURRENT_BRANCH_PREVIEW_ORIGIN + LOGIN_PROXY_PATH, {
    method: "POST",
    headers: {
      Origin: CURRENT_BRANCH_PREVIEW_ORIGIN,
      apikey: "sb_publishable_test_only",
      "content-type": "application/json",
    },
    body: JSON.stringify({ username: "fixture-user", password: "fixture-password" }),
  }), { ASSETS: assetsBinding() });

  assert.equal(capturedUrl, LOGIN_FUNCTION_URL);
  assert.equal(capturedInit.headers.get("Origin"), PRODUCTION_ORIGIN);
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "Usuario o contraseña incorrectos." });
});

test("versioned Cloudflare preview login POST reaches Supabase through the production-origin proxy", async (t) => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = null;
  let capturedInit = null;
  globalThis.fetch = async (url, init) => {
    capturedUrl = String(url);
    capturedInit = init;
    return new Response(JSON.stringify({ error: "Usuario o contraseña incorrectos." }), {
      status: 401,
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": PRODUCTION_ORIGIN },
    });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const response = await worker.fetch(new Request(VERSIONED_PREVIEW_ORIGIN + LOGIN_PROXY_PATH, {
    method: "POST",
    headers: {
      Origin: VERSIONED_PREVIEW_ORIGIN,
      apikey: "sb_publishable_test_only",
      "content-type": "application/json",
    },
    body: JSON.stringify({ username: "fixture-user", password: "fixture-password" }),
  }), { ASSETS: assetsBinding() });

  assert.equal(capturedUrl, LOGIN_FUNCTION_URL);
  assert.equal(capturedInit.headers.get("Origin"), PRODUCTION_ORIGIN);
  assert.equal(capturedInit.headers.get("apikey"), "sb_publishable_test_only");
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "Usuario o contraseña incorrectos." });
});

test("versioned preview Worker does not accept a different preview's Origin", async (t) => {
  const originalFetch = globalThis.fetch;
  let upstreamCalls = 0;
  globalThis.fetch = async () => {
    upstreamCalls += 1;
    return new Response("unexpected", { status: 200 });
  };
  t.after(() => { globalThis.fetch = originalFetch; });

  const foreignPreviewOrigin = "https://deadbeef-battlecruiser.robvg9.workers.dev";
  const response = await worker.fetch(new Request(VERSIONED_PREVIEW_ORIGIN + LOGIN_PROXY_PATH, {
    method: "POST",
    headers: {
      Origin: foreignPreviewOrigin,
      apikey: "sb_publishable_test_only",
      "content-type": "application/json",
    },
    body: JSON.stringify({ username: "x", password: "y" }),
  }), { ASSETS: assetsBinding() });

  assert.equal(response.status, 403);
  assert.equal(upstreamCalls, 0);
});

test("preview auth and startup guards are versioned consistently and keep the PWA worker out of previews", () => {
  const authAsset = "auth.js?v=9.5.266-update-version-gate";
  const guardAsset = "preview-guard.js?v=1.5";
  assert.ok(indexSource.includes('src="js/' + authAsset + '"'));
  assert.ok(serviceWorkerSource.includes('"./js/' + authAsset + '"'));
  assert.ok(indexSource.includes('src="js/' + guardAsset + '"'));
  assert.ok(serviceWorkerSource.includes('"./js/' + guardAsset + '"'));
  assert.match(previewGuardSource, /__BC_PREVIEW_SW_DISABLED__\s*=\s*true/);
  assert.match(previewGuardSource, /getRegistrations\(\)/);
  assert.match(previewGuardSource, /unregister\(\)/);
  assert.match(previewGuardSource, /__bc_preview_sw_bypass/);
  assert.match(authSource, /!bcUsesPreviewAuthProxy\(\) && window\.__BC_PREVIEW_READ_ONLY__ !== true/);
  assert.match(previewWorkerSource, /"\/js\/preview-guard\.js"[\s\S]*"\/vendor\/supabase\.js"[\s\S]*"\/js\/auth\.js"/);
  assert.doesNotMatch(indexSource, /js\/auth\.js\?v=9\.5\.120/);
  assert.doesNotMatch(serviceWorkerSource, /js\/auth\.js\?v=9\.5\.120/);
});

test("frontend uses the exact preview-only same-origin login endpoint and keeps LIVE direct", () => {
  assert.ok(authSource.includes("https://bc-pr-224-battlecruiser.robvg9.workers.dev"));
  assert.ok(authSource.includes("https://ux-jornada-mobile-ux-polish-20261128-battlecruiser.robvg9.workers.dev") === false,
    "branch previews are matched by the generic hostname rule, not a hardcoded branch list");
  assert.ok(authSource.includes("function bcUsesPreviewAuthProxy()"));
  assert.ok(authSource.includes("const PREVIEW_HOST_PATTERN = /^https:\\/\\/[a-z0-9][a-z0-9-]*-battlecruiser\\.robvg9\\.workers\\.dev$/i;"));
  const previewHostPattern = /^https:\/\/[a-z0-9][a-z0-9-]*-battlecruiser\.robvg9\.workers\.dev$/i;
  assert.equal(previewHostPattern.test(CURRENT_BRANCH_PREVIEW_ORIGIN), true);
  assert.equal(previewHostPattern.test(VERSIONED_PREVIEW_ORIGIN), true);
  assert.equal(previewHostPattern.test(PRODUCTION_ORIGIN), false, "LIVE must stay outside the preview proxy");
  assert.ok(authSource.includes("return bcUsesPreviewAuthProxy()"));
  assert.match(authSource, /\? "\/__bc_preview\/functions\/v1\/bc-username-login"/);
  assert.match(authSource, /: SUPABASE_URL \+ "\/functions\/v1\/bc-username-login"/);
  assert.equal((authSource.match(/bcUsernameLoginEndpoint\(\)/g) || []).length, 2,
    "only login must use the preview endpoint selector");
  assert.match(authSource, /bc-password-recovery-admin/);
  assert.match(authSource, /function bcPasswordRecoveryEndpoint\(\)/);
  assert.equal((authSource.match(/bcPasswordRecoveryEndpoint\(\)/g) || []).length, 3,
    "request and mandatory-change completion must route through the preview endpoint selector");
});
