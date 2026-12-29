"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const {JSDOM}=require("jsdom");
const bridge=fs.readFileSync("public/js/payroll-bridge.js","utf8");

async function fixture(t,initialSalary,prepareResult={ok:true},confirm=true){
  const dom=new JSDOM('<button data-bcpay-open-admin>Abrir nómina</button>',{
    url:"https://bc-direct-pay.test/",runScripts:"outside-only",pretendToBeVisual:true
  });
  t.after(()=>dom.window.close());
  const w=dom.window,d=w.document;
  let salary={...initialSalary};
  const rpcCalls=[],edgeCalls=[],confirmMessages=[],timeline=[];
  w.bcCurrentRefreshOwnerId=()=>"qa-owner";
  w.tienePermiso=(section,action)=>section==="turnos"&&action==="editar_any";
  Object.defineProperty(w.crypto,"randomUUID",{configurable:true,value:()=>"qa-idempotency-0001"});
  w.confirm=message=>{confirmMessages.push(message);return confirm;};
  w.alert=message=>{throw new Error("Unexpected alert: "+message);};
  w.client={
    auth:{getSession:async()=>({data:{session:{access_token:"qa-token"}}})},
    rpc:async(name,args)=>{
      rpcCalls.push({name,args});timeline.push("rpc:"+name);
      if(name==="bc7_payroll_list_employees")return {data:[],error:null};
      if(name==="bc7_payroll_list_salaries")return {data:[salary],error:null};
      if(name==="bc7_payroll_list_pending_withdrawals")return {data:[],error:null};
      if(name==="bc7_payroll_get_settings")return {data:{modo_pago:"MANUAL"},error:null};
      if(name==="bc7_payroll_prepare_manual_credit"){
        if(prepareResult instanceof Error)throw prepareResult;
        if(prepareResult.ok!==false){
          salary={...salary,estado:"LISTO_PARA_PAGO",decision_descuento:args.p_total_discount>0?"CON_DESCUENTO":"SIN_DESCUENTO",
            descuentos_aprobados:args.p_total_discount,salario_neto:salary.salario_bruto-args.p_total_discount};
        }
        return {data:prepareResult,error:null};
      }
      return {data:[],error:null};
    }
  };
  w.fetch=async(url,options={})=>{
    const payload=JSON.parse(options.body||"{}");
    edgeCalls.push(payload);timeline.push("edge:"+payload.action);
    if(payload.action==="list_dependents")return {ok:true,json:async()=>({ok:true,dependents:[]})};
    if(payload.action==="credit_salary"){
      salary={...salary,estado:"PAGADO",pagado_en:"2026-12-28T00:00:00Z",cuevacoin_transaccion_id:"cc-transaction-qa"};
      return {ok:true,json:async()=>({ok:true,paid:true})};
    }
    throw new Error("Unexpected Edge action "+payload.action);
  };
  w.eval(bridge);
  await w.BCPayrollBridge.openAdminModal(d.querySelector("[data-bcpay-open-admin]"));
  const host=d.getElementById("bc-payroll-admin-host");
  return {w,d,host,rpcCalls,edgeCalls,confirmMessages,timeline,getSalary:()=>salary};
}
const salaryBase={id:"salary-review",turno_id:"turn-review",almacen_id:"store-qa",empleado_nombre:"Adriana",
  almacen_nombre:"Cafetería La Cueva",fecha_inicio:"2026-12-19",fecha_fin:"2026-12-20",
  ventas_total:211150,salario_bruto:10000,salario_neto:10000,descuentos_aprobados:0,
  descuento_adicional_monto:null,decision_descuento:"PENDIENTE",estado:"REVISION_MANUAL",
  cc_vinculado:true,porcentaje_resumen:[{porcentaje:5}],snapshot:{},sucesor_turno_id:"successor-qa"};

