const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../public/js/payroll-economic.js"),"utf8"),{window});
const view = window.BCPayrollEconomic.reportHtml;
const base = {almacenes:[{almacen_id:"A",almacen:"Local",inicio:"2026-12-07",saldo_apertura:-1600,saldo_cierre:-7110}],
 filas:[{almacen_id:"A",fecha_inicio:"2026-12-07",fecha_fin:"2026-12-11",diferencia:-5510,estado:"RETENIDO"}],
 jornadas_en_curso:[{almacen_id:"A",fecha:"2026-12-12",final_confirmado:true,diferencia_provisional:4670,dependienta:"<cliente>",familias_total_costo:55,costos_con_cobertura:55},
 {almacen_id:"A",fecha:"2026-12-14",final_confirmado:false,diferencia_provisional:9999}]};
test("projects only reconciled shifts and escapes names",()=>{
 const html=view(base);
 assert.match(html,/Proyectado[^]*?2[.,\s]?440<\/b><small[^>]*>Sobrante/);
 assert.match(html,/55 \/ 55/);
 assert.ok(html.includes("&lt;cliente&gt;")&&!html.includes("<cliente>"));
 assert.ok(!html.includes("9,999"));
});
test("does not fabricate a balance or lose manual review",()=>{
 const html=view({...base,almacenes:[],filas:[{...base.filas[0],estado:"REVISION_MANUAL",revision:"EVIDENCIA_INCOMPLETA",salario_id:"s1"}]});
 assert.ok(!html.includes("Proyectado"));
 assert.ok(html.includes('data-bcecon-review="s1"'));
});
test("separates stores and preserves unavailable preview",()=>{
 const html=view({...base,almacenes:[...base.almacenes,{almacen_id:"B",saldo_cierre:20}],jornadas_en_curso:[],avance_no_disponible:true});
 assert.match(html,/Avance no disponible/);
 assert.equal((html.match(/Proyectado/g)||[]).length,2);
 assert.ok(!html.includes("2,440"));
});
