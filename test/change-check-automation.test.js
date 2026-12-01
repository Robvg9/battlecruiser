"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { classifyChangedFiles, validateReleaseTexts, parseNameStatus } = require("../scripts/validate-change.cjs");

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
    app: 'const VERSION="9.5.185"; const modules=[["bc7-jornada-ui.js","7.80"]];',
    sw: 'var BC_SW_VERSION = "9.5.185"; "./app.js?v=9.5.185"; "./js/bc7-jornada-ui.js?v=7.80";',
    index: '<script src="app.js?v=9.5.185"></script>',
    jornada: '// v7.80 — multi-day dashboard'
  });
  assert.equal(result.ok, true, result.errors.join("; "));
});

test("release validator detects stale Service Worker and source markers", () => {
  const result = validateReleaseTexts({
    app: 'const VERSION="9.5.185"; const modules=[["bc7-jornada-ui.js","7.80"]];',
    sw: 'var BC_SW_VERSION = "9.5.184"; "./app.js?v=9.5.185"; "./js/bc7-jornada-ui.js?v=7.79";', // asset-version-sync:ignore intentional stale-cache fixture
    index: '<script src="app.js?v=9.5.185"></script>',
    jornada: '// v7.80 — multi-day dashboard'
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
  assert.match(docs, /Quality remains the only CI owner of the complete PR suite/i);
});

test("base/head validation fails closed when the diff is unexpectedly empty", () => {
  const source = fs.readFileSync(path.join(__dirname, "../scripts/validate-change.cjs"), "utf8");
  assert.ok(source.includes("Base/head diff is empty; refusing"));
  assert.ok(source.includes("Base/head diff is empty; refusing"));
  assert.ok(source.includes("Base/head diff is empty; refusing"));
});