test("the single Pagar action prepares the total discount before crediting CuevaCoin",async t=>{
  const f=await fixture(t,salaryBase);
  const input=f.host.querySelector("[data-bcpay-discount-input]");
  const button=f.host.querySelector('[data-bcpay-pay="salary-review"]');
  const preview=f.host.querySelector("[data-bcpay-net-preview]");
  assert.ok(input,"manual discount input must be available even during REVISION_MANUAL");
  assert.ok(button&&!button.disabled,"salary can be prepared directly from Nómina");
  input.value="2500";input.dispatchEvent(new f.w.Event("input",{bubbles:true}));
  assert.equal(preview.textContent,"$7500.00");
  button.click();
  await new Promise(resolve=>f.w.setTimeout(resolve,80));
  const prepare=f.rpcCalls.find(x=>x.name==="bc7_payroll_prepare_manual_credit");
  assert.ok(prepare,"the selected discount must be persisted through the atomic direct-settlement RPC");
  assert.equal(prepare.args.p_salary_id,"salary-review");
  assert.equal(prepare.args.p_total_discount,2500);
  assert.equal(prepare.args.p_idempotency_key,"qa-idempotency-0001");
  assert.ok(f.edgeCalls.some(x=>x.action==="credit_salary"&&x.salary_id==="salary-review"));
  assert.ok(f.timeline.indexOf("rpc:bc7_payroll_prepare_manual_credit")<
    f.timeline.indexOf("edge:credit_salary"),
    "preparation is invoked before CuevaCoin credit");
  assert.match(f.confirmMessages[0],/7500\.00/);
  assert.match(f.confirmMessages[0],/Descuento total: \$2500\.00/);
});

test("zero discount uses the same Pagar flow and still applies economic compensation",async t=>{
  const f=await fixture(t,{...salaryBase,salario_bruto:10000,salario_neto:10000});
  f.host.querySelector('[data-bcpay-pay="salary-review"]').click();
  await new Promise(resolve=>f.w.setTimeout(resolve,80));
  const prepare=f.rpcCalls.find(x=>x.name==="bc7_payroll_prepare_manual_credit");
  assert.ok(prepare);
  assert.equal(prepare.args.p_total_discount,0);
  assert.equal(prepare.args.p_idempotency_key,null);
  assert.ok(f.edgeCalls.some(x=>x.action==="credit_salary"));
});

test("a balance that cannot be covered blocks the payment and sends nothing to CuevaCoin",async t=>{
  const f=await fixture(t,{...salaryBase,salario_bruto:10000,salario_neto:10000},
    new Error("El descuento mínimo de esta jornada es 5089.00 CUP."));
  const input=f.host.querySelector("[data-bcpay-discount-input]");
  input.value="1000";input.dispatchEvent(new f.w.Event("input",{bubbles:true}));
  f.host.querySelector('[data-bcpay-pay="salary-review"]').click();
  await new Promise(resolve=>f.w.setTimeout(resolve,80));
  assert.ok(f.rpcCalls.some(x=>x.name==="bc7_payroll_prepare_manual_credit"));
  assert.equal(f.edgeCalls.some(x=>x.action==="credit_salary"),false);
  assert.match(f.host.querySelector("[data-bcpay-status]").textContent,/descuento mínimo/);
});

test("an existing automatic discount is presented as an editable total and netted from gross",async t=>{
  const f=await fixture(t,{...salaryBase,id:"salary-auto",estado:"LISTO_PARA_PAGO",salario_bruto:10557.50,
    salario_neto:5468.50,descuentos_aprobados:5089,decision_descuento:"PENDIENTE",
    snapshot:{compensacion_faltantes:{estado:"RESUELTO",descuento:5089,descuento_previo_faltante:0}}});
  const input=f.host.querySelector("[data-bcpay-discount-input]");
  assert.equal(input.min,"0.00");
  assert.equal(input.value,"5089.00");
  input.value="6000";input.dispatchEvent(new f.w.Event("input",{bubbles:true}));
  assert.equal(f.host.querySelector("[data-bcpay-net-preview]").textContent,"$4557.50");
});
