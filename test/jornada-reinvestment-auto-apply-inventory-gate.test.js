"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const root=path.join(__dirname,"..");
const read=file=>fs.readFileSync(path.join(root,file),"utf8");
const migration=read("supabase/migrations/20261130010144_jornada_reinvestment_auto_apply_inventory_gate_and_single_baja_approval.sql");
const ui=read("public/js/bc7-jornada-ui.js");
const inventory=read("public/js/inventario-detalle.js");
const approvals=read("public/js/aprobaciones-admin.js");
const app=read("public/app.js");
const sw=read("public/service-worker.js");

function functionBody(source,name){
  const start=source.indexOf("CREATE OR REPLACE FUNCTION public."+name+"(");
  assert.ok(start>=0,"function "+name+" must be defined");
  const end=source.indexOf("$function$;",start);
  assert.ok(end>start,"function "+name+" must have a complete body");
  return source.slice(start,end+"$function$;".length);
}

test("Jornada reinvestment applies stock, FIFO and cash atomically without a second approval",()=>{
  const body=functionBody(migration,"bc7_registrar_reinversion_jornada");
  assert.match(body,/bc7_validar_tramo_responsable_jornada/);
  assert.match(body,/AUTOMATICA_RESPONSABLE/);
  assert.match(body,/INSERT INTO public\.reinversiones/);
  assert.match(body,/INSERT INTO public\.reinversiones_lineas/);
  assert.match(body,/INSERT INTO public\.lotes_compra/);
  assert.match(body,/UPDATE public\.stock/);
  assert.match(body,/private\.registrar_movimiento_caja/);
  assert.match(body,/REINVERSION_APLICADA_AUTOMATICA/);
  assert.match(body,/stock_global_actualizado',true/);
  assert.match(body,/lotes_fifo_creados',true/);
  assert.match(body,/salida_caja_registrada',true/);
  const existing=body.indexOf("IF v_id IS NOT NULL THEN");
  const minimum=body.indexOf("BC_STOCK_MINIMUM_REQUIRED");
  assert.ok(existing>=0&&minimum>existing,"idempotent retries must return before current minimum validation");
  assert.doesNotMatch(body,/v_s\.id,v_t\.id,'PENDIENTE'/);
  assert.match(migration,/ALTER TABLE public\.reinversiones[\s\S]*aplicacion_origen/);
});

test("missing stock minimum returns a repair target and both approval surfaces offer the direct editor",()=>{
  assert.match(migration,/BC_STOCK_MINIMUM_REQUIRED;producto_id=/);
  assert.match(ui,/BC_STOCK_MINIMUM_REQUIRED;producto_id=/);
  assert.match(ui,/Configurar stock mínimo ahora/);
  assert.match(ui,/e\.details=r\.error\.details\|\|null/);
  assert.match(ui,/error&&error\.details/);
  assert.match(ui,/bc_stock_minimum_required/);
  assert.match(ui,/bcAbrirInventarioProducto\(target\[1\],target\[2\]\)/);
  assert.match(inventory,/window\.bcAbrirInventarioProducto = async function/);
  assert.match(inventory,/abrirProducto\(row,/);
  assert.match(approvals,/function showStockMinimumAction\(error\)/);
  assert.match(approvals,/data-bc-admin-configure-stock-minimum/);
  assert.match(approvals,/bcAbrirInventarioProducto\(productId,warehouseId\)/);
});

test("FINAL inventory is blocked server-side until steps 1–4 and their records are complete",()=>{
  const body=functionBody(migration,"bc7_guardar_inventario_jornada");
  assert.match(body,/IF upper\(p_tipo\)='FINAL' AND v_grouped THEN/);
  assert.match(body,/turno_jornada_confirmaciones/);
  assert.match(body,/gastos_completado/);
  assert.match(body,/reinversiones_completado/);
  assert.match(body,/bajas_completado/);
  assert.match(body,/turno_jornada_entregas_diarias/);
  assert.match(body,/v_cash_days<>coalesce\(v_expected_days,0\)/);
  assert.match(body,/OR NOT v_gastos_done OR NOT v_reinvestments_done OR NOT v_bajas_done/);
  assert.match(body,/r\.estado='PENDIENTE'/);
  assert.match(body,/IF upper\(p_tipo\)='FINAL' AND v_grouped THEN/,
    "the 1–4 gate is only applied to minorista Jornada workflows");
  assert.match(body,/Antes de contar el inventario final/);
  assert.match(migration,/CREATE OR REPLACE FUNCTION private\.bc7_assert_jornada_steps_1_to_4/);
  assert.match(migration,/REVOKE ALL ON FUNCTION private\.bc7_assert_jornada_steps_1_to_4\(uuid\) FROM PUBLIC,anon,authenticated/);
  const sealedWorker=functionBody(migration,"bc7_responsable_registrar_inventario_final_sellado_jornada");
  const sealedAdmin=functionBody(migration,"bc7_admin_registrar_inventario_final_sellado_jornada");
  assert.match(sealedWorker,/PERFORM private\.bc7_assert_jornada_steps_1_to_4\(v_s\.id\)/);
  assert.match(sealedAdmin,/PERFORM private\.bc7_assert_jornada_steps_1_to_4\(v_s\.id\)/);
  assert.match(migration,/IF NOT EXISTS\(SELECT 1 FROM public\.almacenes a WHERE a\.id=v_s\.almacen_id AND a\.tipo='minorista'\) THEN\s+RETURN/);
  const detail=functionBody(migration,"bc7_obtener_inventario_jornada");
  assert.match(detail,/'checklist',public\.bc7_estado_confirmaciones_jornada\(v_s\.id\)/);
  const state=functionBody(migration,"bc7_estado_confirmaciones_jornada");
  assert.match(state,/v_lista_conteo:=v_gastos AND v_reinversiones AND v_bajas AND v_cash_declared/);
  assert.match(state,/v_lista_calculo:=v_lista_conteo[\s\S]*AND v_final/);
  assert.match(ui,/Primero completa los pasos 1–4/);
  assert.match(ui,/data-bc7-open-operation-checklist/);
});

test("one administrative approval also records exact-tranche Baja/Merma attribution; matching historical rows are backfilled",()=>{
  const body=functionBody(migration,"resolver_aprobacion_operativa");
  assert.match(body,/INSERT INTO public\.turno_jornada_movimiento_revision/);
  assert.match(body,/SELECT b\.turno_sesion_id,'BAJA',b\.id,'ANTES_CORTE'/);
  assert.match(body,/SELECT m\.turno_sesion_id,'MERMA',m\.id,'ANTES_CORTE'/);
  assert.match(body,/tr\.fin_at=s\.corte_operativo_at/);
  assert.match(body,/tr\.usuario_id=b\.creado_por/);
  assert.match(body,/tr\.usuario_id=m\.creado_por/);
  assert.match(body,/ON CONFLICT\(turno_sesion_id,tipo_movimiento,movimiento_id\) DO NOTHING/);
  assert.match(migration,/Regularización auditada sin segunda aprobación: Baja/);
  assert.match(migration,/Regularización auditada sin segunda aprobación: Merma/);
  assert.match(read("public/js/jornada-owner-review.js"),/pendingPost>0&&movements/);
});

test("calendar maps each jornada to its distinct payment/reconciliation/live color",()=>{
  assert.match(migration,/pago_pagado_en/);
  assert.match(migration,/estado_visual/);
  assert.match(migration,/WHEN t\.estado_maestro='CERRADO' AND payroll\.pagado_en IS NOT NULL THEN 'PAGADO'/);
  assert.match(migration,/THEN 'PENDIENTE_PAGO'/);
  assert.match(ui,/visual==='PAGADO'/);
  assert.match(ui,/visual==='PENDIENTE_PAGO'/);
  assert.match(ui,/is-paid/);
  assert.match(ui,/is-awaiting-payment/);
  assert.match(ui,/is-review/);
  assert.match(ui,/is-running/);
  assert.match(ui,/Completada y pagada/);
  const priceChangeUi=read("public/js/jornada-price-changes.js");
  assert.match(migration,/CREATE OR REPLACE FUNCTION public\.bc7_mis_cambios_precio_pendientes\(\)/);
  assert.match(migration,/'stock_sistema',coalesce/);
  assert.match(migration,/'unidades_vendidas_precio_anterior_previas'/);
  assert.doesNotMatch(priceChangeUi.slice(priceChangeUi.indexOf('function gateHtml'),priceChangeUi.indexOf('function renderGate')),/Saldo teórico del sistema:/);
  assert.match(priceChangeUi,/data-bc-jpc-stock/);
  assert.match(priceChangeUi,/function updateCountPreview\(input\)/);
  assert.match(priceChangeUi,/vendidas al precio anterior/);
  assert.match(priceChangeUi,/Confirma expresamente las ventas al precio anterior o corrige la diferencia/);
  assert.match(priceChangeUi,/Si fueron bajas o mermas, corrige el conteo o registra la incidencia/);
  assert.match(priceChangeUi,/data-bc-jpc-confirm-old/);
  assert.match(priceChangeUi,/confirmar_venta_precio_anterior/);
  assert.match(ui,/Correcta · pendiente de pago/);
  assert.match(ui,/Pendiente de cuadre o validación/);
  assert.match(ui,/LIVE · cuadre actual/);
});

test("PWA and offline shell load the corrected Jornada, inventory and approval modules",()=>{
  assert.match(ui,/^\/\/ v7\.90/m);
  assert.match(app,/\["bc7-jornada-ui\.js","7\.90"\]/);
  assert.match(app,/\["inventario-detalle\.js","73"\]/);
  assert.match(app,/\["aprobaciones-admin\.js","20261207\.1"\]/);
  assert.match(app,/\["jornada-owner-review\.js","1\.26"\]/);
  assert.match(sw,/BC_SW_VERSION = "9\.5\.223"/);
  assert.match(sw,/bc7-jornada-ui\.js\?v=7\.90/);
  assert.match(sw,/inventario-detalle\.js\?v=73/);
  assert.match(sw,/aprobaciones-admin\.js\?v=20261207\.1/);
});
