"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");

const bridge=fs.readFileSync("public/js/payroll-bridge.js","utf8");
const cardStart=bridge.indexOf("  function salaryCard(item,mode){");
const cardEnd=bridge.indexOf("  function withdrawalCard(item){",cardStart);
assert.ok(cardStart>=0&&cardEnd>cardStart,"salaryCard is present");

const render=new Function(
  "esc","money","payrollPeriod",
  bridge.slice(cardStart,cardEnd)+"\nreturn salaryCard;"
)(
  value=>String(value??""),
  value=>Number(value||0).toFixed(2),
  ()=>"14/12–18/12"
);

const readySalary={
  id:"salary-test",
  estado:"LISTO_PARA_PAGO",
  decision_descuento:"PENDIENTE",
  cc_vinculado:true,
  salario_neto:1000,
  salario_bruto:1000,
  descuentos_aprobados:0,
  ventas_total:20000,
  fecha_inicio:"2026-12-14",
  fecha_fin:"2026-12-18",
  empleado_nombre:"Dependienta de prueba",
  almacen_nombre:"Almacén de prueba",
  porcentaje_resumen:[{porcentaje:5}],
  sucesor_turno_id:"successor-test",
  sucesor_empleado:"Responsable de prueba",
  sucesor_almacen:"Almacén de prueba",
  sucesor_fecha:"2026-12-19"
};

test("a ready salary cannot be credited until the owner decides the discount",()=>{
  const html=render(readySalary,"MANUAL");
  assert.match(html,/Aplicar descuento/);
  assert.match(html,/Continuar sin descuento/);
  assert.match(html,/Importe del descuento \(CUP\)/);
  assert.doesNotMatch(html,/Aprobar y acreditar/);
});

test("a saved discount shows the recalculated net and enables manual credit",()=>{
  const html=render({
    ...readySalary,
    decision_descuento:"CON_DESCUENTO",
    descuentos_aprobados:125,
    salario_neto:875,
    descuento_adicional_monto:125
  },"MANUAL");
  assert.match(html,/875\.00 CUP/);
  assert.match(html,/Aprobar y acreditar/);
  assert.match(html,/125\.00 CUP/);
  assert.doesNotMatch(html,/data-bcpay-discount-form/);
});

test("automatic mode also hides the pay button and relies on the server-approved decision",()=>{
  const html=render({...readySalary,decision_descuento:"SIN_DESCUENTO"},"AUTOMATICO");
  assert.doesNotMatch(html,/Aprobar y acreditar/);
  assert.match(html,/continuar sin descuento adicional/i);
});

test("discount form remains limited to the amount and has no motive field",()=>{
  const html=render(readySalary,"MANUAL");
  const form=html.slice(html.indexOf('<form class="bc-payroll-discount-form"'),html.indexOf("</form>")+7);
  assert.match(form,/name="amount"/);
  assert.doesNotMatch(form,/Motivo|motivo|name="reason"/i);
  assert.equal((form.match(/<input\b/g)||[]).length,1);
});
