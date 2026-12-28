"use strict";

const fs = require("node:fs");
const path = require("node:path");

const previewName = process.env.BC_PREVIEW_NAME;
if (!previewName || !/^[a-z0-9-]+$/.test(previewName)) {
  throw new Error("BC_PREVIEW_NAME is missing or invalid.");
}
const base = "https://" + previewName + ".robvg9.workers.dev";
const appSource = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
const swSource = fs.readFileSync(path.join(__dirname, "..", "public", "service-worker.js"), "utf8");
const publicDirectory = path.join(__dirname, "..", "public");
const indexSource = fs.readFileSync(path.join(publicDirectory, "index.html"), "utf8");
const sha256 = (value) => require("node:crypto").createHash("sha256").update(String(value).replace(/\r\n/g, "\n")).digest("hex");
const REQUIRED_BOOT_ASSETS = [
  "js/preview-guard.js",
  "vendor/supabase.js",
  "js/core.js",
  "js/auth.js",
  "js/offline.js",
  "js/network-core.js",
  "js/loading-guard.js",
];

function extractBootAssetUrls(html) {
  const urls = new Map();
  const scriptPattern = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
  let match;
  while ((match = scriptPattern.exec(html))) {
    const parsed = new URL(match[1], base);
    const relativePath = decodeURIComponent(parsed.pathname).replace(/^\/+/, "");
    if (REQUIRED_BOOT_ASSETS.includes(relativePath)) {
      urls.set(relativePath, parsed.pathname + parsed.search);
    }
  }
  const missing = REQUIRED_BOOT_ASSETS.filter((asset) => !urls.has(asset));
  if (missing.length) {
    throw new Error("Preview HTML is missing boot-critical script tags: " + missing.join(", "));
  }
  return urls;
}

