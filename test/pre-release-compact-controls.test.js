"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (name) => fs.readFileSync(path.join(__dirname, "..", "public", "js", name), "utf8");
const reportDashboard = read("m42-reportes-dashboard.js");
const reportModal = read("m73-reportes-ux-modal.js");
const salon = read("ui-visual-salon.js");

test("Report filters stay in two columns on narrow screens", () => {
  assert.match(reportDashboard, /#tab-reportes\.bc-m42 \.bc-m42-filters\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}/);
  assert.match(reportModal, /#bc-m73-report-modal \.bc-m42-filters\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}/);
});

test("System submenu places Connectivity and Preferences side by side", () => {
  assert.match(salon, /\.bc-nav-group-items\{display:none;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(salon, /\.bc-nav-group\.expanded \.bc-nav-group-items\{display:grid\}/);
});
