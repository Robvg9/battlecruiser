"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

test("asset version sync validates module source, dynamic loader, offline cache and positive tests", () => {
  const root = path.join(__dirname, "..");
  const script = path.join(root, "scripts", "sync-asset-versions.js");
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
