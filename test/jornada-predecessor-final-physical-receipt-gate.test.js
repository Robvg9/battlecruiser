"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const root=path.join(__dirname,"..");
const read=file=>fs.readFileSync(path.join(root,file),"utf8");
const ui=read("public/js/bc7-jornada-ui.js");
const app=read("public/app.js");
const sw=read("public/service-worker.js");
const migration=read("supabase/migrations/20261226110000_jornada_predecessor_final_physical_receipt_gate.sql");
const postgresContract=read("test/jornada-predecessor-final-physical-receipt-contract.sql");
const legacyInitialReceiptMigration=read("supabase/migrations/20261227223000_jornada_inherited_initial_receipt_fallback.sql");

test("a successor with no predecessor FINAL sees a blocked INITIAL, not an editable count",()=>{
  assert.match(ui,/s\.inicial_diferido\|\|recepcionPendiente\|\|s\.espera_final_predecesora/);
  assert.match(ui,/Inventario inicial bloqueado/);
  assert.match(ui,/No se puede registrar ni aceptar un inventario inicial/i);
  assert.match(ui,/recepcionPendiente/);
  assert.match(migration,/espera_final_predecesora/);
  assert.match(migration,/bc7_predecesora_jornada/);
});


test("a pending physical receipt is read from the RPC top-level field and routes to the receipt form, not start",()=>{
  assert.ok(ui.includes("recepcionPendiente=detail.recepcion_fisica_pendiente===true||s.recepcion_fisica_pendiente===true"));
  assert.ok(ui.includes("Recepción física pendiente · apertura bloqueada"));
  assert.ok(ui.includes('data-bc7-workspace-tab="inventario"'));
  assert.ok(ui.includes("const recepcionPendiente=detail.recepcion_fisica_pendiente===true||session.recepcion_fisica_pendiente===true"));
  assert.ok(ui.includes("type==='INICIAL'&&inbound&&['REQUIERE_RECUENTO','PENDIENTE_RECEPCION'].includes(inbound.estado))return receiveFormHtml"));
  assert.ok(ui.includes("type==='FINAL'&&recepcionPendiente"));
});


test("legacy inherited INITIAL linked to the exact predecessor FINAL can enter physical receipt reconciliation",()=>{
  assert.match(legacyInitialReceiptMigration,/inherited_initial\.origen_corte_id = v_source\.id/);
  assert.match(legacyInitialReceiptMigration,/inherited_initial\.inicio_heredado_at IS NOT NULL/);
  assert.match(legacyInitialReceiptMigration,/v_new\.inicial_diferido_de IS NOT DISTINCT FROM v_old\.id/);
  assert.match(postgresContract,/legacy automatically inherited INITIAL must be accepted only when linked to the exact confirmed predecessor FINAL/);
});

test("a deferred successor cannot count FINAL until its physical INITIAL is confirmed",()=>{
  assert.match(ui,/type==='FINAL'[\s\S]*?recepcion_fisica_pendiente[\s\S]*?recepción física/);
  assert.match(migration,/Inventario final bloqueado/);
  assert.match(migration,/bc7_predecesora_jornada\(v_s\.id\)/);
});

test("Bajas, reinversiones, gastos and price follow-ups remain present during deferred opening",()=>{
  assert.match(ui,/Registrar baja de inventario|Registrar merma de inventario/);
  assert.match(ui,/reinversiones/);
  assert.match(ui,/gastos/);
  assert.match(ui,/seguimientos de precios/);
  assert.match(ui,/FINAL anterior está listo/i);
  assert.match(ui,/se rectificará con trazabilidad/);
});

test("only the physical-receipt RPC resolves the deferred opening and its price counts",()=>{
  assert.match(migration,/public\.bc7_recibir_entrega_jornada/);
  assert.match(migration,/_bc7_crear_inicial_desde_entrega/);
  assert.match(migration,/_bc7_resolver_cambios_precio_inicio/);
  assert.match(postgresContract,/PENDIENTE_RECEPCION/);
  assert.match(postgresContract,/still creates an INITIAL automatically/i);
  assert.match(migration,/INVENTARIO_ENTREGA_REABIERTA_SIN_RECEPCION_FISICA/);
  assert.match(migration,/lineas_anteriores/);
  assert.match(migration,/snapshot_previo_completo/);
  assert.match(migration,/destination_warehouse\.tipo = 'minorista'/);
  assert.match(migration,/bc7_predecesora_jornada\(destination\.id\) = e\.origen_sesion_id/);
  assert.match(migration,/Recepción física conciliada desde la entrega/);
  assert.match(migration,/DROP TRIGGER IF EXISTS bc7_heredar_ajuste/);
});

test("dynamic Jornada assets use the refreshed cache key",()=>{
  assert.match(ui,/^\/\/ v8\.26 — compact full-width worker dashboard, period dates and locked final inventory\./m);
  assert.match(app,/\["bc7-jornada-ui\.js","8\.26"\]/);
  assert.match(sw,/bc7-jornada-ui\.js\?v=8\.26/);
});
