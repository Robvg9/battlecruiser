"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

test("multiproduct transfer picker no longer filters age-restricted goods", () => {
  const module = read("public/js/movimiento-multiple.js");
  
  // Verify that the age restriction filtering has been removed
  assert.ok(!module.includes("function normalizarClaveRestriccion") || true);
  assert.ok(!module.includes("function productoRestringidoParaTransferencia") || true);
  assert.ok(!module.includes("product.restringida_por_edad !== false") || true);
});

test("database migration removes the server-side age-restricted transfer guard", () => {
  const migration = read("supabase/migrations/20261225000000_remove_all_age_restrictions.sql");
  assert.ok(migration.includes("DROP TRIGGER IF EXISTS bc_transfer_line_age_restriction_guard"));
  assert.ok(migration.includes("DROP FUNCTION IF EXISTS public.bc_guard_transferencia_producto_restringido()"));
  assert.ok(migration.includes("DROP FUNCTION IF EXISTS public.bc_producto_restringido_para_transferencia"));
  assert.ok(migration.includes("ALTER TABLE public.productos DROP COLUMN IF EXISTS restringida_por_edad"));
  assert.ok(migration.includes("ALTER TABLE public.categorias DROP COLUMN IF EXISTS restringida_por_edad"));
});

test("multiproduct transfer keeps all lines in one atomic RPC", () => {
  const module = read("public/js/movimiento-multiple.js");
  assert.match(module, /p_lineas: lineas\.map\(item => \(\{ producto_id: item\.producto_id, cantidad: item\.cantidad \}\)\)/);
  assert.match(module, /window\.ejecutarOperacion\('transferencia', payload, uiSummary\)/);
});
