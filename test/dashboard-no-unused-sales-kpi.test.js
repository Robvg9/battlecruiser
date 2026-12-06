"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const centerControl = fs.readFileSync(
  path.join(__dirname, "..", "public", "js", "centro-control.js"),
  "utf8",
);

test("dashboard omits the unused sales KPI and its sales-cache calculation", () => {
  assert.doesNotMatch(centerControl, /const ventasRecientes = _cache\.ventas/);
  assert.doesNotMatch(centerControl, /const totalVendido =/);
  assert.doesNotMatch(centerControl, /Ventas recientes/);
  assert.match(centerControl, /Productos/);
  assert.match(centerControl, /Bajo mínimo/);
});
