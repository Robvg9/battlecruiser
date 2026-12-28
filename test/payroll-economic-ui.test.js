"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const {JSDOM}=require("jsdom");
const source=fs.readFileSync("public/js/payroll-economic.js","utf8");
function fixture(t,permission=true){
 const dom=new JSDOM('<div id="bc-economic-dashboard" hidden></div><section id="host"></section>',{url:"https://bc-economics.test/",runScripts:"outside-only"});
 t.after(()=>dom.window.close());
 const w=dom.window;let uid="qa-owner",allowed=permission;
 w.bcCurrentRefreshOwnerId=()=>uid;w.tienePermiso=(s,a)=>allowed&&s==="turnos"&&a==="editar_any";
 w.eval(source);return {w,api:w.BCPayrollEconomic,change:(id,permit)=>{uid=id;allowed=permit;}};
}
test("signed balance and unavailable data remain distinct",t=>{
 const {api}=fixture(t);
 assert.match(api.balance(-41),/^Sobrante/);assert.match(api.balance(41),/^Faltante/);
 assert.match(api.balance(0),/^Cuadre perfecto/);assert.equal(api.balance(null),"Sin balance certificado");
});
test("monthly summary shows payment states, source traces and unknown clean profit without fake zero",t=>{
 const {api}=fixture(t);
 const markup=api.reportHtml({resumen:{ganancia_limpia:null,salario_bruto:10000,salario_neto:9500,pagados:0,salarios:1},almacenes:[{almacen:"QA",saldo_apertura:-2000,saldo_cierre:500,sobrante_disponible:0}],filas:[{salario_id:"x",dependienta:"<img src=x onerror=alert(1)>",almacen:"QA",fecha_inicio:"2026-12-01",fecha_fin:"2026-12-02",diferencia:2500,salario_bruto:10000,compensacion:2000,descuentos:500,salario_neto:9500,estado:"LISTO_PARA_PAGO",fuentes_compensacion:[{fecha:"2026-12-03",importe:2000}]}]});
 assert.match(markup,/Ganancia limpia/);assert.match(markup,/Pendiente/);assert.match(markup,/Listo para acreditar/);
 assert.match(markup,/2026-12-03/);assert.match(markup,/Faltante/);assert.doesNotMatch(markup,/<img src=x/);
});
test("economic review action is visible without expanding the jornada row",t=>{
 const {api}=fixture(t);
 const markup=api.reportHtml({resumen:{},almacenes:[{almacen_id:"store",almacen:"Cafetería La Cueva",inicio:"2026-12-07",saldo_cierre:11769}],filas:[{almacen_id:"store",salario_id:"salary-review",dependienta:"Adriana",fecha_inicio:"2026-12-19",fecha_fin:"2026-12-20",diferencia:11570,descuentos:0,salario_bruto:10557.5,salario_neto:10557.5,estado:"REVISION_MANUAL",revision:"APROBACION_DUENO_PENDIENTE"}]});
 const button=markup.indexOf('data-bcecon-review="salary-review"');
 const row=markup.indexOf('<details');
 assert.ok(button>=0,"the owner must have a visible action for the pending review");
 assert.ok(button<row,"the review action must appear before the collapsed details element");
 assert.match(markup,/Resolver revisión/);
 assert.match(markup,/Revisión pendiente/);
 assert.match(markup,/Debes decidir antes de acreditar este salario/);
});

