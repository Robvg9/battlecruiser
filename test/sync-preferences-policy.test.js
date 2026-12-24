"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
const source=fs.readFileSync("public/js/offline.js","utf8");
const body=source.slice(source.indexOf("function bcAutoSyncAllowed("),source.indexOf("function sincronizarCola() {"));
function fixture({prefs={},online=true,type,operations=[]}={}){
 let calls=0;const owner="sync-policy-user";const ctx={window:{},localStorage:{getItem:()=>JSON.stringify(prefs)},navigator:{onLine:online,connection:type?{type}:undefined},usuarioIdParaCola:()=>owner,obtenerOperacionesPorEstado:async state=>operations.filter(op=>op.estado===state),sincronizarCola:async()=>{calls++;return true;}};
 vm.runInNewContext(body,ctx);return{ctx,calls:()=>calls};
}
test("auto sync defaults preserve queue behavior",async()=>{const f=fixture();assert.equal(await f.ctx.bcAutoSyncQueue("open"),true);assert.equal(f.calls(),1);});
test("auto sync preference stops automatic sends but preserves explicit retry",async()=>{const f=fixture({prefs:{syncAuto:false}});assert.equal(await f.ctx.bcAutoSyncQueue("open"),false);assert.equal(await f.ctx.bcAutoSyncQueue("reconnect"),false);assert.equal(f.calls(),0);await f.ctx.sincronizarCola();assert.equal(f.calls(),1);});
test("open preference distinguishes opening from reconnect",async()=>{const f=fixture({prefs:{syncOnOpen:false}});assert.equal(await f.ctx.bcAutoSyncQueue("open"),false);assert.equal(await f.ctx.bcAutoSyncQueue("reconnect"),true);});
test("Wi-Fi only requires positive Wi-Fi detection, not cellular or unknown",async()=>{for(const type of [undefined,"cellular","unknown","wifi"]){const f=fixture({prefs:{syncWifiOnly:true},type});assert.equal(await f.ctx.bcAutoSyncQueue("reconnect"),type==="wifi");assert.equal(f.calls(),type==="wifi"?1:0);}});
test("offline never dispatches an automatic queue",async()=>{const f=fixture({online:false});assert.equal(await f.ctx.bcAutoSyncQueue("open"),false);assert.equal(f.calls(),0);});
test("persisted transfers always bypass background-sync preferences when the backend is reachable",async()=>{
 for(const prefs of [{syncAuto:false},{syncOnOpen:false},{syncWifiOnly:true}]){
  const f=fixture({prefs,type:"unknown",operations:[{tipo:"transferencia",estado:"PENDIENTE",usuario_id:"sync-policy-user"}]});
  assert.equal(await f.ctx.bcAutoSyncQueue("open"),true);assert.equal(f.calls(),1);
 }
});
test("a transfer stranded in SINCRONIZANDO also triggers automatic recovery",async()=>{
 const f=fixture({prefs:{syncAuto:false,syncWifiOnly:true},type:"cellular",operations:[{tipo:"transferencia",estado:"SINCRONIZANDO",usuario_id:"sync-policy-user"}]});
 assert.equal(await f.ctx.bcAutoSyncQueue("reconnect"),true);assert.equal(f.calls(),1);
});
test("a foreign account's transfer cannot override the local sync policy",async()=>{
 const f=fixture({prefs:{syncAuto:false},operations:[{tipo:"transferencia",estado:"PENDIENTE",usuario_id:"other-user"}]});
 assert.equal(await f.ctx.bcAutoSyncQueue("reconnect"),false);assert.equal(f.calls(),0);
});
test("ordinary queued operations continue to honor the user's background-sync policy",async()=>{
 const f=fixture({prefs:{syncAuto:false},operations:[{tipo:"venta",estado:"PENDIENTE",usuario_id:"sync-policy-user"}]});
 assert.equal(await f.ctx.bcAutoSyncQueue("reconnect"),false);assert.equal(f.calls(),0);
});
test("automatic callers use preferences; explicit pending actions are preserved",()=>{const auth=fs.readFileSync("public/js/offline-auth.js","utf8"),guard=fs.readFileSync("public/js/online-offline-guard.js","utf8"),report=fs.readFileSync("public/js/reportes.js","utf8");assert.match(auth,/bcAutoSyncQueue\("open"\)/);assert.match(auth,/bcAutoSyncQueue\("reconnect"\)/);assert.match(guard,/bcAutoSyncQueue\(reason==="open"\?"open":"reconnect"\)/);assert.match(report,/bcAutoSyncQueue\("open"\)/);assert.match(source,/await bcAutoSyncQueue\("reconnect"\)/);assert.match(source,/await sincronizarCola\(\);/);});
