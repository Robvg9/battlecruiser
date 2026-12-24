"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const read=p=>fs.readFileSync(path.join(__dirname,"..",p),"utf8");
const sql=read("supabase/migrations/20261213123000_jornada_transfer_receipt_feedback.sql");
test("receipt feedback is restricted to the linked responsible and never modifies inventory",()=>{
 assert.match(sql,/responsible_id=auth\.uid\(\)/);
 assert.match(sql,/count\(DISTINCT x\.usuario_id\)/);
 assert.match(sql,/ENABLE ROW LEVEL SECURITY/);
 assert.match(sql,/REVOKE ALL ON public\.bc7_transfer_receipt_candidates/);
 assert.match(sql,/pg_advisory_xact_lock/);
 assert.doesNotMatch(sql,/(UPDATE|INSERT INTO|DELETE FROM) public\.(transferencias|stock|inventario)/i);
 assert.match(sql,/bc_actor_is_admin\(\)/);
});
test("worker and admin are connected to feedback RPCs",()=>{
 const ui=read("public/js/bc7-jornada-ui.js"),admin=read("public/js/aprobaciones-admin.js");
 assert.match(ui,/bc7_list_transfer_receipts/);assert.match(ui,/bc7_respond_transfer_receipt/);
 assert.match(ui,/Todo coincide/);assert.match(ui,/Corregir diferencia/);assert.match(ui,/role="dialog"/);assert.match(ui,/aria-modal="true"/);assert.match(ui,/data-bc7-transfer-receipt-dialog/);assert.doesNotMatch(ui,/Confirma la transferencia recibida|No puedes cerrar este aviso sin responder|No coincide · corregir/);assert.match(admin,/bc7_list_transfer_discrepancies/);assert.match(admin,/bc7_review_transfer_discrepancy/);
});
test("receipt correction accepts zero and uses a single-backslash decimal validator",()=>{
 const ui=read("public/js/bc7-jornada-ui.js");
 assert.match(ui,/Nueva transferencia/);
 assert.match(ui,/data-receipt-line/);
  assert.ok(ui.includes("!/^\\d+(?:\\.\\d{1,3})?$/.test(i.value)"),"the numeric validator accepts zero and up to three decimals");
 assert.doesNotMatch(ui,/!\/\^\\\\d\+/);
 assert.doesNotMatch(ui,/Confirma la transferencia recibida|No coincide · corregir/);
});
