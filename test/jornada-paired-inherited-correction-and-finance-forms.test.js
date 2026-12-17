const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const migration = fs.readFileSync(
  path.join(root, 'supabase/migrations/20261215022115_jornada_inherited_initial_correction_and_reinvestment_cost.sql'),
  'utf8'
);
const jornadaUi = fs.readFileSync(path.join(root, 'public/js/bc7-jornada-ui.js'), 'utf8');
const payrollBridge = fs.readFileSync(path.join(root, 'public/js/payroll-bridge.js'), 'utf8');
const ownerReview = fs.readFileSync(path.join(root, 'public/js/jornada-owner-review.js'), 'utf8');
const mobileCss = fs.readFileSync(path.join(root, 'public/bc7-jornada-inventory-mobile.css'), 'utf8');

const contextStart = migration.indexOf('CREATE OR REPLACE FUNCTION public.bc7_obtener_contexto_inicio_heredado_jornada');
const correctionStart = migration.indexOf('CREATE OR REPLACE FUNCTION public.bc7_corregir_inventario_inicial_heredado_jornada');
const privilegesStart = migration.indexOf('REVOKE ALL ON FUNCTION public.bc7_obtener_contexto_inicio_heredado_jornada');
const contextFunction = migration.slice(contextStart, correctionStart);
const correctionFunction = migration.slice(correctionStart, privilegesStart);
const reinvestmentPatch = migration.slice(migration.indexOf('-- A reinvestment is already an applied, paid purchase.'));

test('inherited opening context is tied to the exact predecessor final and accepted automatic handover', () => {
  assert.ok(contextStart >= 0 && correctionStart > contextStart);
  assert.match(contextFunction, /auth\.uid\(\)/);
  assert.match(contextFunction, /bc_actor_is_admin\(\)/);
  assert.match(contextFunction, /v_initial\.origen_corte_id/);
  assert.match(contextFunction, /tipo = 'FINAL'/);
  assert.match(contextFunction, /estado = 'ACEPTADA'/);
  assert.match(contextFunction, /turno_jornada_inventario_recepciones/);
  assert.match(contextFunction, /'corregible', v_can_correct/);
  assert.match(contextFunction, /'cantidad_inicial'/);
  assert.match(contextFunction, /'cantidad_final_origen'/);
});

test('paired correction updates both correction overlays and the automatic handover line atomically', () => {
  assert.ok(correctionStart >= 0 && privilegesStart > correctionStart);
  assert.match(correctionFunction, /auth\.uid\(\)/);
  assert.match(correctionFunction, /bc_actor_is_admin\(\)/);
  assert.match(correctionFunction, /tipo = 'FINAL'/);
  assert.match(correctionFunction, /tipo = 'INICIAL'/);
  assert.match(correctionFunction, /INSERT INTO public\.turno_jornada_inventario_correcciones/);
  assert.match(correctionFunction, /UPDATE public\.turno_jornada_inventario_entrega_lineas/);
  assert.match(correctionFunction, /turno_jornada_inventario_recepciones/);
  assert.match(correctionFunction, /transferencias/);
  assert.match(correctionFunction, /ventas_lineas/);
  assert.match(correctionFunction, /turno_jornada_rectificaciones_inventario_post_cierre/);
  assert.match(correctionFunction, /No se puede corregir/);
  assert.match(correctionFunction, /'stock_global_modificado', false/);
  assert.match(correctionFunction, /'cortes_originales_modificados', false/);
  assert.doesNotMatch(correctionFunction, /UPDATE public\.stock/);
  assert.doesNotMatch(correctionFunction, /UPDATE public\.turno_jornada_inventario_lineas/);
  assert.match(correctionFunction, /JORNADA_FINAL_RECTIFICADO_DESDE_INICIAL_SUCESOR/);
  assert.match(correctionFunction, /JORNADA_INICIAL_HEREDADO_RECTIFICADO/);
});

