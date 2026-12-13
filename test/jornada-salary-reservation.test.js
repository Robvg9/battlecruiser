"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const read=p=>fs.readFileSync(path.join(__dirname,"..",p),"utf8");
test("salary registration bypasses offline queue and confirms reservation through server coordinator",()=>{
 const ui=read("public/js/bc7-jornada-ui.js"),bridge=read("public/js/payroll-bridge.js"),edge=read("supabase/functions/bc-salary-reservation/index.ts");
 assert.match(ui,/window\.BCPayrollBridge\.registerSalary\(expensePayload\)/);
 assert.match(ui,/El retiro salarial necesita conexión/);
 assert.match(bridge,/invokeReservation\(\{action:'reject_salary'/);
 assert.match(edge,/serviceRpc\("bc7_payroll_confirm_reservation_service"/);
 assert.match(edge,/receipt\?\.id!==expense/);
});
test("receipt finalization is server-only and ordinary expense rejection cannot bypass refund",()=>{
 const sql=read("supabase/migrations/20261213124600_jornada_salary_reservation_lifecycle.sql");
 assert.match(sql,/auth\.role\(\) IS DISTINCT FROM 'service_role'/);
 assert.match(sql,/bc\.payroll_rejection_verified/);
 assert.match(sql,/cuevacoin_pago_estado='RESERVADO'/);
 assert.match(sql,/cuevacoin_reembolso_transaccion_id/);
});