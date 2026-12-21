"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const root=path.join(__dirname,".."),read=file=>fs.readFileSync(path.join(root,file),"utf8");
test("transfer can create destination stock first and defer its minimum",()=>{
 const sql=read("supabase/migrations/20261109150000_transfer_destination_minimum_optional.sql");
 assert.match(sql,/current_setting\('app\.bc_transfer_destination_write',true\) = 'on'/);
 assert.match(sql,/set_config\('app\.bc_transfer_destination_write','on',true\)/);
 assert.match(sql,/set_config\('app\.bc_transfer_destination_write','off',true\)/);
 assert.match(sql,/VALUES\(v_producto_id,p_destino_id,v_cantidad_final,0,now\(\)\)/);
 assert.match(sql,/private\.reclamar_idempotencia/);
 assert.doesNotMatch(sql,/DISABLE TRIGGER|DROP TRIGGER|session_replication_role/i);
 assert.match(sql,/GRANT EXECUTE ON FUNCTION public\.registrar_transferencia/);
});

test("transfer minimum fix keeps idempotency and permissions",()=>{
 const sql=read("supabase/migrations/20261109150000_transfer_destination_minimum_optional.sql");
 assert.match(sql,/CREATE OR REPLACE FUNCTION public\.registrar_transferencia/);
 assert.match(sql,/private\.reclamar_idempotencia/);
 assert.match(sql,/REVOKE ALL ON FUNCTION public\.registrar_transferencia/);
 assert.match(sql,/GRANT EXECUTE ON FUNCTION public\.registrar_transferencia/);
});
test("flavor allocation stays in one readable column in compact editor mode",()=>{
 const css=read("public/style.css");
 assert.match(css,/#form-producto\.bc-mixed-config-mode #prod-variantes-asignacion\{display:grid!important;grid-template-columns:minmax\(0,1fr\)!important/);
 assert.match(css,/bc-mixed-assignment-warehouse\{width:100%;min-width:0/);
});
test("Android picker tracks VisualViewport and Bajas focuses the visible dialog",()=>{
 const picker=read("public/js/product-select-search.js"),bajas=read("public/js/bajas-multiple.js"),css=read("public/style.css");
 assert.match(picker,/visualViewport\.addEventListener\('resize', syncViewport/);
 assert.match(picker,/visualViewport\.addEventListener\('scroll', syncViewport/);
 assert.match(css,/z-index:100800/);
 assert.match(css,/max-height:min\(calc\(var\(--bc-picker-viewport-height,100dvh\) - 28px\),720px\)/);
 assert.match(bajas,/dialog\.focus\(\{ preventScroll: true \}\)/);
});


test("origin selector refreshes product catalog before confirming source stock",()=>{
 const source=read("public/js/movimiento-multiple.js");
 assert.match(source,/async function refrescarCatalogoProductosDesdeSupabase\(\)[\s\S]*?await api\.from\('productos'\)/);
 assert.match(source,/window\.__BC_TRANSFER_PRODUCT_CATALOG_REFRESH__ = refrescarCatalogoProductosDesdeSupabase/);
 assert.match(source,/async function refrescarCatalogoPorAlmacenOrigen\(\)[\s\S]*?await refrescarCatalogoProductosDesdeSupabase\(\)/);
 assert.match(source,/__BC_TRANSFER_PRODUCT_CATALOG_CONFIRMED__/);
 assert.match(source,/catalogoActualizado = false/);
 assert.match(source,/No se pudo confirmar el cat\u00e1logo actualizado desde Supabase/);
 assert.match(source,/await actualizarInventarioConfirmado\(\)/);
});

test("transfer picker search ignores accents and matches variant parent names",()=>{
 const source=read("public/js/movimiento-multiple.js");
 assert.match(source,/function normalizarBusquedaTransferencia\(value\)/);
 assert.ok(source.includes('replace(/[\\u0300-\\u036f]/g'));
 assert.ok(source.includes('replace(/\\s+/g'))
 assert.match(source,/function productoCoincideBusquedaTransferencia\(product,query\)/);
 assert.match(source,/parent&&parent\.nombre/);
 assert.match(source,/productoCoincideBusquedaTransferencia\(p,query\)/);
});
test("transfer picker explains age-filtered search results without allowing restricted products",()=>{
  const source=fs.readFileSync("public/js/movimiento-multiple.js","utf8");
  assert.match(source,/function hasRestrictedStockMatch\(query,warehouseId\)/);
  assert.match(source,/productoRestringidoParaTransferencia\(product\)/);
  assert.match(source,/ocultos por restricciones de edad/);
  assert.match(source,/const parentId = String\(product\.producto_padre_id \|\| ''\)\.trim\(\)/);
  assert.match(source,/if \(parentId && !parent\) return true/);
  assert.match(source,/parent && parent\.restringida_por_edad === true/);
  assert.match(source,/parent && parent\.categorias/);
  assert.match(source,/return operational\.filter\(product => !productoRestringidoParaTransferencia\(product\)\)/);
});
