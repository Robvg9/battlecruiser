"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { classifyChangedFiles, validateReleaseTexts } = require("../scripts/validate-change.cjs");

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
