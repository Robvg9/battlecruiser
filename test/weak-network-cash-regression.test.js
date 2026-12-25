"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const read=name=>fs.readFileSync(path.join(__dirname,"../public/js",name),"utf8");
function compile(source,names,values,result=""){
  return new Function(...names,source+"\n"+result)(...values);
}
test("catalogue requests are shared, fail without blocking dialogs and never authorize a write from stale cache",async()=>{
  let calls=0,alerts=0,fail=true;
  const w={_cache:{productos:[{id:"old",activo:true}],almacenes:[{id:"old-a",activo:true}]}};
  const nav={onLine:true};
  w.client={from(table){calls++;return{select(){return this},order(){return Promise.resolve(fail?{error:{message:"Failed to fetch"}}:{data:[{id:table,activo:true}]})},eq(){return Promise.resolve(fail?{error:{message:"Failed to fetch"}}:{data:[]})}}}};
  compile(read("ui-operaciones-hub.js"),["window","document","navigator","alert","console"],[w,{readyState:"loading",addEventListener(){}},nav,()=>alerts++,{warn(){}}]);
  assert.deepEqual(await Promise.all([w.bcRefrescarCatalogosOperativos(true),w.bcRefrescarCatalogosOperativos(true,true)]),[false,false]);
  assert.equal(calls,3);assert.equal(alerts,0);assert.equal(w._cache.productos[0].id,"old");
  fail=false;assert.equal(await w.bcRefrescarCatalogosOperativos(true,true),true);
  assert.equal(w._cache.productos[0].id,"productos");
  nav.onLine=false;assert.equal(await w.bcRefrescarCatalogosOperativos(true,true),false);assert.equal(calls,6);
});
test("background turno reads never acquire or reset global loading; writes release exactly their own counter",async()=>{
  let opens=0,closes=0,resets=0,fail=false;
  const w={};
  const api={rpc:async()=>fail?{error:{message:"network"}}:{data:[]}};
  compile(read("turno-api.js"),["window","navigator","client","showLoading","hideLoading","resetLoadingOverlay"],[w,{onLine:true},api,()=>opens++,()=>closes++,()=>resets++]);
  await w.BattleCruiserTurnoAPI.listarTurnos();await w.BattleCruiserTurnoAPI.actorIsAdmin();
  assert.deepEqual([opens,closes,resets],[0,0,0]);
  await w.BattleCruiserTurnoAPI.cerrarSesion("synthetic");
  fail=true;await assert.rejects(w.BattleCruiserTurnoAPI.cerrarSesion("synthetic"));
  assert.deepEqual([opens,closes,resets],[2,2,0]);
});
test("a cash acknowledgement must not be inferred from an offline read snapshot",async()=>{
  const source=read("bc7-jornada-ui.js");
  const code=source.slice(source.indexOf("  function boundedWorkspaceRead("),source.indexOf("  async function readWorkspacePair("))+
  source.slice(source.indexOf("  function authenticatedContextReady()"),source.indexOf("  function busy("));
  let snapshots=0,calls=0;
  const w={bcOfflineReadRpcSnapshot:async()=>{snapshots++;return {found:true,data:{entregas:[]}}}};
  const client={rpc:async()=>{calls++;return {error:{message:"Failed to fetch"}}}};
  const rpc=compile(code,["window","navigator","client","_bcSesionActivaId","_usuarioActual","_permisosCargaExitosa","esErrorDeRed","estaRealmenteDesconectado"],[w,{onLine:true},client,"user",{id:"user"},true,()=>true,()=>false],"return rpc;");
  await rpc("bc7_entregas_diarias_jornada",{p_turno_sesion_id:"synthetic"});
  assert.equal(snapshots,1);
  await assert.rejects(rpc("bc7_entregas_diarias_jornada",{p_turno_sesion_id:"synthetic"},{requireFresh:true}));
  assert.equal(snapshots,1);assert.equal(calls,2);
});
test("day 3 submits independently; a lost readback retries with the same key even after the form is replaced",async()=>{
  const source=read("bc7-jornada-ui.js");
  const code=source.slice(source.indexOf("  const cashPendingAttempts=new Map();"),source.indexOf("  function cashDraftsFromHost("))+
    source.slice(source.indexOf("  const cashSaveSessions=new Set();"),source.indexOf("  async function saveAdminCashDeclaration("));
  const d1="2026-12-01",d2="2026-12-02",d3="2026-12-03",d4="2026-12-04";
  const delivered=[{id:"d1",fecha:d1,monto_declarado:20,estado:"PENDIENTE"},{id:"d2",fecha:d2,monto_declarado:30,estado:"PENDIENTE"}];
  const detail={sesion:{id:"session",estado:"EN_CURSO"},checklist:{}};
  const state={detail,dailyCashSessionId:"session",dailyCashData:{entregas:delivered}};
  const amount={value:"75.50"},note={value:"prueba"},keyField={value:""};
  const otherAmount={value:"99"};
  function row(date,fields={}){return{dataset:{bc7CashDate:date},querySelector:s=>fields[s]||null};}
  const makeForm=()=>({dataset:{bc7CloseForm:"session"},querySelector:()=>null,querySelectorAll:()=>[
    row(d1),row(d2),row(d3,{"[data-bc7-cash-day-amount]":amount,"[data-bc7-cash-day-note]":note,"[data-bc7-cash-day-key]":keyField}),row(d4,{"[data-bc7-cash-day-amount]":otherAmount})]});
  let failRead=true,keyCount=0,strictRead=false;
  const writes=[];
  const rpc=async(name,args,options)=>{
    if(name==="bc7_registrar_entrega_diaria_jornada"){writes.push({...args});return "d3";}
    if(name==="bc7_entregas_diarias_jornada"){
      strictRead=options?.requireFresh===true;
      if(failRead)throw new Error("red");
      return {entregas:[...delivered,{id:"d3",fecha:d3,monto_declarado:75.5,estado:"PENDIENTE"}]};
    }
    return {};
  };
  const names=["state","document","$","msg","currentUser","authenticatedContextReady","arr","fmtDateHuman","money","dateHavana","navigator","confirm","busy","rpc","freshIdempotencyKey","friendlyError","setStatus","renderCashDaysWorkspace","refreshCashChecklistStep","finishWorkerQuick"];
  const values=[state,{querySelector:()=>null},()=>null,()=>{},()=>({id:"user"}),()=>true,x=>x||[],x=>x,String,()=>d4,{onLine:true},()=>true,()=>true,rpc,()=>"key-"+(++keyCount),e=>e.message,()=>{},()=>{},()=>{},()=>{}];
  const save=compile(code,names,values,"return saveCashDaysWorkspace;");
  assert.equal(await save(makeForm(),{date:d3}),false);
  assert.equal(strictRead,true);
  assert.equal(writes.length,1);assert.equal(writes[0].p_fecha,d3);
  assert.equal(writes[0].p_monto,75.5);assert.equal(otherAmount.value,"99");
  keyField.value="";failRead=false; // simulate a new DOM after a refresh
  assert.equal(await save(makeForm(),{date:d3}),true);
  assert.equal(writes.length,2);assert.equal(writes[1].p_idempotency_key,writes[0].p_idempotency_key);
  assert.equal(keyCount,1);assert.equal(state.dailyCashData.entregas.length,3);
});
