"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const read=path=>fs.readFileSync(path,"utf8");
const migration=read("supabase/migrations/20261222115137_payroll_manual_discount_decision_before_cuevacoin_credit.sql");
const directMigration=read("supabase/migrations/20261228223000_payroll_direct_manual_discount_credit.sql");
const auditMigration=read("supabase/migrations/20261222115225_payroll_discount_audit_uses_salary_source_session.sql");
const bridge=read("public/js/payroll-bridge.js");
const app=read("public/app.js");
const sw=read("public/service-worker.js");
const edge=read("supabase/functions/bc-payroll-bridge/index.ts");

test("salary cards accept the total discount in the same Pagar action, including manual economic reviews",()=>{
  const card=bridge.slice(bridge.indexOf("function salaryCard"),bridge.indexOf("function withdrawalCard"));
  assert.match(card,/data-bcpay-discount-input/);
  assert.match(card,/Descuento total/);
  assert.match(card,/Neto a pagar/);
  assert.match(card,/\['REVISION_MANUAL','LISTO_PARA_PAGO'\]/);
  assert.match(bridge,/data-base-gross/);
  assert.match(bridge,/bc7_payroll_prepare_manual_credit/);
  assert.match(bridge,/invoke\(\{action:'credit_salary',salary_id:salaryId\}\)/);
  assert.doesNotMatch(card,/Descuento manual adicional|Resuelve primero la revisión en Economía/);
  assert.doesNotMatch(card,/data-bcpay-discount-form/);
});
test("direct preparation applies the owner-selected total and compensates only the remaining shortage",()=>{
  assert.match(directMigration,/CREATE OR REPLACE FUNCTION public\.bc7_payroll_prepare_manual_credit/);
  assert.match(directMigration,/PERFORM public\.bc7_payroll_assert_admin\(\)/);
  assert.match(directMigration,/pg_advisory_xact_lock/);
  assert.match(directMigration,/p_total_discount/);
  assert.match(directMigration,/v_compensation:=least\(greatest\(round\(v_difference-v_new_discount,2\),0\),v_available\)/);
  assert.match(directMigration,/v_required_discount:=greatest\(round\(v_difference-v_available,2\),0\)/);
  assert.match(directMigration,/bc7_payroll_confirm_discount_decision/);
  assert.match(directMigration,/NOMINA_DESCUENTO_TOTAL_MANUAL_DIRECTO/);
  assert.match(directMigration,/NOMINA_PROPUESTA_AUTOMATICA_REVERTIDA_SIN_PAGO/);
  assert.match(directMigration,/GRANT EXECUTE ON FUNCTION public\.bc7_payroll_prepare_manual_credit/);
  assert.doesNotMatch(directMigration,/admin_operar_nomina_integrado|INSERT INTO public\.transacciones/);
});
test("the selected deduction leaves no economic shortage and excess becomes new surplus",()=>{
  const settle=(difference,available,totalDiscount)=>{
    const compensation=Math.min(Math.max(difference-totalDiscount,0),available);
    const remaining=Math.max(difference-totalDiscount-compensation,0);
    const surplus=Math.max(totalDiscount+compensation-difference,0)+Math.max(available-compensation,0);
    return {compensation,remaining,surplus};
  };
  assert.deepEqual(settle(11570,6481,6000),{compensation:5570,remaining:0,surplus:911});
  assert.deepEqual(settle(2460,911,2460),{compensation:0,remaining:0,surplus:911});
  assert.deepEqual(settle(2180,911,3180),{compensation:0,remaining:0,surplus:1911});
});
test("manual salary discount is a single amount field with an explicit no-discount option and no reason field",()=>{
  const card=bridge.slice(bridge.indexOf("function salaryCard"),bridge.indexOf("function withdrawalCard"));
  assert.match(card,/data-bcpay-discount-input/);
  assert.match(card,/>PAGAR</);
  assert.doesNotMatch(card,/Aplicar descuento|Continuar sin descuento|Importe del descuento/);
  assert.doesNotMatch(card,/Motivo|motivo|name="reason"/i);
  assert.doesNotMatch(card,/data-bcpay-discount-form/);
  assert.match(bridge,/data-bcpay-discount-none/);
  assert.match(bridge,/bc7_payroll_confirm_discount_decision/);
});

test("server persists a one-time discount, recomputes net pay and requires positive remaining payout",()=>{
  assert.match(migration,/decision_descuento text NOT NULL DEFAULT 'PENDIENTE'/);
  assert.match(migration,/CREATE TABLE IF NOT EXISTS public\.bc_nomina_descuentos_adicionales/);
  assert.match(migration,/salary_id uuid NOT NULL UNIQUE/);
  assert.match(migration,/monto numeric\(14,2\) NOT NULL CHECK \(monto > 0\)/);
  assert.match(migration,/idempotency_key uuid NOT NULL UNIQUE/);
  assert.match(migration,/v_new_net:=round\(v_old_net-p_amount,2\)/);
  assert.match(migration,/descuentos_aprobados=v_new_discount_total/);
  assert.match(migration,/p_amount >= v_salary\.salario_neto/);
  assert.match(migration,/decision_descuento='CON_DESCUENTO'/);
});

test("salary credit is blocked until the owner selects a discount or no discount",()=>{
  assert.match(migration,/n\.decision_descuento='PENDIENTE'/);
  assert.match(migration,/Antes de acreditar, decide/);
  assert.match(migration,/decision_descuento='SIN_DESCUENTO'/);
  assert.match(migration,/decision_descuento='CON_DESCUENTO'/);
});

test("salary list exposes decision and manual discount amount to the admin panel",()=>{
  assert.match(migration,/'decision_descuento',n\.decision_descuento/);
  assert.match(migration,/'descuento_adicional_monto',d\.monto/);
});

test("discount audit events use the actual completed salary source session",()=>{
  assert.match(auditMigration,/v_event_session_id/);
  assert.match(auditMigration,/jsonb_array_elements\(coalesce\(v_salary\.snapshot->'sesiones'/);
  assert.match(auditMigration,/v_salary\.snapshot->'sesiones'/);
  assert.match(auditMigration,/v_event_session_id/);
});

test("automatic CuevaCoin credit requires the owner decision as well as a ready linked salary",()=>{
  assert.match(edge,/x\.estado === "LISTO_PARA_PAGO"/);
  assert.match(edge,/x\.cc_vinculado/);
  assert.match(edge,/x\.decision_descuento === "CON_DESCUENTO"/);
  assert.match(edge,/x\.decision_descuento === "SIN_DESCUENTO"/);
});

test("the payroll bridge cache version is bumped together across app and service worker",()=>{
  assert.match(app,/\["payroll-bridge\.js","2\.2"\]/);
  assert.match(sw,/\.\/js\/payroll-bridge\.js\?v=2\.2/);
});
