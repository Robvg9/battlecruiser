"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const sql=[
 "supabase/migrations/20261226003600_payroll_owner_approval_gate_20261225.sql",
 "supabase/migrations/20261226003617_payroll_owner_approval_rpc_privileges_20261225.sql"
].map(path=>fs.readFileSync(path,"utf8")).join("\\n");

test("successor validation queues shortages for the owner instead of resolving automatically",()=>{
 assert.match(sql,/APROBACION_DUENO_PENDIENTE/);
 assert.match(sql,/estado='REVISION_MANUAL'/);
 assert.doesNotMatch(sql,/bc7_payroll_economic_resolve\(n\.id,false/);
});

test("economic resolution is only reachable after explicit owner approval",()=>{
 assert.match(sql,/IF NOT p_review THEN[\s\S]*?RAISE EXCEPTION/);
 assert.match(sql,/bc7_payroll_assert_admin\(\)/);
 assert.match(sql,/bc7_payroll_economic_approve/);
 assert.match(sql,/p_expected_compensation/);
 assert.match(sql,/p_expected_discount/);
 assert.match(sql,/p_coverage_end/);
});

test("preview includes all validated surplus through latest captured jornada",()=>{
 assert.match(sql,/max\(t\.fecha_fin\)/);
 assert.match(sql,/s\.fecha<=v_latest_date/);
 assert.match(sql,/EVIDENCIA_ANTERIOR_INCOMPLETA/);
 assert.match(sql,/Los saldos cambiaron desde la vista previa/);
});

test("old review RPC is fail-closed and automatic salary discounts need owner identity",()=>{
 assert.match(sql,/revisión directa fue sustituida por vista previa y aprobación explícita/i);
 assert.match(sql,/decision_descuento_por=auth\.uid\(\)/);
 assert.match(sql,/decision_descuento_en=now\(\)/);
 assert.ok(sql.includes("REVOKE ALL ON FUNCTION public.bc7_payroll_economic_preview"));
 assert.ok(sql.includes("REVOKE ALL ON FUNCTION public.bc7_payroll_economic_approve"));
});