test("dashboard discards delayed reports from previous account, never reveals them to worker",async t=>{
 const {w,api,change}=fixture(t);
 let finish;w.BCPayrollBridge={rpc:()=>new Promise(resolve=>{finish=resolve;})};
 const waiting=api.refreshDashboard();
 change("qa-worker",false);await api.refreshDashboard();
 finish({almacenes:[{almacen:"private QA name",saldo_cierre:0}],resumen:{}});
 await waiting;
 const el=w.document.getElementById("bc-economic-dashboard");assert.equal(el.hidden,true);assert.equal(el.textContent,"");
});
test("dashboard and monthly report call read-only admin RPC, not credit actions",async t=>{
 const {w,api}=fixture(t);const calls=[];
 w.BCPayrollBridge={rpc:async(name,args)=>{calls.push([name,args]);return {filas:[],almacenes:[],resumen:{}};}};
 await api.refreshDashboard();api.mount(w.document.getElementById("host"));
 await new Promise(resolve=>w.setTimeout(resolve,20));
 assert.equal(calls.length,3);assert.ok(calls.every(c=>(c[0]==="bc7_payroll_economic_month"||c[0]==="bc7_payroll_live_preview")&&/^\d{4}-\d{2}-01$/.test(c[1].p_mes)));
 assert.match(w.document.getElementById("host").textContent,/Resumen económico mensual/);
});
test("loader and Service Worker use same economic module",()=>{
 const a=fs.readFileSync("public/app.js","utf8"),s=fs.readFileSync("public/service-worker.js","utf8");
 assert.match(a,/\["payroll-economic\.js","1\.7"\]/);assert.match(s,/payroll-economic\.js\?v=1\.7/);
});
test("an owner can defer the decision; canceling the proposal never applies money",async t=>{
 const {w,api}=fixture(t),host=w.document.getElementById("host"),calls=[];
 let promptIndex=0;w.prompt=()=>promptIndex++===0?"Esperar a la próxima Jornada y revisar el saldo.":"0";
 w.confirm=()=>false;
 w.BCPayrollBridge={rpc:async(name,args)=>{
   calls.push([name,args]);
   if(name==="bc7_payroll_economic_month")return {almacenes:[{almacen_id:"qa",almacen:"QA",saldo_apertura:0,saldo_cierre:0}],filas:[{almacen_id:"qa",salario_id:"salary-1",dependienta:"Adriana",fecha_inicio:"2026-12-19",fecha_fin:"2026-12-20",diferencia:11570,descuentos:0,compensacion:0,salario_neto:10557.5,estado:"REVISION_MANUAL",revision:"APROBACION_DUENO_PENDIENTE"}],resumen:{}};
   if(name==="bc7_payroll_live_preview")return [];
   if(name==="bc7_payroll_economic_preview")return {estado:"RESUELTO",sobrante_disponible:7000,cobertura_hasta:"2026-12-25",propuesta:{estado:"RESUELTO",faltante:11570,compensacion:7000,descuento:4570,neto:5987.5}};
   throw new Error("Unexpected write RPC "+name);
 }};
 api.mount(host);await new Promise(resolve=>w.setTimeout(resolve,20));
 const button=host.querySelector('[data-bcecon-review="salary-1"]');assert.ok(button);button.click();
 await new Promise(resolve=>w.setTimeout(resolve,20));
 assert.ok(calls.some(x=>x[0]==="bc7_payroll_economic_preview"));
 assert.ok(!calls.some(x=>x[0]==="bc7_payroll_economic_approve"));
 assert.match(host.querySelector("[data-bcecon-status]").textContent,/No se aplicó nada/);
});

test("explicit approval sends the exact previewed amounts and coverage date",async t=>{
 const {w,api}=fixture(t),host=w.document.getElementById("host"),calls=[];
 let promptIndex=0;w.prompt=()=>promptIndex++===0?"Aprobación del Dueño.":"0";
 w.confirm=()=>true;
 w.BCPayrollBridge={rpc:async(name,args)=>{
   calls.push([name,args]);
   if(name==="bc7_payroll_economic_month")return {almacenes:[{almacen_id:"qa",almacen:"QA",saldo_apertura:0,saldo_cierre:0}],filas:[{almacen_id:"qa",salario_id:"salary-2",dependienta:"Adriana",fecha_inicio:"2026-12-19",fecha_fin:"2026-12-20",diferencia:11570,descuentos:0,compensacion:0,salario_neto:10557.5,estado:"REVISION_MANUAL",revision:"APROBACION_DUENO_PENDIENTE"}],resumen:{}};
   if(name==="bc7_payroll_live_preview")return [];
   if(name==="bc7_payroll_economic_preview")return {estado:"RESUELTO",sobrante_disponible:7000,cobertura_hasta:"2026-12-25",propuesta:{estado:"RESUELTO",faltante:11570,compensacion:7000,descuento:4570,neto:5987.5}};
   if(name==="bc7_payroll_economic_approve")return {estado:"RESUELTO",compensacion:7000,descuento:4570};
   throw new Error("Unexpected RPC "+name);
 }};
 api.mount(host);await new Promise(resolve=>w.setTimeout(resolve,20));
 host.querySelector('[data-bcecon-review="salary-2"]').click();
 await new Promise(resolve=>w.setTimeout(resolve,40));
 const approval=calls.find(x=>x[0]==="bc7_payroll_economic_approve");assert.ok(approval);
 assert.equal(approval[1].p_expected_compensation,7000);
 assert.equal(approval[1].p_expected_discount,4570);
 assert.equal(approval[1].p_expected_available,7000);
 assert.equal(approval[1].p_coverage_end,"2026-12-25");
 assert.match(host.querySelector("[data-bcecon-status]").textContent,/Revisión económica aprobada/);assert.match(host.querySelector("[data-bcecon-status]").textContent,/descuento manual adicional/);
});

