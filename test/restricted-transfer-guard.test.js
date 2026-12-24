"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

test("multiproduct transfer picker hides age-restricted goods and fails closed", () => {
  const module = read("public/js/movimiento-multiple.js");
  assert.ok(module.includes("function normalizarClaveRestriccion"));
  assert.ok(module.includes("function productoRestringidoParaTransferencia"));
  assert.ok(module.includes("product.restringida_por_edad !== false"));
  assert.ok(module.includes("operational.filter(product => !productoRestringidoParaTransferencia(product))"));
  assert.match(module, /tabaco|alcohol|cervezas/);
  assert.ok(module.includes("restringida_por_edad, categorias(nombre, restringida_por_edad)"));

  const legacyPicker = read("public/js/m-f8-trf-selects-preserve.js");
  assert.ok(legacyPicker.includes("producto.restringida_por_edad !== false"));
  assert.ok(legacyPicker.includes("parent.restringida_por_edad !== false"));
  assert.ok(legacyPicker.includes("category.restringida_por_edad !== false"));
});

test("database migration restores the server-side age-restricted transfer guard", () => {
  const migration = read("supabase/migrations/20261224080000_restore_age_restricted_transfer_guard.sql");
  assert.ok(migration.includes("ADD COLUMN IF NOT EXISTS restringida_por_edad"));
  assert.ok(migration.includes("CREATE OR REPLACE FUNCTION public.bc_producto_restringido_para_transferencia"));
  assert.ok(migration.includes("CREATE OR REPLACE FUNCTION public.bc_guard_transferencia_producto_restringido"));
  assert.ok(migration.includes("CREATE TRIGGER bc_transfer_line_age_restriction_guard"));
  assert.ok(migration.includes("ON public.transferencias_lineas"));
  assert.ok(migration.includes("REVOKE ALL ON FUNCTION public.bc_guard_transferencia_producto_restringido()"));
  assert.ok(migration.includes("FROM PUBLIC, anon, authenticated"));
  assert.ok(migration.includes("UPDATE public.productos p"));
});

test("multiproduct transfer keeps all lines in one atomic RPC", () => {
  const module = read("public/js/movimiento-multiple.js");
  assert.match(module, /p_lineas: lineas\.map\(item => \(\{ producto_id: item\.producto_id, cantidad: item\.cantidad \}\)\)/);
  assert.match(module, /window\.ejecutarOperacion\('transferencia', payload, uiSummary\)/);
});
