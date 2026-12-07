"use strict";
const { assertPwaReleaseAligned } = require("./helpers/pwa-release-contract");

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const app = fs.readFileSync("public/app.js", "utf8");
const sw = fs.readFileSync("public/service-worker.js", "utf8");
const index = fs.readFileSync("public/index.html", "utf8");
const m53 = fs.readFileSync("public/js/m53-inventario-centro.js", "utf8");
const detail = fs.readFileSync("public/js/inventario-detalle.js", "utf8");
const legacyHistory = fs.readFileSync("public/js/bc7-legacy-history.js", "utf8");
const legacyTurns = fs.readFileSync("public/js/m29-turnos-organizacion.js", "utf8");
const warehouses = fs.readFileSync("public/js/almacenes.js", "utf8");
const migration = fs.readFileSync("supabase/migrations/20261111031000_bc_jornada_current_inventory_and_unit_base.sql", "utf8");
const countMigration = fs.readFileSync("supabase/migrations/20261206080000_bc_inventory_latest_final_count_readonly.sql", "utf8");

test("M53 loads and is cached with one shared build key", () => {
  assertPwaReleaseAligned(assert,{app,serviceWorker:sw,index});
  assert.match(app, /\["m53-inventario-centro\.js","53\.13"\]/);
  assert.match(sw, /\.\/js\/m53-inventario-centro\.js\?v=53\.13/);
  assert.match(m53, /M53\.13/);
});

test("inventory shows live balance separately from last confirmed physical count", () => {
  assert.match(m53, /inventario_ultimo_cuadre_final/);
  assert.match(m53, /Saldo operativo/);
  assert.match(m53, /Último cuadre final/);
  assert.match(countMigration, /tiene_permiso\(\x27reportes\x27, \x27ver\x27\)/);
  assert.match(countMigration, /c\.tipo = \x27FINAL\x27/);
  assert.match(countMigration, /c\.estado = \x27CONFIRMADO\x27/);
  assert.match(countMigration, /DISTINCT ON \(s\.almacen_id, l\.producto_id\)/);
  assert.match(countMigration, /REVOKE ALL ON FUNCTION public\.inventario_ultimo_cuadre_final/);
});

test("mixed family parent summary replaces both family and child ordinary rows", () => {
  assert.match(m53, /const mixedParentIds = new Set\(\)/);
  assert.match(m53, /mixedParentIds\.add\(String\(row\.producto_id\)\)/);
  assert.match(m53, /!mixedVariantIds\.has\(productId\) && !mixedParentIds\.has\(productId\)/);
  assert.match(detail, /variantId && warehouseId && getClient\(\)/);
  assert.match(detail, /esc\(variant\.nombre/);
});

test("undistributed opening inventory is visible as a generic family row without an editable variant", () => {
  assert.match(migration, /Inventario inicial sin distribuir/);
  assert.match(detail, /const variantId = variant\.producto_id \|\| ''/);
  assert.match(detail, /variantId && warehouseId && getClient\(\)/);
});

test("product editor explains the retail base-unit and wholesale-presentation rule", () => {
  assert.match(index, /id="bc-unidad-base-note"/);
  assert.match(index, /almacenes minoristas siempre controlan existencias por unidades/);
  assert.match(index, /presentaciones con factor de conversión/);
});


test("legacy history remains nested in canonical Jornada while legacy turn creation is disabled", () => {
  assert.match(app, /\["bc7-legacy-history\.js","1\.0"\]/);
  assert.match(sw, /bc7-legacy-history\.js\?v=1\.0/);
  assert.match(legacyHistory, /Historial y expedientes anteriores/);
  assert.match(legacyHistory, /host\.appendChild\(legacyRoot\)/);
  assert.match(legacyTurns, /LEGACY_CREATION_ENABLED = false/);
  assert.match(legacyTurns, /var btnHtml = ''/);
});

test("warehouse detail loads only the selected warehouse projection without changing the raw transaction cache", () => {
  assert.match(warehouses, /client\.rpc\("inventario_enriquecido", \{ p_almacen_id: warehouseId \}\)/);
  assert.match(warehouses, /client\.rpc\("inventario_mixto_enriquecido", \{ p_almacen_id: warehouseId \}\)/);
  assert.match(warehouses, /var warehouseId = _almacenSeleccionadoId \|\| null/);
  assert.doesNotMatch(warehouses, /p_almacen_id: null/);
  assert.match(warehouses, /bcConTimeoutLocal\(Promise\.all/);
  assert.match(warehouses, /_cache\.stock_visual/);
  assert.match(warehouses, /const name = [\s\S]*?row\.producto \|\| "—"/);
  assert.match(warehouses, /const unit = row\.unidad \|\| \(product && product\.unidad\) \|\| "unidad"/);
  assert.match(warehouses, /const category = product && product\.categorias/);
  assert.match(warehouses, /function stockDelAlmacen\(almacenId\)[\s\S]*_cache\.stock/);
  assert.match(warehouses, /function stockVisualDelAlmacen\(almacenId\)[\s\S]*_cache\.stock_visual/);
  assert.match(warehouses, /client\.from\("stock"\)\.select\("producto_id, almacen_id, cantidad, minimo"\)/);
  assert.match(warehouses, /_cache\.stock = Array\.isArray\(stock\)/);
  assert.match(warehouses, /return \(_cache\.stock \|\| \[\]\)\.filter/);
  assert.match(index, /js\/almacenes\.js\?v=20261126\.2/);
  assert.match(sw, /js\/almacenes\.js\?v=20261126\.2/);
});;

test("inventory RPC stalls finish in a retryable error instead of an endless loading state", () => {
  assert.match(m53, /function conTiempoLimite\(promise, label\)/);
  assert.match(m53, /BC_STOCK_TIMEOUT_MS\) \|\| 12000/);
  assert.match(m53, /conTiempoLimite\(client\.rpc\('inventario_enriquecido'/);
  assert.match(m53, /conTiempoLimite\(client\.rpc\('inventario_mixto_enriquecido'/);
  assert.match(m53, /id="inv-retry-btn"/);
});

test("inventory timeout never leaves a stale connected loading label", () => {
  assert.match(m53, /connectionStatus && !_loading && _lastError/);
  assert.match(m53, /connectionStatus.textContent = \'⚠️ No se pudo cargar el inventario\'/);
});
