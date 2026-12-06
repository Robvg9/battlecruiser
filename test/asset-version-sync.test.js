"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.join(__dirname, "..");
const script = path.join(root, "scripts", "sync-asset-versions.js");

test("asset version sync validates source, dynamic loader, offline cache and positive tests", () => {
  const result = spawnSync(process.execPath, [script, "--check"], {
    cwd: root,
    encoding: "utf8",
    timeout: 15000
  });

  assert.equal(
    result.status,
    0,
    ["Asset version contract failed.", result.stdout || "", result.stderr || ""].join("\n")
  );
});

test("asset sync updates only the matching module and preserves negative fixtures", (t) => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "bc-asset-sync-"));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  for (const directory of ["scripts", "public/js", "test"]) {
    fs.mkdirSync(path.join(fixture, directory), { recursive: true });
  }
  fs.copyFileSync(script, path.join(fixture, "scripts", "sync-asset-versions.js"));

  fs.writeFileSync(
    path.join(fixture, "public/js/bc7-jornada-ui.js"),
    "// v7.80 — isolated fixture\n",
    "utf8"
  );
  fs.writeFileSync(
    path.join(fixture, "public/app.js"),
    'const modules = [["bc7-jornada-ui.js","7.79"],["other-module.js","7.14"]];\n',
    "utf8"
  );
  fs.writeFileSync(
    path.join(fixture, "public/service-worker.js"),
    'const precache = ["./js/bc7-jornada-ui.js?v=7.79","./js/other-module.js?v=7.14"];\n',
    "utf8"
  );
  fs.writeFileSync(
    path.join(fixture, "test/fixture.test.js"),
    [
      'const ui = fs.readFileSync("public/js/bc7-jornada-ui.js", "utf8");',
      'assert.match(ui, /^\\/\\/ v7\\.79/m);',
      'assert.ok(app.includes(\'["bc7-jornada-ui.js","7.79"]\'));',
      'assert.match(sw, /bc7-jornada-ui\\.js\\?v=7\\.79/);',
      'assert.equal(otherModuleVersion, "7.14");',
      'assert.match(sw, /bc7-jornada-ui\\.js\\?v=7\\.79/); // asset-version-sync:ignore intentional negative fixture'
    ].join("\n") + "\n",
    "utf8"
  );

  const run = (mode) => spawnSync(
    process.execPath,
    [path.join(fixture, "scripts", "sync-asset-versions.js"), mode],
    { cwd: fixture, encoding: "utf8", timeout: 15000 }
  );

  const fix = run("--fix");
  assert.equal(fix.status, 0, [fix.stdout || "", fix.stderr || ""].join("\n"));

  const app = fs.readFileSync(path.join(fixture, "public/app.js"), "utf8");
  const sw = fs.readFileSync(path.join(fixture, "public/service-worker.js"), "utf8");
  const tests = fs.readFileSync(path.join(fixture, "test/fixture.test.js"), "utf8");

  assert.match(app, /\["bc7-jornada-ui\.js","7\.80"\]/);
  assert.match(app, /\["other-module\.js","7\.14"\]/);
  assert.match(sw, /bc7-jornada-ui\.js\?v=7\.80/);
  assert.match(sw, /other-module\.js\?v=7\.14/);
  assert.match(tests, /\["bc7-jornada-ui\.js","7\.80"\]/);
  assert.match(tests, /bc7-jornada-ui\\.js\\\?v=7\\.80/);
  assert.match(tests, /otherModuleVersion, "7\.14"/);
  const negativeFixtureLines = tests.split(/\r?\n/).filter(line => line.includes("asset-version-sync:ignore") && line.includes("bc7-jornada-ui") && (line.includes("7.79") || line.includes("7\\.79")));
  assert.equal(negativeFixtureLines.length, 1, "the intentionally stale negative fixture must remain unchanged");

  const check = run("--check");
  assert.equal(check.status, 0, [check.stdout || "", check.stderr || ""].join("\n"));
});
