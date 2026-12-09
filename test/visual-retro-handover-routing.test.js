"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const source=fs.readFileSync("public/js/bc7-jornada-ui.js","utf8");
const start=source.indexOf("openRetroactive:async function(date,warehouseId){");
const end=source.indexOf("      previewDraft:",start);
assert.ok(start>=0&&end>start);
const bridge=source.slice(start,end).trim().replace(/,$/,"");
const date="2026-12-07",warehouse="la-cueva";
const delivery={entrega_id:"closed-5-6",almacen_id:warehouse,fecha_destino:date,fecha_inicio:"2026-12-05",fecha_fin_anterior:"2026-12-06",estado:"PENDIENTE_PROGRAMACION",lineas:66};
function setup(rows,options={}){
  const calls={reads:[],panel:[],imports:[],prompts:[],closed:0,mounted:[]};
  const elements={
    "bc7-visual-calendar-modal":{hidden:false},
    "bc7-admin-details":{open:false},
    "bc7-retro-successor-box":{open:false,scrollIntoView(){}},
    "bc7-retro-end-date":{focus(){}},
    "bc7-warehouse":{value:""},
    "bc7-period-start":{focus(){}}
  };
  const state={admin:true,calendarSelectedDate:date,visualWarehouseId:warehouse};
  const context={state,$:id=>elements[id],offlineReadAvailable:()=>!!options.offline,dateHavana:()=>"2026-12-08",warehouses:()=>[{id:warehouse}],visualBoardRows:()=>options.occupied?[{fecha:date}]:[],jornadaCoversDate:(r,d)=>r.fecha===d,currentUser:()=>({id:"admin"}),fmtDate:v=>v,
    rpc:async(name,args)=>{calls.reads.push(name);if(options.rpcError)throw Error("network");if(options.changeSelection)state.calendarSelectedDate="2026-12-06";return rows;},
    openRetroSuccessorPanel:async(btn,pending,guard)=>{calls.panel.push(pending);return guard()&&true;},
    closeVisualCalendar:()=>{calls.closed++;elements["bc7-visual-calendar-modal"].hidden=true;},
    mountVisualPanel:(node,title)=>{calls.mounted.push(title);node.open=true;return true;},
    confirm:message=>{calls.prompts.push(message);return !!options.confirm;},
    window:{__BC7_OPEN_EXISTING_PERIOD__:async p=>{calls.imports.push(p);return true;}}
  };
  const api=vm.runInNewContext("({"+bridge+"})",context);
  return {api,calls,elements};
}
test("long press 7 Dec resolves exact warehouse handover, without import or write",async()=>{
  const {api,calls,elements}=setup([{...delivery,almacen_id:"other",entrega_id:"wrong"},delivery]);
  assert.equal(await api.openRetroactive(date,warehouse),true);
  assert.deepEqual(calls.reads,["bc7_listar_entregas_sucesoras_pendientes"]);
  assert.equal(calls.panel.length,1);assert.equal(calls.panel[0][0].entrega_id,delivery.entrega_id);
  assert.equal(calls.imports.length,0);assert.equal(calls.prompts.length,0);
  assert.equal(elements["bc7-admin-details"].open,false);assert.equal(elements["bc7-retro-successor-box"].open,true);
  assert.equal(calls.closed,0);assert.equal(calls.mounted.length,1);assert.equal(elements["bc7-visual-calendar-modal"].hidden,false);
});
test("another pending date prevents importing or guessing the start",async()=>{
  const {api,calls}=setup([{...delivery,fecha_destino:"2026-12-06"}],{confirm:true});
  await assert.rejects(api.openRetroactive(date,warehouse),/otra fecha de inicio pendiente/);
  assert.equal(calls.imports.length,0);assert.equal(calls.panel.length,0);
});
test("server failure or stale selection cannot fall back to Excel",async()=>{
  for(const [rows,opts] of [[null,{}],[[],{rpcError:true}],[delivery,{changeSelection:true}],[[],{offline:true}],[[],{occupied:true}]]){
    const {api,calls}=setup(rows,{...opts,confirm:true});
    await assert.rejects(api.openRetroactive(date,warehouse));
    assert.equal(calls.prompts.length,0);assert.equal(calls.imports.length,0);assert.equal(calls.panel.length,0);
  }
});
test("ambiguous or incomplete handovers fail closed",async()=>{
  for(const rows of [[delivery,{...delivery,entrega_id:"duplicate"}],[{...delivery,lineas:0}],[{...delivery,lineas:undefined}],[{...delivery,estado:"CANCELADA"}]]){
    const {api,calls}=setup(rows,{confirm:true});
    await assert.rejects(api.openRetroactive(date,warehouse));assert.equal(calls.imports.length,0);assert.equal(calls.panel.length,0);
  }
});
test("external inventory remains available only after an explicit choice on verified empty warehouse",async()=>{
  for(const confirm of [false,true]){
    const {api,calls}=setup([{...delivery,almacen_id:"other"}],{confirm});
    assert.equal(await api.openRetroactive(date,warehouse),true);assert.equal(calls.prompts.length,1);assert.equal(calls.imports.length,confirm?1:0);assert.equal(calls.panel.length,0);
  }
});
