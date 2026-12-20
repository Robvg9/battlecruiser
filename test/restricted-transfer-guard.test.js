"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");

test("multiproduct transfer picker excludes age-restricted products", () => {
  const module = read("public/js/movimiento-multiple.js");
  assert.ok(module.includes("function normalizarClaveRestriccion"));
  assert.ok(module.includes("function productoRestringidoParaTransferencia"));
  assert.ok(module.includes("if (product.restringida_por_edad === true) return true;"));
  assert.ok(module.includes("category.restringida_por_edad === true"));
  assert.match(module, /tabaco\|cigarros\?/);
  assert.match(module, /nicotina/);
  assert.match(module, /alcohol/);
  assert.ok(module.includes("operational.filter(product => !productoRestringidoParaTransferencia(product))"));
  const uiNote = "El selector excluye art" + String.fromCharCode(237) +
    "culos de categor" + String.fromCharCode(237) + "as restringidas por edad";
  assert.ok(module.includes(uiNote));
  assert.ok(module.includes("function productoRestringidoCoincideConBusqueda(query)"));
  assert.match(module, /productoRestringidoCoincideConBusqueda\\(query\\)\\s*\\?/);
  assert.ok(module.includes("La búsqueda coincide con uno o más artículos restringidos por edad."));
  assert.ok(module.includes("No se pueden incluir en transferencias internas."));
  assert.ok(module.includes("operational.filter(product => !productoRestringidoParaTransferencia(product))"));

  const products = read("public/js/productos.js");
  assert.ok(products.includes("motivo_archivo, restringida_por_edad, categorias(nombre, restringida_por_edad), presentaciones(nombre)"));
});

test("database guard tags restricted products and blocks transfer lines independently of UI", () => {
  const migration = read("supabase/migrations/20261220073050_restrict_age_restricted_transfer_lines.sql");
  assert.ok(migration.includes("ALTER TABLE public.categorias"));
  assert.ok(migration.includes("ALTER TABLE public.productos"));
  assert.ok(migration.includes("ADD COLUMN IF NOT EXISTS restringida_por_edad boolean NOT NULL DEFAULT false;"));
  assert.ok(migration.includes("CREATE OR REPLACE FUNCTION public.bc_automarcar_producto_restringido_por_edad()"));
  assert.ok(migration.includes("IF TG_OP = 'UPDATE' AND coalesce(OLD.restringida_por_edad, false) THEN"));
  assert.ok(migration.includes("CREATE OR REPLACE FUNCTION public.bc_producto_restringido_para_transferencia(p_producto_id uuid)"));
  assert.ok(migration.includes("coalesce(p.restringida_por_edad, false)"));
  assert.ok(migration.includes("CREATE OR REPLACE FUNCTION public.bc_guard_transferencia_producto_restringido()"));
  assert.match(migration, /RAISE EXCEPTION[\s\S]*USING ERRCODE = '42501'/);
  assert.match(migration, /CREATE TRIGGER bc_transfer_line_age_restriction_guard[\s\S]*BEFORE INSERT OR UPDATE OF producto_id[\s\S]*ON public\.transferencias_lineas/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public\.bc_producto_restringido_para_transferencia\(uuid\)[\s\S]*FROM PUBLIC, anon, authenticated/);
  assert.match(migration, /SECURITY DEFINER[\s\S]*SET search_path TO 'public', 'pg_temp'/);
});

test("multiproduct transfer keeps all allowed lines in one atomic RPC", () => {
  const module = read("public/js/movimiento-multiple.js");
  assert.match(module, /p_lineas: lineas\.map\(item => \(\{ producto_id: item\.producto_id, cantidad: item\.cantidad \}\)\)/);
  assert.match(module, /window\.ejecutarOperacion\('transferencia', payload, uiSummary\)/);
});
