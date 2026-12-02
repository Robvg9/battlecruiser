"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {JSDOM}=require("jsdom");

const read=(file)=>fs.readFileSync(path.join(__dirname,"..",file),"utf8");

test("an empty offline queue does not publish a syncing status",()=>{
  const source=read("public/js/offline.js");
  const start=source.indexOf("async function procesarColaSincronizacion()");
  const end=source.indexOf("let _sincronizacionEnCurso",start);
  assert.ok(start>=0&&end>start,"queue processor must be locatable");
  const body=source.slice(start,end);
  const readQueue=body.indexOf('await obtenerOperacionesPorEstado("PENDIENTE")');
  const emptyGuard=body.indexOf("if (!operaciones.length) return;");
  const publishSync=body.indexOf('actualizarIndicadorConexion("sincronizando")');
  assert.ok(readQueue>=0&&emptyGuard>readQueue,"the pending queue must be read before visual state changes");
  assert.ok(publishSync>emptyGuard,"sync status may be shown only after an operation is confirmed pending");
});

test("the connection guard delegates to network-core and does not run a second Auth poll or queue drain",()=>{
  const guard=read("public/js/online-offline-guard.js");
  assert.match(guard,/window\.sondearBackend\(\)/);
  assert.doesNotMatch(guard,/client\.auth\.getUser\(\)/);
  assert.doesNotMatch(guard,/marcarConectividadReal\(null\)/);
  assert.doesNotMatch(guard,/await sincronizarCola\(\)/);
});

test("Jornada detail reads have a bounded network wait",()=>{
  const source=read("public/js/bc7-jornada-ui.js");
  assert.match(source,/OFFLINE_JORNADA_READS\.has\(name\)[\s\S]{0,180}window\.withNetworkTimeout\(request,12000,'jornada\.rpc:'/);
});

test("the price-change owner control keeps its confirmed visibility across refresh failures",async()=>{
  const source=read("public/js/jornada-price-changes.js");
  const dom=new JSDOM("<!doctype html><html><head></head><body><section id='tab-movimientos'><div class='bc-m51-hero'><div class='bc165-actions'></div></div></section></body></html>",{url:"https://battlecruiser.test/",runScripts:"outside-only",pretendToBeVisual:true});
  const w=dom.window;
  Object.defineProperty(w.document,"readyState",{configurable:true,get:()=>"complete"});
  let authenticated=true,adminCalls=0,clock=100000;
  w.Date.now=()=>clock;
  w.__BC_AUTH_REQUEST_GUARD__={isAuthenticated:()=>authenticated};
  w.setInterval=()=>1;
  w.client={rpc(name){
    if(name==="bc_actor_is_admin"){
      adminCalls++;
      return adminCalls===1?Promise.resolve({data:true,error:null}):Promise.reject(new Error("temporary network timeout"));
    }
    if(name==="bc7_mis_cambios_precio_pendientes")return Promise.resolve({data:[],error:null});
    return Promise.resolve({data:null,error:null});
  }};
  w.eval(source);
  for(let i=0;i<10;i++)await Promise.resolve();

  const button=w.document.querySelector("[data-bc-jpc-owner-open]");
  assert.ok(button,"owner price action button is created");
  assert.equal(button.hidden,false,"the server-confirmed administrator action becomes visible");
  assert.equal(adminCalls,1,"initial role is checked once");

  w.dispatchEvent(new w.CustomEvent("bc:data-changed"));
  w.dispatchEvent(new w.CustomEvent("bc:data-changed"));
  assert.equal(button.hidden,false,"data refresh does not hide the verified action");
  assert.equal(adminCalls,1,"concurrent data refreshes reuse the recent role decision");

  clock+=50000;
  w.dispatchEvent(new w.CustomEvent("bc:data-changed"));
  assert.equal(button.hidden,false,"the action remains visible while the role is rechecked");
  for(let i=0;i<10;i++)await Promise.resolve();
  assert.equal(button.hidden,false,"a transient permission-query failure preserves the last confirmed decision");
  assert.equal(adminCalls,2,"only one new permission query is issued");

  authenticated=false;
  w.dispatchEvent(new w.CustomEvent("bc:auth-session-state",{detail:{authenticated:false}}));
  assert.equal(button.hidden,true,"sign-out clears the prior user's privileged action");
  dom.window.close();
});
