"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const COMPAT = path.join(ROOT, "test", "node-global-compat.js");

const JOURNADA_TESTS = [
  "bc7-month-calendar.test.js",
  "bc7-period-reschedule.test.js",
  "jornada-multiday-worker-dashboard-grouping.test.js",
  "jornada-period-idempotency-contract.test.js",
  "jornada-worker-dashboard.test.js",
  "step7-jornada-ui-contract.test.js"
];

const RELEASE_TESTS = [
  "jornada-worker-dashboard.test.js",
  "pwa-startup-coherence.test.js",
  "pwa-update-cache-cleanup.test.js",
  "release-provenance.test.js",
  "step7-jornada-ui-contract.test.js",
  "version-alignment.test.js"
];

function classifyChangedFiles(input) {
  const tests = new Set();
  const ignored = [];
  const fullReasons = [];
  const files = [...new Set((input || []).map((file) => String(file).replace(/\\/g, "/").replace(/^\.\/+/, "")))];

  for (const raw of files) {
    const statusMatch = raw.match(/^([A-Z])\t(.*)$/);
    const status = statusMatch ? statusMatch[1] : "M";
    const file = statusMatch ? statusMatch[2] : raw;
    if (!file || /^(docs|documentation)\//i.test(file) || /\.(md|txt|rst)$/i.test(file)) {
      ignored.push(file);
      continue;
    }
    if (status !== "A" && status !== "M") {
      fullReasons.push(file + " was " + ({ D: "deleted", R: "renamed", C: "copied" }[status] || ("changed with status " + status)) + "; review both sides and run the complete suite");
      continue;
    }
    if (file === "public/js/bc7-jornada-ui.js") {
      JOURNADA_TESTS.forEach((name) => tests.add(name));
      continue;
    }
    if (["public/app.js", "public/service-worker.js", "public/index.html"].includes(file)) {
      RELEASE_TESTS.forEach((name) => tests.add(name));
      continue;
    }
    if (file === "scripts/validate-change.cjs") {
      tests.add("change-check-automation.test.js");
      continue;
    }
    if (file.startsWith("test/") && file.endsWith(".test.js")) {
      tests.add(path.basename(file));
      continue;
    }
    if (file.startsWith("supabase/migrations/")) {
      fullReasons.push(file + " changes database contract/migrations");
      continue;
    }
    if (["package.json", "package-lock.json", "wrangler.toml", "wrangler.preview.toml"].includes(file)) {
      fullReasons.push(file + " changes runtime/dependency configuration");
      continue;
    }
    if (file.startsWith(".github/workflows/")) {
      fullReasons.push(file + " changes CI/deployment behavior");
      continue;
    }
    if (file.startsWith("test/") || file.startsWith("scripts/") || file.startsWith("public/")) {
      fullReasons.push(file + " has no safe focused-test mapping");
      continue;
    }
    fullReasons.push(file + " is not classified; use the complete suite");
  }

  return { files, tests: [...tests].sort(), ignored, full: fullReasons.length > 0, fullReasons };
}

