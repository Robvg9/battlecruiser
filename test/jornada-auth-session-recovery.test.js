"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");

const read=file=>fs.readFileSync(path.join(__dirname,"..",file),"utf8");
const core=read("public/js/core.js");
const jornada=read("public/js/bc7-jornada-ui.js");
const offline=read("public/js/offline-auth.js");

test("auth request guard can reconcile a stored session without forcing refreshSession",async()=>{
 let storedSession=null,refreshCalls=0;
 const events=[];
 const client={
  auth:{
   onAuthStateChange(){return {data:{subscription:{unsubscribe(){}}}};},
   getSession:async()=>({data:{session:storedSession},error:null}),
   refreshSession:async()=>{refreshCalls++;throw new Error("refreshSession must not be called");}
  },
  rpc:async name=>({data:name,error:null}),
  from:()=>({select(){return this;},then(resolve){return Promise.resolve({data:[],error:null}).then(resolve);}})
 };
 const window={
  CustomEvent:function(type,init){this.type=type;this.detail=init&&init.detail;},
  setTimeout,
  dispatchEvent:event=>events.push(event)
 };
 const start=core.indexOf("function installBCAuthRequestGuard(");
 const marker="window.__BC_AUTH_REQUEST_GUARD__ = installBCAuthRequestGuard(client, window);";
 const end=core.indexOf(marker,start);
 assert.ok(start>=0&&end>start,"core guard must be extractable");
 vm.runInNewContext(core.slice(start,end+marker.length),{client,window,Promise});
 await new Promise(resolve=>setTimeout(resolve,5));
 const guard=window.__BC_AUTH_REQUEST_GUARD__;
 assert.equal(guard.getStatus(),"anonymous");
 storedSession={access_token:"fixture-access",refresh_token:"fixture-refresh",user:{id:"adriana"}};
 const reconciled=await guard.refreshFromSession();
 await new Promise(resolve=>setTimeout(resolve,5));
 assert.equal(reconciled.authenticated,true);
 assert.equal(guard.isAuthenticated(),true);
 assert.equal(reconciled.session.user.id,"adriana");
 assert.equal(refreshCalls,0,"session reconciliation must not force a refresh-token rotation");
 assert.ok(events.some(event=>event.detail&&event.detail.event==="SESSION_REVALIDATED"));
});

test("permission denied for the Jornada function is not misclassified as an expired session",()=>{
 const start=jornada.indexOf("function isPersonalJornadaAuthFailure(");
 const end=jornada.indexOf("  async function rpc(",start);
 assert.ok(start>=0&&end>start,"Jornada auth classifier must exist");
 const classifier=jornada.slice(start,end);
 assert.match(classifier,/BC_AUTH_REQUIRED/);
 assert.doesNotMatch(classifier,/permission denied for function/);
 assert.doesNotMatch(classifier,/message\.includes\('bc7_mis_jornadas_personal'\)/);
});

test("Jornada auth recovery re-reads the stored session and never forces refreshSession",()=>{
 const start=jornada.indexOf("function recoverJornadaSessionAfterAuthFailure()");
 const end=jornada.indexOf("function isPersonalJornadaAuthFailure",start);
 assert.ok(start>=0&&end>start,"Jornada recovery function must exist");
 const recovery=jornada.slice(start,end);
 assert.match(recovery,/refreshFromSession/);
 assert.match(recovery,/__BC_OFFLINE_AUTH__/);
 assert.match(recovery,/jornadaSessionRecoveryAt/);
 assert.doesNotMatch(recovery,/refreshSession/);
});

function offlineFixture({getSession, getUser}={}){
 let authListener=null;
 const status={textContent:""};
 const window={
  __BC_OFFLINE_AUTH__:true,
  __BC_OFFLINE_AUTH_USER_ID__:"adriana-fixture",
  __BC_OFFLINE_EXPLICIT_LOGOUT__:false,
  addEventListener(){},
  setTimeout,
  clearTimeout
 };
 const document={
  getElementById(){return null;},
  querySelector(){return status;},
  addEventListener(){}
 };
 const navigator={onLine:true};
 const client={auth:{
  onAuthStateChange(callback){authListener=callback;return {data:{subscription:{unsubscribe(){}}}};},
  getSession:getSession||async()=>({data:{session:null},error:null}),
  getUser:getUser||async()=>({data:{user:null},error:null})
 }};
 vm.runInNewContext(offline,{window,document,navigator,client,console:{warn(){}},Promise,Date,setTimeout,clearTimeout});
 return {window,status,emit(event,session){assert.equal(typeof authListener,"function");authListener(event,session);}};
}

test("unexpected SIGNED_OUT preserves locally verified identity and pending-work mode",()=>{
 const fixture=offlineFixture();
 fixture.emit("SIGNED_OUT",null);
 assert.equal(fixture.window.__BC_OFFLINE_AUTH__,true);
 assert.equal(fixture.window.__BC_OFFLINE_AUTH_USER_ID__,"adriana-fixture");
 assert.match(fixture.status.textContent,/acceso local.*cola siguen conservados/i);
});

test("explicit user logout is still allowed to clear offline identity",()=>{
 const fixture=offlineFixture();
 fixture.window.__BC_OFFLINE_EXPLICIT_LOGOUT__=true;
 fixture.emit("SIGNED_OUT",null);
 assert.equal(fixture.window.__BC_OFFLINE_AUTH__,false);
 assert.equal(fixture.window.__BC_OFFLINE_AUTH_USER_ID__,null);
});

test("a transient network failure during reconnect does not send the user to login",async()=>{
 const fixture=offlineFixture({
  getSession:async()=>{throw new TypeError("Failed to fetch");}
 });
 let loginShown=0;
 fixture.window.bcOfflineShowOnlineLogin=()=>{loginShown++;};
 const result=await fixture.window.bcOfflineTryReconnect(true);
 assert.equal(result,false);
 assert.equal(loginShown,0);
 assert.equal(fixture.window.__BC_OFFLINE_AUTH__,true);
 assert.equal(fixture.window.__BC_OFFLINE_AUTH_USER_ID__,"adriana-fixture");
 assert.match(fixture.status.textContent,/acceso local.*operaciones pendientes se conservan/i);
});
