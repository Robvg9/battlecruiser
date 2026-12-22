"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

test("multiproduct transfer picker includes all products without age restriction", () => {
  const module = read("public/js/movimiento-multiple.js");
  // Verify that restriction functions are removed
  assert.ok(!module.includes("function normalizarClaveRestriccion"));
  assert.ok(!module.includes("function productoRestringidoParaTransferencia"));
  assert.ok(!module.includes("restringida_por_edad"));
  // Verify productos function exists and doesn't filter
  assert.ok(module.includes("function productos()"));
  assert.ok(!module.includes("productoRestringidoParaTransferencia"));
});

test("database no longer has age restriction guard", () => {
  const migration = read("supabase/migrations/20261222000000_remove_age_restricted_transfer_guard.sql");
  assert.ok(migration.includes("DROP TRIGGER IF EXISTS bc_transfer_line_age_restriction_guard"));
  assert.ok(migration.includes("DROP FUNCTION IF EXISTS public.bc_guard_transferencia_producto_restringido"));
  assert.ok(migration.includes("DROP COLUMN IF EXISTS restringida_por_edad"));
});

test("multiproduct transfer keeps all lines in one atomic RPC", () => {
  const module = read("public/js/movimiento-multiple.js");
  assert.match(module, /p_lineas: lineas\.map\(item => \(\{ producto_id: item\.producto_id, cantidad: item\.cantidad \}\)\)/);
  assert.match(module, /window\.ejecutarOperacion\('transferencia', payload, uiSummary\)/);
});