const bootAssetUrls = extractBootAssetUrls(indexSource);
const expectedAppVersion = (appSource.match(/const VERSION="([^"]*)"/) || [])[1];
const expectedSwVersion = (swSource.match(/BC_SW_VERSION = "([^"]*)"/) || [])[1];
if (!expectedAppVersion || !expectedSwVersion) {
  throw new Error("Could not read app.js / Service Worker version from source.");
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function fetchText(assetPath, attempt) {
  const url = base + assetPath;
  const response = await fetch(url, {
    cache: "no-store",
    headers: { "cache-control": "no-cache", pragma: "no-cache" },
    signal: AbortSignal.timeout(15000),
    redirect: "follow",
  });
  const body = await response.text();
  return {
    status: response.status,
    body,
    url: response.url,
    contentType: String(response.headers.get("content-type") || ""),
  };
}

async function verifyPreviewBootstrapEntry() {
  const response = await fetch(base + "/__bc_preview/start", {
    method: "GET",
    cache: "no-store",
    redirect: "manual",
    headers: { "cache-control": "no-cache", pragma: "no-cache" },
    signal: AbortSignal.timeout(15000),
  });
  const expected = base + "/index.html?__bc_preview_sw_bypass=1";
  if (
    response.status !== 302 ||
    response.headers.get("location") !== expected ||
    !/no-store/i.test(String(response.headers.get("cache-control") || ""))
  ) {
    throw new Error(
      "Preview startup entry failed: status=" + response.status +
      " location=" + String(response.headers.get("location") || "missing")
    );
  }
  console.log("[preview-boot] PASS — stale-Service-Worker bypass entry redirects to the current HTML");
}

async function verifyPreviewBootAssets() {
  for (const assetPath of REQUIRED_BOOT_ASSETS) {
    const sourcePath = path.join(publicDirectory, assetPath);
    const localSource = fs.readFileSync(sourcePath, "utf8");
    const assetUrl = bootAssetUrls.get(assetPath);
    const result = await fetchText(assetUrl, 1);
    if (result.status !== 200) {
      throw new Error(assetPath + " failed to load in preview: HTTP " + result.status);
    }
    if (!/javascript|ecmascript/i.test(result.contentType)) {
      throw new Error(assetPath + " has an unexpected content-type: " + (result.contentType || "missing"));
    }
    if (sha256(result.body) !== sha256(localSource)) {
      throw new Error(assetPath + " bytes do not match the reviewed commit; preview may be serving stale JavaScript.");
    }
    console.log("[preview-boot] PASS — " + assetPath + " HTTP 200, JavaScript MIME, exact source SHA");
  }
}

async function verifyPreviewAuthProxy(functionSlug) {
  const endpoint = base + "/__bc_preview/functions/v1/" + functionSlug;
  const preflight = await fetch(endpoint, {
    method: "OPTIONS",
    headers: {
      Origin: base,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "apikey, content-type",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  if (
    preflight.status !== 204 ||
    preflight.headers.get("access-control-allow-origin") !== base ||
    !String(preflight.headers.get("access-control-allow-methods") || "").includes("POST")
  ) {
    throw new Error(
      functionSlug + " preview CORS preflight failed: status=" + preflight.status +
      " allow-origin=" + String(preflight.headers.get("access-control-allow-origin") || "missing")
    );
  }

  // Safe no-credential diagnostic: the proxy must reach the real Edge Function,
  // which intentionally rejects GET with 405 before auth, rate-limit or DB work.
  const diagnostic = await fetch(endpoint, {
    method: "GET",
    headers: { Origin: base },
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  const body = await diagnostic.text();
  if (diagnostic.status !== 405 || !body.includes("Método no permitido.")) {
    throw new Error(
      functionSlug + " preview proxy did not reach the expected Edge Function: status=" +
      diagnostic.status + " body=" + body.slice(0, 160)
    );
  }
  console.log("[preview-auth] PASS — " + functionSlug + " CORS proxy + upstream route");
}

async function verifyPreviewAuthProxies() {
  await Promise.all([
    verifyPreviewAuthProxy("bc-username-login"),
    verifyPreviewAuthProxy("bc-password-recovery-admin"),
  ]);
}

(async () => {
  let consecutive = 0;
  for (let attempt = 1; attempt <= 60; attempt++) {
    try {
      const [root, index, app, sw] = await Promise.all([
        fetchText("/", attempt),
        fetchText("/index.html", attempt),
        fetchText("/app.js", attempt),
        fetchText("/service-worker.js", attempt),
      ]);
      const indexShellAligned =
        index.body.includes('<script src="app.js?v=' + expectedAppVersion + '"></script>') &&
        index.body.includes('v' + expectedAppVersion + ' — BattleCruiser');
      const rootMatchesIndex = root.status === 200 && index.status === 200 &&
        sha256(root.body) === sha256(index.body) && sha256(index.body) === sha256(indexSource);
      const aligned =
        rootMatchesIndex &&
        indexShellAligned &&
        app.status === 200 &&
        sw.status === 200 &&
        app.body.includes('const VERSION="' + expectedAppVersion + '"') && sha256(app.body) === sha256(appSource) &&
        sw.body.includes('BC_SW_VERSION = "' + expectedSwVersion + '"') && sha256(sw.body) === sha256(swSource);
      consecutive = aligned ? consecutive + 1 : 0;
      if (consecutive >= 4) {
        console.log(
          "[preview] PASS — / and /index.html share the exact shell; app.js and Service Worker HTTP 200; app=" +
          expectedAppVersion + " sw=" + expectedSwVersion
        );
        await verifyPreviewBootstrapEntry();
        await verifyPreviewBootAssets();
        await verifyPreviewAuthProxies();
        // Return normally so Undici/Node can close completed fetch sockets cleanly.
        return;
      }
      console.log(
        "[preview] attempt " + attempt + "/60: root=" + root.status +
        " index=" + index.status + " root_matches_index=" + rootMatchesIndex +
        " app=" + app.status + " service-worker=" + sw.status +
        " expected app=" + expectedAppVersion + " sw=" + expectedSwVersion
      );
    } catch (error) {
      consecutive = 0;
      console.log("[preview] attempt " + attempt + "/60: " + (error?.message || String(error)));
    }
    await delay(2000);
  }
  throw new Error("Preview assets or authenticated Edge Function proxy failed within 120 seconds.");
})().catch((error) => {
  console.error("[preview] FAIL:", error && error.stack ? error.stack : error);
  process.exitCode = 1;
});
