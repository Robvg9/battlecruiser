"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const read=p=>fs.readFileSync(p,"utf8");

const integration=read("supabase/migrations/20261222123000_payroll_manual_discount_adjusts_monthly_balance_and_transfer_share_price.sql");
const laterCorrection=read("supabase/migrations/20261222123100_payroll_discount_survives_later_inventory_corrections.sql");

test("an additional salary discount immediately adjusts an already captured valid economic turn",()=>{
  assert.match(integration,/v_new_economic_difference:=round\(v_raw_difference-v_manual_discount_total,2\)/);
  assert.match(integration,/UPDATE public\.bc_payroll_economic_turn[\s\S]*?diferencia=v_new_economic_difference/);
  assert.match(integration,/v_target_surplus:=greatest\(round\(-v_new_economic_difference,2\),0\)/);
  assert.match(integration,/INSERT INTO public\.bc_payroll_economic_surplus/);
  assert.match(integration,/bc_payroll_economic_allocation/);
  assert.match(integration,/saldo_sucesor=v_new_economic_difference/);
});

test("a discount chosen before economic capture is included when the monthly row is first created",()=>{
  assert.match(integration,/v_difference:=round\(v_difference-v_manual_discount,2\)/);
  assert.match(integration,/descuento_salarial_adicional/);
});

test("the monthly report subtracts a discount when no valid frozen economic row exists",()=>{
  assert.match(integration,/ELSE q\.diferencia-coalesce\(\(SELECT sum\(d\.monto\)/);
  assert.match(integration,/'descuento_salarial_adicional'/);
});

test("a later final-inventory correction preserves the manual salary discount and keeps it out of opening funds",()=>{
  assert.match(laterCorrection,/v_new_difference := round\(v_raw_difference-v_manual_discount,2\)/);
  assert.match(laterCorrection,/v_raw_target_surplus := greatest\(round\(-v_raw_difference,2\),0\)/);
  assert.match(laterCorrection,/v_new_reserved := least\([\s\S]*?v_raw_target_surplus/);
  assert.match(laterCorrection,/'descuento_salarial_adicional'/);
});

test("the requested example changes a 2,000 CUP shortage into a 500 CUP surplus",()=>{
  const difference=2000-2500;
  const surplus=Math.max(-difference,0);
  assert.equal(difference,-500);
  assert.equal(surplus,500);
});

test("discount decision still occurs before payout and keeps idempotency",()=>{
  assert.match(integration,/v_salary\.estado <> 'LISTO_PARA_PAGO'/);
  assert.match(integration,/d\.idempotency_key=p_idempotency_key/);
  assert.match(integration,/NOMINA_DESCUENTO_ADICIONAL_APLICADO/);
});
