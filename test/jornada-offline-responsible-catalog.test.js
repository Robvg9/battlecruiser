"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const source=fs.readFileSync("public/js/bc7-jornada-ui.js","utf8");
const code=source.slice(source.indexOf("  function staffOwner(){"),source.indexOf("  function warehouseName",source.indexOf("  function staffOwner(){")));
function fixture({storage=new Map(),uid="owner",online=true,reply={data:[{id:"staff",nombre:"Adriana",rol:"Dependienta",activo:true,email:"hidden@example.com"},{id:"archived",nombre:"Archived",rol:"Dependienta",archivado:true}]}}={}){
  const state={admin:true,staffLoaded:false,staffLoading:false,staffError:""};
  const env={uid,online,reply,calls:0,storage,state};
  const getKey=()=>env.uid+"::bc7_responsables_minimos_v1";
  const window={bcOfflineReadRpcSnapshot:async()=>storage.has(getKey())?{found:true,data:storage.get(getKey())}:null,
    bcOfflineRememberRpcSnapshot:async(_n,_p,rows)=>{storage.set(getKey(),JSON.parse(JSON.stringify(rows)));return true;},addEventListener:()=>{}};
  const navigator={get onLine(){return env.online;}};
  const client={rpc:async()=>{env.calls++;return env.reply;}};
  const fn=new Function("env","window","navigator","client","state", "let localStaffOwner='',localStaffRows=null,localStaffFromSnapshot=false,staffLoadPromise=null;"+
    "const authenticatedContextReady=()=>!!env.uid; const _bcSesionActivaId=env.uid; const offlineReadAvailable=()=>!env.online; const esErrorDeRed=e=>/failed to fetch|timeout/i.test(e.message); const refreshResponsibleSelectors=()=>{}; const notifyVisualCalendarUpdated=()=>{}; const staffRowsFrom=v=>Array.isArray(v)?v:[];"+
    code+"\nreturn {load:ensureResponsibleCatalog,get:()=>({rows:localStaffRows,fromSnapshot:localStaffFromSnapshot})};");
  return {...env,env,api:fn(env,window,navigator,client,state)};
}
test("online catalog persists only active eligible IDs and labels; a fresh offline instance restores them",async()=>{
  const first=fixture();
  assert.deepEqual(await first.api.load(true),[{id:"staff",nombre:"Adriana"}]);
  const cold=fixture({storage:first.storage,online:false});
  assert.deepEqual(await cold.api.load(true),[{id:"staff",nombre:"Adriana"}]);
  assert.equal(cold.env.calls,0);
  assert.equal(cold.api.get().fromSnapshot,true);
  const another=fixture({storage:first.storage,uid:"different",online:false});
  await assert.rejects(another.api.load(true),/No hay una copia local/);
});
test("Wi-Fi without backend recovers catalog; a real permission denial does not",async()=>{
  const first=fixture();await first.api.load(true);
  const slow=fixture({storage:first.storage,reply:{error:{message:"Failed to fetch"},status:0}});
  assert.deepEqual(await slow.api.load(true),[{id:"staff",nombre:"Adriana"}]);
  assert.equal(slow.api.get().fromSnapshot,true);
  const denied=fixture({storage:first.storage,reply:{error:{message:"Permission denied",code:"42501"},status:403}});
  await assert.rejects(denied.api.load(true),/Permission denied/);
  assert.deepEqual(denied.api.get().rows,[]);
  assert.deepEqual(first.storage.get("owner::bc7_responsables_minimos_v1"),[]);
});
test("actual scheduling requires fresh server catalog and direct conflict query",()=>{
  const validation=source.slice(source.indexOf("async function validateVisualDraft"),source.indexOf("window.__BC7_JORNADA__ ="));
  assert.match(validation,/if\(offlineReadAvailable\(\)\)throw/);
  assert.match(validation,/await ensureResponsibleCatalog\(true\)/);
  assert.match(validation,/if\(!staffCatalogReady\(\)\)throw/);
  assert.match(validation,/await client\.rpc\('bc5_mis_jornadas'/);
});