test('reinvestment saves the last paid unit cost as the product reference cost without rewriting FIFO lots', () => {
  assert.match(reinvestmentPatch, /costo_unitario_referencia\s*=\s*round\(/);
  assert.match(reinvestmentPatch, /costo_total/);
  assert.match(reinvestmentPatch, /cantidad_base/);
  assert.match(reinvestmentPatch, /UPDATE public\.productos p/);
  assert.match(reinvestmentPatch, /costo_unitario_referencia_actualizado/);
  assert.doesNotMatch(reinvestmentPatch, /UPDATE public\.lotes_compra/);
});

test('expense form uses the three requested categories and removes the description field', () => {
  assert.match(jornadaUi, /Categoría del gasto/);
  assert.match(jornadaUi, /Gastos del Jefe/);
  assert.match(jornadaUi, /Gastos Salariales/);
  assert.match(jornadaUi, /Útiles para la cafetería/);
  assert.match(jornadaUi, /Motivo del gasto/);
  assert.match(jornadaUi, /Dependienta que retira el dinero/);
  assert.doesNotMatch(jornadaUi, /data-bc7-expense-description/);
  assert.doesNotMatch(jornadaUi, /Descripción \(opcional\)/);
  assert.match(jornadaUi, /p_descripcion:null/);
  assert.match(payrollBridge, /se reserva inmediatamente en CuevaCoin/);
  assert.match(payrollBridge, /registerSalary/);
});

test('reinvestment form removes supplier input and submits the last-paid-cost workflow', () => {
  assert.doesNotMatch(jornadaUi, /data-bc7-reinvestment-provider/);
  assert.doesNotMatch(jornadaUi, /Proveedor \(opcional\)/);
  assert.match(jornadaUi, /p_proveedor:null/);
  assert.match(jornadaUi, /actualiza el costo de referencia del producto con el último costo unitario realmente pagado/);
  assert.match(jornadaUi, /bc7_registrar_reinversion_jornada/);
});

test('baja form has one persistent searchable picker and one list for one or many products', () => {
  assert.match(jornadaUi, /bc7-adjustment-picker-row/);
  assert.match(jornadaUi, /data-bc7-ajust-product/);
  assert.match(jornadaUi, /data-bc7-ajust-qty/);
  assert.match(jornadaUi, /data-bc7-adjustment-add/);
  assert.match(jornadaUi, /data-bc7-adjustment-rows/);
  assert.match(jornadaUi, /data-bc7-adjustment-line-qty/);
  assert.match(jornadaUi, /function addAdjustmentProduct/);
  assert.match(jornadaUi, /function renderAdjustmentLines/);
  assert.match(jornadaUi, /function adjustmentLinesForSubmit/);
  assert.match(jornadaUi, /unique.*producto|new Set\(lines\.map/);
  assert.doesNotMatch(jornadaUi, /data-bc7-adjustment-row(?:\\s|=|")/);
  assert.doesNotMatch(jornadaUi, /<select data-bc7-ajust-type/);
  assert.match(jornadaUi, /único expediente y una sola aprobación para toda la lista/);
  assert.match(mobileCss, /bc7-adjustment-picker-row/);
  assert.match(mobileCss, /bc7-adjustment-list-row/);
});

test('Baja list can submit with its transient product picker cleared while merma keeps required picker fields', () => {
  assert.match(jornadaUi, /const adjustmentPickerRequired=canCreateBaja\?'':' required';/);
  assert.match(jornadaUi, /data-bc7-ajust-product'\+adjustmentPickerRequired\+'/);
  assert.match(jornadaUi, /data-bc7-ajust-qty'\+adjustmentPickerRequired\+'/);
  assert.match(jornadaUi, /select\.value='';quantityInput\.value=''/);
  const submitStart = jornadaUi.indexOf('async function submitAdjustment(form)');
  const submitEnd = jornadaUi.indexOf('function ', submitStart + 30);
  const submit = jornadaUi.slice(submitStart, submitEnd > submitStart ? submitEnd : submitStart + 7000);
  assert.match(submit, /hasUnaddedPicker=storageType==='baja'/);
  assert.match(submit, /if\(!lines\.length\)/);
  assert.match(submit, /Cada producto de la lista debe tener una cantidad positiva/);
});

test('owner review exposes the paired correction action and calls the guarded RPC', () => {
  assert.match(ownerReview, /bc7_obtener_contexto_inicio_heredado_jornada/);
  assert.match(ownerReview, /data-bcjr-inherited-initial/);
  assert.match(ownerReview, /delivered!==sourceFinal/);
  assert.match(ownerReview, /initial===sourceFinal&&sold>=0/);
  assert.match(ownerReview, /openInheritedInitialEditor/);
  assert.match(ownerReview, /bc7_corregir_inventario_inicial_heredado_jornada/);
  assert.match(ownerReview, /p_correcciones/);
  assert.match(ownerReview, /Guardar corrección pareada/);
  assert.match(ownerReview, /No repitas la operación/);
});
