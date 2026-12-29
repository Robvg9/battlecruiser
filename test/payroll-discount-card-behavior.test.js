"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const bridge=fs.readFileSync("public/js/payroll-bridge.js","utf8"),a=bridge.indexOf("  function salaryCard(item,mode){"),b=bridge.indexOf("  function withdrawalCard(item){",a);assert.ok(a>=0&&b>a);
const render=new Function("esc","money","payrollPeriod","payrollShortPeriod",bridge.slice(a,b)+"\nreturn salaryCard;")(v=>String(v??""),v=>Number(v||0).toFixed(2),()=>"19–20 diciembre",(s,e)=>s&&e?Number(s.slice(8,10))+"–"+Number(e.slice(8,10))+" DIC":"—");
const base={id:"salary-test",estado:"LISTO_PARA_PAGO",decision_descuento:"PENDIENTE",cc_vinculado:true,salario_neto:10557.50,salario_bruto:10557.50,descuentos_aprobados:0,ventas_total:211150,fecha_inicio:"2026-12-19",fecha_fin:"2026-12-20",empleado_nombre:"Adriana",almacen_nombre:"Cafetería La Cueva",porcentaje_resumen:[{porcentaje:5}],sucesor_turno_id:"successor-test",sucesor_jornada_empleado:"Rosalba",sucesor_fecha_inicio:"2026-12-21",sucesor_fecha_fin:"2026-12-22",antecesor_nombre:"Sheyla",antecesor_fecha_inicio:"2026-12-17",antecesor_fecha_fin:"2026-12-18"};
test("ready salary card offers one total-discount field, net preview and PAGAR",()=>{const h=render(base,"MANUAL");assert.match(h,/Venta total/);assert.match(h,/Descuento total/);assert.match(h,/Descuento total de la jornada/);assert.match(h,/Neto a pagar/);assert.match(h,/data-base-gross="10557.50"/);assert.match(h,/data-bcpay-discount-input/);assert.match(h,/>PAGAR</);assert.match(h,/data-bcpay-pay="salary-test"/);assert.doesNotMatch(h,/Descuento manual adicional|Resuelve primero la revisión en Economía|Aprobar y acreditar|data-bcpay-discount-form/);});
test("a manual economic review can be prepared directly from the salary card",()=>{const h=render({...base,estado:"REVISION_MANUAL"},"MANUAL");assert.match(h,/Requiere revisión|Pendiente de liquidar/);assert.match(h,/data-bcpay-discount-input/);assert.match(h,/data-bcpay-pay="salary-test"[^>]*data-allowed="true"/);assert.match(h,/Introduce el descuento total de la jornada y pulsa Pagar/);});
test("an old automatic proposal is shown as an editable total discount, not charged twice",()=>{const h=render({...base,estado:"LISTO_PARA_PAGO",salario_neto:5468.50,descuentos_aprobados:5089,snapshot:{compensacion_faltantes:{estado:"RESUELTO",descuento:5089,descuento_previo_faltante:0}}},"MANUAL");assert.match(h,/min="0.00"/);assert.match(h,/value="5089.00"/);assert.match(h,/data-bcpay-net-preview>\$5468.50/);});
test("details show percentage, CuevaCoin and predecessor/successor",()=>{const h=render(base,"MANUAL");assert.match(h,/Porcentaje de pago/);assert.match(h,/5%/);assert.match(h,/Cuenta CuevaCoin/);assert.match(h,/Rosalba · 21–22 DIC/);assert.match(h,/Sheyla · 17–18 DIC/);assert.match(h,/<summary>DETALLES<\/summary>/);});
test("automatic mode and missing CuevaCoin account remain blocked",()=>{assert.match(render({...base,decision_descuento:"SIN_DESCUENTO"},"AUTOMATICO"),/data-bcpay-pay="salary-test"[^>]*disabled/);const h=render({...base,cc_vinculado:false},"MANUAL");assert.match(h,/data-bcpay-pay="salary-test"[^>]*disabled/);});
test("paid salary never shows a second pay button",()=>{const h=render({...base,estado:"PAGADO",decision_descuento:"CON_DESCUENTO"},"MANUAL");assert.match(h,/Pagado/);assert.doesNotMatch(h,/data-bcpay-pay=/);});
const helperStart=bridge.indexOf("  function payrollShortPeriod(start,end){");
const helperEnd=bridge.indexOf("  function salaryCard(item,mode){",helperStart);
assert.ok(helperStart>=0&&helperEnd>helperStart,"salary predecessor/successor helpers are present");
const helpers=new Function(bridge.slice(helperStart,helperEnd)+"\nreturn withSalaryNeighbors;")();
test("salary details resolve the closest prior shift and linked successor within the same warehouse",()=>{
  const rows=[
    {id:"before-old",turno_id:"old",almacen_id:"store-1",fecha_inicio:"2026-12-15",fecha_fin:"2026-12-16",empleado_nombre:"Elena"},
    {id:"before-near",turno_id:"near",almacen_id:"store-1",fecha_inicio:"2026-12-17",fecha_fin:"2026-12-18",empleado_nombre:"Sheyla"},
    {id:"current",turno_id:"current-turn",sucesor_turno_id:"next-turn",almacen_id:"store-1",fecha_inicio:"2026-12-19",fecha_fin:"2026-12-20",empleado_nombre:"Adriana"},
    {id:"successor",turno_id:"next-turn",almacen_id:"store-1",fecha_inicio:"2026-12-21",fecha_fin:"2026-12-22",empleado_nombre:"Rosalba"},
    {id:"other-store",turno_id:"other",almacen_id:"store-2",fecha_inicio:"2026-12-18",fecha_fin:"2026-12-19",empleado_nombre:"Other"}
  ];
  const current=helpers(rows).find(row=>row.id==="current");
  assert.equal(current.antecesor_nombre,"Sheyla");
  assert.equal(current.antecesor_fecha_inicio,"2026-12-17");
  assert.equal(current.sucesor_jornada_empleado,"Rosalba");
  assert.equal(current.sucesor_fecha_inicio,"2026-12-21");
  assert.equal(current.sucesor_fecha_fin,"2026-12-22");
});