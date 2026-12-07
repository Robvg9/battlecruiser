"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const read=file=>fs.readFileSync(path.join(__dirname,"..",file),"utf8");
const { assertPwaReleaseAligned, assertModuleCacheAligned } = require("./helpers/pwa-release-contract");
const INDEX=read("public/index.html");
const REVIEW=read("public/js/jornada-owner-review.js");
const MIGRATION=read("supabase/migrations/20261114190000_jornada_historical_price_cost_overrides.sql");
const TRANCHE_MIGRATION=read("supabase/migrations/20261115003500_jornada_historic_price_tranches.sql");
const APP=read("public/app.js"),SW=read("public/service-worker.js");

test("Owner review keeps the approval footer outside the scrollable content",()=>{
  assert.match(REVIEW,/\.bcjr-dialog\{display:flex;flex-direction:column/);
  assert.match(REVIEW,/#bcjr-content\{flex:1 1 auto;min-height:0;overflow:auto/);
  assert.match(REVIEW,/\.bcjr-footer\{position:static/);
});
test("Product review can switch between stock and financial columns",()=>{
  assert.match(REVIEW,/data-bcjr-table-view="stock"/);
  assert.match(REVIEW,/data-bcjr-table-view="finance"/);
  assert.match(REVIEW,/data-bcjr-view="stock"/);
  assert.match(REVIEW,/data-bcjr-open-count/);
  assert.match(REVIEW,/x\.inventario_final_original!=null\?/,"count correction is only offered when a final-cut row exists");
  assert.match(REVIEW,/table\.dataset\.bcjrView=view/);
});
test("Review evidence is optional in collapsible panels",()=>{
  assert.match(REVIEW,/class="bcjr-detail"/);
  assert.match(REVIEW,/Entregas diarias de efectivo/);
  assert.match(REVIEW,/Bajas y mermas pendientes de atribución/);
  assert.match(REVIEW,/Liquidación y desglose financiero/);
});
test("Historical product values are edited through an audited RPC and persist to future Jornadas",()=>{
  assert.match(REVIEW,/bc7_ajustar_valores_producto_jornada/);
  assert.match(REVIEW,/Valores guardados y persistidos para futuras Jornadas/);
  assert.match(MIGRATION,/turno_jornada_valores_correcciones/);
  assert.match(MIGRATION,/CHECK \(precio_venta_unitario IS NOT NULL OR costo_unitario IS NOT NULL\)/);
  assert.match(MIGRATION,/VALORES_HISTORICOS_JORNADA_CORREGIDOS/);
  assert.match(MIGRATION,/catalogo_modificado',false/);
  assert.match(MIGRATION,/REVOKE ALL ON FUNCTION public\.bc7_ajustar_valores_producto_jornada/);
  assert.match(MIGRATION,/GRANT EXECUTE ON FUNCTION public\.bc7_ajustar_valores_producto_jornada.*TO authenticated/);
});


test("Historical value and final-count editors show save progress and backend errors inside the floating modal",()=>{
  assert.match(REVIEW,/data-bcjr-values-status/);
  assert.match(REVIEW,/Guardando valores de esta Jornada y fijándolos para futuras Jornadas/);
  assert.match(REVIEW,/No se pudo guardar: /);
  assert.match(REVIEW,/Reintentar guardado/);
  assert.match(REVIEW,/data-bcjr-count-status/);
  assert.match(REVIEW,/Guardando corrección de inventario/);
  assert.match(REVIEW,/No se guardó: introduce un precio o costo válido/);
  assert.match(REVIEW,/No se guardó: introduce una cantidad final válida/);
  const recon=REVIEW.slice(REVIEW.indexOf("function openReconciliationEditor"),REVIEW.indexOf("function openCountEditor"));
  const legacy=REVIEW.replace(recon,"");
  assert.equal(legacy.split("finally{busy=false;if(report").length-1,4,"legacy historical editors retain their release/refresh finalizers");
  assert.match(recon,/finally\{busy=false;if\(report/,"new reconciliation editor releases the lock and refreshes");
  assert.match(recon,/bc7_documentar_cambio_precio_tardio/);
  assert.match(recon,/bc7_corregir_inventario_inicial_jornada/);
  const bulkSave=REVIEW.slice(REVIEW.indexOf("async function saveBulkCostsEditor"),REVIEW.indexOf("function openCountEditor"));
  assert.ok(bulkSave.includes("finally{") && bulkSave.includes("busy=false;"),"the bulk editor must release the shared busy lock in a finally block");
});

test("Historic sale price tranches are audited, quantity-balanced and included in liquidation revenue",()=>{
  assert.match(REVIEW,/data-bcjr-open-tranches/);
  assert.match(REVIEW,/bc7_guardar_tramos_precio_jornada/);
  assert.match(REVIEW,/precio_tramos/);
  assert.match(TRANCHE_MIGRATION,/CREATE TABLE IF NOT EXISTS public\.turno_jornada_precio_tramos/);
  assert.match(TRANCHE_MIGRATION,/abs\(v_sum-v_sold\)>0\.0001/);
  assert.match(TRANCHE_MIGRATION,/round\(sum\(t\.cantidad\*t\.precio_unitario\),2\)/);
  assert.match(TRANCHE_MIGRATION,/PRECIOS_POR_TRAMOS/);
  assert.match(TRANCHE_MIGRATION,/auth\.uid\(\)/);
});


test("Historical costs can be reviewed and saved for all missing-cost products in one audited RPC",()=>{
  assertPwaReleaseAligned(assert,{app:APP,serviceWorker:SW,index:INDEX});
  assertModuleCacheAligned(assert,{app:APP,serviceWorker:SW,moduleName:"jornada-owner-review.js"});
  assert.match(REVIEW,/bulkCostsEligible/);
  assert.match(REVIEW,/validCost/);
  assert.match(REVIEW,/filled.length>200/);
  assert.match(REVIEW,/duplicateIds/);
  assert.match(REVIEW,/Resultado incierto/);
  assert.match(REVIEW,/no vuelvas a guardar estos importes/);
  assert.match(REVIEW,/error.name=\x27UnconfirmedBulkCostResult\x27/);
  assert.match(REVIEW,/Number\(result.productos_ajustados\)!==adjustments.length/);
  assert.match(REVIEW,/result.catalogo_modificado!==false/);
  assert.match(REVIEW,/render\(data\);return true/);
  assert.match(REVIEW,/No se pudo cargar el expediente\.\x27;return false/);
  assert.match(REVIEW,/if\(refreshed\)box.remove\(\)/);
  assert.match(REVIEW,/data-bcjr-open-bulk-costs/);
  assert.match(REVIEW,/data-bcjr-bulk-costs-save/);
  assert.match(REVIEW,/bc7_ajustar_valores_producto_jornada/);
  assert.match(REVIEW,/p_ajustes:adjustments/);
  assert.match(REVIEW,/verifiedHistoricCosts/);
  assert.match(REVIEW,/Los vacíos no se guardarán/);
  assert.match(REVIEW,/referencia global del producto para futuras Jornadas/);
});
