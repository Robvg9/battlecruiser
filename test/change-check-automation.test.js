"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { classifyChangedFiles, validateReleaseTexts, parseNameStatus, getChangedFiles } = require("../scripts/validate-change.cjs");

test("Jornada UI changes select the calendar, worker and idempotency regressions", () => {
  const plan = classifyChangedFiles(["public/js/bc7-jornada-ui.js"]);
  assert.equal(plan.full, false);
  assert.ok(plan.tests.includes("bc7-month-calendar.test.js"));
  assert.ok(plan.tests.includes("jornada-worker-dashboard.test.js"));
  assert.ok(plan.tests.includes("jornada-period-idempotency-contract.test.js"));
});

test("PWA shell changes select release and cache alignment tests", () => {
  const plan = classifyChangedFiles(["public/service-worker.js", "public/index.html"]);
  assert.equal(plan.full, false);
  assert.ok(plan.tests.includes("pwa-startup-coherence.test.js"));
  assert.ok(plan.tests.includes("version-alignment.test.js"));
});

test("database and dependency changes force the full suite", () => {
  assert.equal(classifyChangedFiles(["supabase/migrations/20261201_change.sql"]).full, true);
  assert.equal(classifyChangedFiles(["package-lock.json"]).full, true);
});

test("docs-only changes do not schedule application tests", () => {
  const plan = classifyChangedFiles(["README.md", "docs/development.md"]);
  assert.equal(plan.full, false);
  assert.deepEqual(plan.tests, []);
});

test("aligned PWA shell and Jornada module versions pass", () => {
  const result = validateReleaseTexts({
    app: 'const VERSION="9.5.185"; const modules=[["bc7-jornada-ui.js","7.81"]];',
    sw: 'var BC_SW_VERSION = "9.5.185"; "./app.js?v=9.5.185"; "./js/bc7-jornada-ui.js?v=7.81";',
    index: '<script src="app.js?v=9.5.185"></script>',
    jornada: '// v7.81 — multi-day personal Jornada grouping and paid-status calendar.'
  });
  assert.equal(result.ok, true, result.errors.join("; "));
});

test("release validator detects stale Service Worker and source markers", () => {
  const result = validateReleaseTexts({
    app: 'const VERSION="9.5.185"; const modules=[["bc7-jornada-ui.js","7.81"]];',
    sw: 'var BC_SW_VERSION = "9.5.184"; "./app.js?v=9.5.185"; "./js/bc7-jornada-ui.js?v=7.79";', // asset-version-sync:ignore intentional stale-cache fixture
    index: '<script src="app.js?v=9.5.185"></script>',
    jornada: '// v7.81 — multi-day personal Jornada grouping and paid-status calendar.'
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes("Global shell versions diverge")));
  assert.ok(result.errors.some((error) => error.includes("Jornada module/cache/source versions diverge")));
});


test("deleted application and test files force the complete suite", () => {
  for (const file of ["public/js/obsolete.js", "test/removed.test.js"]) {
    const plan = classifyChangedFiles(["D\t" + file]);
    assert.equal(plan.full, true, file);
    assert.ok(plan.fullReasons.some((reason) => reason.includes("deleted")));
  }
});

test("renames classify both paths and force the complete suite", () => {
  const entries = parseNameStatus("R097\tpublic/js/old-module.js\tpublic/js/new-module.js");
  assert.deepEqual(entries, ["R\tpublic/js/old-module.js", "R\tpublic/js/new-module.js"]);
  const plan = classifyChangedFiles(entries);
  assert.equal(plan.full, true);
  assert.equal(plan.fullReasons.length, 2);
});

test("name-status parser preserves additions, modifications and deletions", () => {
  assert.deepEqual(
    parseNameStatus("A\tpublic/js/new.js\nM\tpublic/app.js\nD\tpublic/js/old.js"),
    ["A\tpublic/js/new.js", "M\tpublic/app.js", "D\tpublic/js/old.js"]
  );
});

test("CI contract keeps the full suite exclusive to Quality and fast lane local", () => {
  const root = path.resolve(__dirname, "..");
  const quality = fs.readFileSync(path.join(root, ".github/workflows/quality.yml"), "utf8");
  const windows = fs.readFileSync(path.join(root, ".github/workflows/selfhosted-windows-test.yml"), "utf8");
  const docs = fs.readFileSync(path.join(root, "docs/development-change-fast-lane.md"), "utf8");
  assert.equal((quality.match(/npm test/g) || []).length, 1);
  assert.match(quality, /name: Full automated suite/);
  assert.ok(windows.includes("if: github.event_name == 'workflow_dispatch'"));
  assert.doesNotMatch(windows, /npm run check:change/);
  assert.doesNotMatch(quality, /npm run check:change/);
  assert.match(docs, /local-only/i);
  assert.match(docs, /Quality is the single CI owner of the complete PR suite/i);
});

test("base/head validation checks real Git refs and fails closed on empty or invalid diffs", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "bc-change-check-git-"));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" }).toString().trim();
  try {
    git("init", "-q");
    git("config", "user.name", "BattleCruiser Test");
    git("config", "user.email", "battlecruiser-test@example.invalid");
    fs.writeFileSync(path.join(root, "baseline.js"), "const baseline = true;\\n");
    fs.writeFileSync(path.join(root, "removed.js"), "const removed = true;\\n");
    git("add", "-A");
    git("commit", "-qm", "baseline");
    const base = git("rev-parse", "HEAD");

    fs.writeFileSync(path.join(root, "baseline.js"), "const baseline = false;\\n");
    fs.writeFileSync(path.join(root, "added.js"), "const added = true;\\n");
    fs.rmSync(path.join(root, "removed.js"));
    git("add", "-A");
    git("commit", "-qm", "change");
    const head = git("rev-parse", "HEAD");

    const changed = getChangedFiles({ base, head }, root);
    assert.ok(changed.includes("A\tadded.js"));
    assert.ok(changed.includes("M\tbaseline.js"));
    assert.ok(changed.includes("D\tremoved.js"));
    assert.throws(
      () => getChangedFiles({ base: head, head }, root),
      /Base\/head diff is empty; refusing/
    );
    assert.throws(() => getChangedFiles({ base: "missing-base", head }, root));
    assert.throws(() => getChangedFiles({ base, head: "missing-head" }, root));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
