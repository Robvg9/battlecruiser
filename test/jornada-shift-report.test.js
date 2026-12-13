"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const ui=fs.readFileSync(path.join(__dirname,"../public/js/bc7-jornada-ui.js"),"utf8");
const migration=fs.readFileSync(path.join(__dirname,"../supabase/migrations/20261211234530_jornada_shift_report.sql"),"utf8");
const code=ui.slice(ui.indexOf("  const shiftReportSteps="),ui.indexOf("  function shiftReportButtonHtml"));
const {shiftReportReady,shiftReportText}=new Function("money","qty","fmtDateHuman","fmtDateTimeHavana","humanStatus","arr",code+"\nreturn {shiftReportReady,shiftReportText};")(v=>Number(v).toFixed(2),String,String,String,String,v=>Array.isArray(v)?v:[]);
const fixture=()=>({
  sesion_id:"synthetic",responsable:"Ana",almacen:"Tienda",fecha_inicio:"2026-12-01",fecha_fin:"2026-12-03",
  checklist:Object.fromEntries(["declaracion_dinero","gastos","reinversiones","bajas","inventario_final"].map(k=>[k,{completado:true,entregas_diarias_esperadas:3}])),
  efectivo:[{fecha:"2026-12-01",monto_declarado:30,estado:"APROBADA"},{fecha:"2026-12-02",monto_declarado:0,estado:"PENDIENTE"},{fecha:"2026-12-03",monto_declarado:7,estado:"PENDIENTE"}],
  entradas:[{fecha:"2026-12-02T10:00:00Z",origen:"Central",destino:"Tienda",producto:"Arroz",cantidad:12,creado_nombre:"Dueño"}],
  reinversiones:[{proveedor:"Proveedor",total:25,estado:"APROBADA",lineas:[{producto:"Aceite",cantidad_base:5,costo_unitario:5,costo_total:25}]}],
  gastos:[{concepto:"Transporte",monto:8,estado:"PENDIENTE"}],
  bajas:[{producto:"Pan",cantidad:2,motivo:"Vencido",estado:"PENDIENTE"}],
  inventario_final:[{producto:"Pan",cantidad:0},{producto:"Arroz",cantidad:9}]
});
test("report preserves the owner-selected six-section order, all three dates, transfer lines and physical zero",()=>{
  const output=shiftReportText(fixture());
  const headings=["Dinero recogido","Entradas","Reinversiones","Gastos","Bajas","Finales"];
  assert.ok(headings.every(h=>output.includes("*"+h+"*")));
  assert.deepEqual(headings.map(h=>output.indexOf("*"+h+"*")).sort((a,b)=>a-b),headings.map(h=>output.indexOf("*"+h+"*")));
  for(const fragment of ["03/12/2026: 7","02/12/2026: 0","Total: 37","12 Arroz","5 Aceite a 5 = 25","Transporte: 8","Vencido","Pan: 0"])assert.ok(output.includes(fragment),fragment);
  assert.doesNotMatch(output,/Entregó:|Costo unitario:/);
});
test("incomplete, missing or duplicated daily evidence never produces a report",()=>{
  const data=fixture();data.checklist.bajas.completado=false;
  assert.equal(shiftReportReady(data.checklist),false);assert.throws(()=>shiftReportText(data),/cinco pasos/);
  const missing=fixture();missing.efectivo.pop();assert.throws(()=>shiftReportText(missing),/diarias/);
  const duplicate=fixture();duplicate.efectivo.push(duplicate.efectivo[0]);assert.throws(()=>shiftReportText(duplicate),/diarias/);
  const invalid=fixture();invalid.inventario_final[0].cantidad=null;assert.throws(()=>shiftReportText(invalid),/cantidad o importe/);
});
test("report reads only fresh authorized data and transfers follow exact line attribution",()=>{
  assert.match(ui,/rpc\('bc7_reporte_turno_jornada',\{p_turno_sesion_id:sessionId\},\{requireFresh:true\}\)/);
  assert.match(ui,/if\(String\(data\?\.sesion_id\|\|''\)!==sessionId\)/);
  assert.match(ui,/whatsapp:\/\/send\?text=/);
  assert.match(ui,/https:\/\/wa\.me\/\?text=/);
  assert.match(ui,/navigator\.share\(\{text:report\}\)/);
  assert.match(ui,/data-bc7-report-checklist-slot/);
  assert.match(ui,/shiftReportReady\(checks\)\?shiftReportButtonHtml/);
  assert.match(migration,/STABLE SECURITY DEFINER/);
  assert.match(migration,/v_p\.responsable_id IS DISTINCT FROM auth\.uid\(\)/);
  assert.match(migration,/a\.retirado_at IS NULL/);
  assert.match(migration,/lower\(t\.estado\)='completada'/);
  assert.match(migration,/allocated_line\.transferencia_linea_id=tl\.id/);
  assert.match(migration,/allocated_link\.turno_sesion_id<>v_s\.id/);
  assert.match(migration,/linked_start_line\.transferencia_linea_id=tl\.id/);
  assert.match(migration,/linked_line\.transferencia_linea_id=tl\.id/);
  assert.match(migration,/WHERE l\.corte_id=v_final\.id/);
  assert.doesNotMatch(migration,/\b(?:INSERT INTO|UPDATE public\.|DELETE FROM)\b/);
});