function validateReleaseTexts(input) {
  const app = String(input.app || "");
  const sw = String(input.sw || "");
  const index = String(input.index || "");
  const jornada = String(input.jornada || "");
  const errors = [];

  const appVersion = app.match(/const\s+VERSION\s*=\s*"([^"]+)"/);
  const swVersion = sw.match(/BC_SW_VERSION\s*=\s*"([^"]+)"/);
  const indexVersion = index.match(/app\.js\?v=([^"'&\s]+)/);
  const swAppVersion = sw.match(/\.\/app\.js\?v=([^"'&\s]+)/);
  const appJornada = app.match(/\["bc7-jornada-ui\.js","([^"]+)"\]/);
  const swJornada = sw.match(/\.\/js\/bc7-jornada-ui\.js\?v=([^"'&\s]+)/);
  const sourceJornada = jornada.match(/^\/\/\s*v([0-9][A-Za-z0-9._-]*)/m);

  const captures = [
    ["app.js shell version", appVersion],
    ["Service Worker shell version", swVersion],
    ["index.html shell asset version", indexVersion],
    ["Service Worker app shell cache key", swAppVersion],
    ["app.js Jornada module version", appJornada],
    ["Service Worker Jornada cache key", swJornada],
    ["Jornada source marker", sourceJornada]
  ];
  for (const [label, match] of captures) {
    if (!match) errors.push("Missing " + label);
  }

  if (captures.every(([, match]) => match)) {
    const shell = [appVersion[1], swVersion[1], indexVersion[1], swAppVersion[1]];
    if (!shell.every((version) => version === shell[0])) {
      errors.push("Global shell versions diverge: " + shell.join(" / "));
    }
    const jornadaVersions = [appJornada[1], swJornada[1], sourceJornada[1]];
    if (!jornadaVersions.every((version) => version === jornadaVersions[0])) {
      errors.push("Jornada module/cache/source versions diverge: " + jornadaVersions.join(" / "));
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    versions: {
      app: appVersion && appVersion[1],
      serviceWorker: swVersion && swVersion[1],
      index: indexVersion && indexVersion[1],
      serviceWorkerApp: swAppVersion && swAppVersion[1],
      jornadaApp: appJornada && appJornada[1],
      jornadaServiceWorker: swJornada && swJornada[1],
      jornadaSource: sourceJornada && sourceJornada[1]
    }
  };
}

function readReleaseFiles(root = ROOT) {
  const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
  return validateReleaseTexts({
    app: read("public/app.js"),
    sw: read("public/service-worker.js"),
    index: read("public/index.html"),
    jornada: read("public/js/bc7-jornada-ui.js")
  });
}

function git(args, allowFailure = false, cwd = ROOT) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0 && !allowFailure) {
    throw new Error((result.stderr || result.stdout || "git command failed").trim());
  }
  return String(result.stdout || "").trim();
}

function parseArgs(argv) {
  const options = {
    base: process.env.BC_CHANGE_BASE_SHA || "",
    head: process.env.BC_CHANGE_HEAD_SHA || "HEAD",
    full: false,
    list: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--full") options.full = true;
    else if (arg === "--list") options.list = true;
    else if (arg === "--base" && argv[i + 1]) options.base = argv[++i];
    else if (arg === "--head" && argv[i + 1]) options.head = argv[++i];
    else throw new Error("Unknown/incomplete option: " + arg);
  }
  return options;
}

function parseNameStatus(output) {
  const entries = [];
  const lines = String(output || "").split(/\r?\n/).filter(Boolean);
  for (const line of lines) {
    const fields = line.split("\t");
    const status = fields[0][0];
    if (status === "R" || status === "C") {
      if (fields.length < 3 || !fields[1] || !fields[2]) {
        throw new Error("Malformed git rename/copy status: " + line);
      }
      entries.push(status + "\t" + fields[1], status + "\t" + fields[2]);
    } else {
      if (fields.length < 2 || !fields[1]) throw new Error("Malformed git name-status entry: " + line);
      entries.push(status + "\t" + fields[1]);
    }
  }
  return entries;
}

function getChangedFiles(options, cwd = ROOT) {
  if (options.base) {
    git(["rev-parse", "--verify", options.base + "^{commit}"], false, cwd);
    git(["rev-parse", "--verify", options.head + "^{commit}"], false, cwd);
    git(["merge-base", options.base, options.head], false, cwd);
    const output = git(["diff", "--name-status", "-M", options.base + "..." + options.head], false, cwd);
    if (!output) throw new Error("Base/head diff is empty; refusing to treat an unavailable or unexpected PR diff as PASS.");
    return parseNameStatus(output);
  }
  const tracked = parseNameStatus(git(["diff", "--name-status", "-M", "HEAD"], true, cwd));
  const staged = parseNameStatus(git(["diff", "--cached", "--name-status", "-M"], true, cwd));
  const untracked = git(["ls-files", "--others", "--exclude-standard"], true, cwd)
    .split(/\r?\n/).filter(Boolean).map((file) => "A\t" + file);
  return [...new Set([...tracked, ...staged, ...untracked])];
}

function run(command, args, label) {
  console.log("\n[CHANGE-CHECK] " + label);
  const result = spawnSync(command, args, {
    cwd: ROOT,
    stdio: "inherit",
    windowsHide: false,
    shell: process.platform === "win32" && command === "npm",
    env: { ...process.env, NODE_OPTIONS: "" }
  });
  if (result.error) {
    console.error("[CHANGE-CHECK] Could not start " + label + ": " + result.error.message);
    return false;
  }
  if (result.status !== 0) {
    console.error("[CHANGE-CHECK] FAIL " + label + " (exit=" + result.status + ")");
    return false;
  }
  console.log("[CHANGE-CHECK] PASS " + label);
  return true;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.full) {
    process.exitCode = run("npm", ["test"], "complete test suite") ? 0 : 1;
    return;
  }

  const files = getChangedFiles(options);
  if (!files.length) {
    console.log("[CHANGE-CHECK] No changed files detected. Use --full to force npm test.");
    return;
  }

  const plan = classifyChangedFiles(files);
  console.log("[CHANGE-CHECK] Changed files: " + plan.files.length);
  plan.files.forEach((file) => console.log("  - " + file));

  const release = readReleaseFiles();
  if (!release.ok) {
    release.errors.forEach((error) => console.error("[CHANGE-CHECK] " + error));
    process.exitCode = 1;
    return;
  }
  console.log("[CHANGE-CHECK] PWA versions aligned: shell " + release.versions.app + "; Jornada " + release.versions.jornadaApp);

  const javascript = plan.files.filter((file) => file.endsWith(".js") && fs.existsSync(path.join(ROOT, file)));
  for (const file of javascript) {
    if (!run(process.execPath, ["--check", path.join(ROOT, file)], "syntax " + file)) {
      process.exitCode = 1;
      return;
    }
  }

  if (plan.full) {
    console.log("\n[CHANGE-CHECK] Full suite required:");
    if (options.list) {
      plan.fullReasons.forEach((reason) => console.log("  - " + reason));
      return;
    }
    plan.fullReasons.forEach((reason) => console.log("  - " + reason));
    process.exitCode = run("npm", ["test"], "complete test suite") ? 0 : 1;
    return;
  }

  const selected = plan.tests.map((name) => path.join(ROOT, "test", name));
  const missing = plan.tests.filter((name) => !fs.existsSync(path.join(ROOT, "test", name)));
  if (missing.length) {
    console.error("[CHANGE-CHECK] Missing mapped tests: " + missing.join(", "));
    process.exitCode = 1;
    return;
  }
  if (!selected.length) {
    console.log("[CHANGE-CHECK] No executable code/test changes. Focused checks skipped.");
    return;
  }
  console.log("[CHANGE-CHECK] Focused tests selected: " + plan.tests.join(", "));
  if (options.list) return;

  const args = ["-r", COMPAT, "--test", "--test-force-exit", "--test-timeout=120000", ...selected];
  process.exitCode = run(process.execPath, args, "focused regression tests") ? 0 : 1;
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error("[CHANGE-CHECK] " + error.message);
    process.exitCode = 1;
  }
}

module.exports = { classifyChangedFiles, validateReleaseTexts, parseNameStatus, getChangedFiles };