test("partial coverage is explicit and retained wage is provisional",t=>{
 const {api}=fixture(t);
 const markup=api.reportHtml({cobertura:{turnos_aprobados:12,turnos_con_nomina:2,turnos_sin_nomina:10},resumen:{neto_listo:0,salario_pagado:0,neto_retenido_provisional:10000},filas:[{estado:"REVISION_MANUAL",salario_neto:10000,revision:"EVIDENCIA_ANTERIOR_INCOMPLETA"}]});
 assert.match(markup,/Cobertura parcial/);assert.match(markup,/2 de 12/);assert.match(markup,/Retenido · provisional/);assert.match(markup,/turnos anteriores sin evidencia/);assert.match(markup,/no son un cierre contable inmutable/);
});

test("BC25 reports sale-price losses and prospective coverage without relabeling historic costs",t=>{
 const {api}=fixture(t);
 const markup=api.reportHtml({resumen:{ganancia_limpia:39500,bajas_venta:2000,bajas_costo_estimado:900,ganancia_jornadas_en_politica:2,ganancia_jornadas_con_importe:2},filas:[{aplica_ganancia_limpia:false,bajas_costo_estimado:9999},{aplica_ganancia_limpia:true,ganancia_limpia:22500,bajas_venta:2000}]});
 assert.match(markup,/Bajas \(precio de venta\)/);
 assert.match(markup,/Anterior al corte/);
 assert.match(markup,/2 \/ 2 con cálculo completo/);
 assert.doesNotMatch(markup,/Bajas \(costo estimado\)/);
 assert.match(markup,/No incluye retiros salariales ni reinversión/);
});

test("owner with real turn permission can load activation; denied session sees explanation",async t=>{
 const {w,api,change}=fixture(t);const host=w.document.getElementById("host");
 let calls=0;w.BCPayrollBridge={rpc:async()=>{calls++;return {almacenes_configurables:[{id:"qa",nombre:"QA",inicio_minimo:"2026-12-10"}],filas:[],resumen:{}}}};
 api.mount(host);await new Promise(resolve=>w.setTimeout(resolve,20));
 assert.equal(calls,2);assert.ok(host.querySelector("[data-bcecon-activate]"));
 const store=host.querySelector("[data-bcecon-store]");store.value="qa";store.dispatchEvent(new w.Event("change",{bubbles:true}));
 assert.equal(host.querySelector("[data-bcecon-start]").min,"2026-12-10");
 change("qa-worker",false);host.querySelector("[data-bcecon-refresh]").click();
 assert.match(host.querySelector("[data-bcecon-result]").textContent,/autorización vigente/);
 assert.equal(host.querySelector("[data-bcecon-activate]"),null);assert.equal(calls,2);
});

test("open jornada preview distinguishes attributed sales from cash and keeps incomplete profit provisional",t=>{
 const {api}=fixture(t);
 const html=api.reportHtml({resumen:{ganancia_jornadas_en_politica:0},jornadas_en_curso:[{almacen:"QA",fecha:"2026-12-07",fecha_fin:"2026-12-09",efectivo_aprobado:146060,dias_aprobados:2,dias_sin_entrega:1,ventas_atribuidas:37780,unidades_atribuidas:110,salario_sobre_atribuidas:1889,bruta_parcial:4582,tramos_con_costo:2,tramos:6,final_confirmado:false,politica_activa:false}]});
 assert.match(html,/Jornadas en curso · avance provisional/);
 assert.match(html,/Falta inventario final/);
 assert.match(html,/Sin jornadas desde el corte/);
 assert.match(html,/El efectivo no equivale a las ventas totales/);
 assert.match(html,/2\/6 tramos/);
 assert.match(html,/no es el salario total ni está listo para pagar/);
});
