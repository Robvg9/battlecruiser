"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path"),vm=require("node:vm");
const read=name=>fs.readFileSync(path.join(__dirname,"../public/js",name),"utf8");
const perms=read("usuarios-permisos.js"),offline=read("offline-auth.js");
const uid="qa-user",session={user:{id:uid}};
const snapshot={userId:uid,usuario:{id:uid,nombre:"QA",activo:true,rol:"Dependienta"},efectivos:{ventas:{crear:true}},exitosa:true};
function contextFixture(profile,permissions,online=true){
 const calls=[];
 const context=vm.createContext({
  console:{warn(){},info(){}},setTimeout,clearTimeout,navigator:{onLine:online},
  document:{getElementById:()=>null,querySelectorAll:()=>[]},
  window:{bcOfflineLoadContext:async()=>snapshot,bcOfflineInvalidateContext:async id=>calls.push(["invalidate",id]),bcOfflineSaveContext:async snap=>calls.push(["save",JSON.parse(JSON.stringify(snap))]),dispatchEvent(){}},
  _usuarioActual:{...snapshot.usuario},_usuarioActualId:uid,_permisosEfectivos:{ventas:{crear:true}},_permisosCargaExitosa:true,_permisosCargaFallidaRed:false,_cargandoUsuario:false,
  client:{rpc:async name=>name==="perfil_usuario_actual"?profile:permissions,auth:{signOut:async options=>calls.push(["signout",options.scope])}},
  showLogin:()=>calls.push(["login"])
 });
 vm.runInContext(perms,context);
 return {context,calls};
}
test("explicit server denial overrides stale offline authorization and a simultaneous network failure",async()=>{
 const {context,calls}=contextFixture({error:{message:"Failed to fetch"}},{error:{code:"42501",message:"Cuenta inactiva o archivada"}},false);
 assert.equal(await context.cargarContextoUsuario(session),false);
 assert.equal(context.tienePermiso("ventas","crear"),false);
 assert.equal(context._bcPermisosSnapshot,null);
 assert.deepEqual(calls,[["invalidate",uid],["login"],["signout","local"]]);
 assert.equal(context.window.__BC_OFFLINE_EXPLICIT_LOGOUT__,true);
});
test("a confirmed inactive profile clears prior permissions even if the permission response is successful",async()=>{
 const {context,calls}=contextFixture({data:{id:uid,activo:false}},{data:[{seccion:"ventas",accion:"crear",permitido:true}]});
 assert.equal(await context.cargarContextoUsuario(session),false);
 assert.equal(context.tienePermiso("ventas","crear"),false);
 assert.deepEqual(calls,[["invalidate",uid],["login"],["signout","local"]]);
});
test("ordinary network failure can preserve the local snapshot but is not online authorization",async()=>{
 const {context,calls}=contextFixture({error:{message:"Failed to fetch"}},{error:{message:"Failed to fetch"}},false);
 assert.equal(await context.cargarContextoUsuario(session),false);
 assert.equal(context.tienePermiso("ventas","crear"),true);
 assert.equal(calls.length,0);
});
test("fresh zero permissions replace rather than retain the previous authorized snapshot",async()=>{
 const {context,calls}=contextFixture({data:{id:uid,activo:true,nombre:"QA"}},{data:[]});
 assert.equal(await context.cargarContextoUsuario(session),true);
 assert.equal(context.tienePermiso("ventas","crear"),false);
 assert.equal(calls[0][0],"save");assert.deepEqual(calls[0][1].efectivos,{});
});
function reconnectFixture(result,authError){
 const calls=[],window={__BC_OFFLINE_AUTH__:true,__BC_OFFLINE_AUTH_USER_ID__:uid,bcAutoSyncQueue:async()=>calls.push("autosync"),bcOfflineShowOnlineLogin:()=>calls.push("login")};
 const ctx={window,navigator:{onLine:true},client:{auth:{getSession:async()=>({data:{session}}),getUser:async()=>authError?{error:authError}:{data:{user:session.user}}}},cargarContextoUsuario:async()=>{assert.equal(window.__BC_OFFLINE_AUTH__,true);calls.push("context");return result;},bcEsDenegacionContexto:v=>!!v?.error?.status,bcInvalidarContextoRevocado:id=>{calls.push("revoked:"+id);window.__BC_OFFLINE_AUTH__=false;return false;},removeBanner:()=>calls.push("banner removed"),bannerMsg(){},sincronizarCola:async()=>calls.push("sync"),console:{warn(){}}};
 const start=offline.indexOf("async function bcOfflineReconnectOnce"),end=offline.indexOf("var bcReconnectPending",start);
 const run=vm.runInNewContext(offline.slice(start,end)+";bcOfflineReconnectOnce",ctx);
 return {run,calls,window};
}
test("Auth getUser alone cannot drain a cached queue; fresh context must explicitly pass",async()=>{
 const x=reconnectFixture(false);assert.equal(await x.run(true),false);assert.deepEqual(x.calls,["context"]);assert.equal(x.window.__BC_OFFLINE_AUTH__,true);
 const y=reconnectFixture(true);assert.equal(await y.run(true),true);assert.deepEqual(y.calls,["context","banner removed","sync"]);assert.equal(y.window.__BC_OFFLINE_AUTH__,false);
 const z=reconnectFixture(true,{status:403});assert.equal(await z.run(false),false);assert.deepEqual(z.calls,["revoked:"+uid]);
});
test("persistent revocation marker blocks cached access until a fresh verified save; never deletes queued operations",async()=>{
 const disk=new Map([["__bc_offline_context_v1::"+uid,{...snapshot,updatedAt:new Date().toISOString()}],["pending-queue",{id:"qa-op"}],["last",{userId:uid,username:"qa"}]]);
 const storage=new Map(),removed=[];
 const win={};
 const ctx={window:win,LAST:"last",norm:String,fresh:()=>true,read:async k=>disk.get(k),write:async(k,v)=>disk.set(k,v),remove:async k=>{removed.push(k);disk.delete(k);},localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},console:{warn(){}}};
 const start=offline.indexOf("var revokedEpoch="),end=offline.indexOf("window.bcOfflineRememberCredentials",start);
 vm.runInNewContext(offline.slice(start,end),ctx);
 assert.ok(await win.bcOfflineLoadContext(uid));
 await win.bcOfflineInvalidateContext(uid);
 assert.equal(await win.bcOfflineLoadContext(uid),null);
 assert.ok(disk.has("pending-queue"));assert.ok(!removed.includes("pending-queue"));
 assert.equal(await win.bcOfflineSaveContext(snapshot),true);
 assert.ok(await win.bcOfflineLoadContext(uid));
});
