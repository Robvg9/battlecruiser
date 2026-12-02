"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {JSDOM}=require("jsdom");
const guard=fs.readFileSync(path.join(__dirname,"../public/js/online-offline-guard.js"),"utf8");

test("connectivity guard delegates to the shared health probe without clearing or duplicating sync state",async()=>{
 const dom=new JSDOM("<!doctype html><html><body><form id='login-form'></form><main id='app-shell'></main></body></html>",{url:"https://battlecruiser.test/",runScripts:"outside-only",pretendToBeVisual:true});
 const w=dom.window,scheduled=[];
 let authCalls=0,probeCalls=0,syncCalls=0,nullMarks=0;
 Object.defineProperty(w.navigator,"onLine",{configurable:true,value:true});
 w.client={auth:{getUser:async()=>{authCalls++;return{data:{user:{id:"user-1"}},error:null}}}};
 w.sondearBackend=async()=>{probeCalls++;return true;};
 w.sincronizarCola=async()=>{syncCalls++;};
 w.usuarioIdParaCola=()=>"user-1";
 w.marcarConectividadReal=state=>{if(state===null)nullMarks++;};
 w.setTimeout=callback=>{scheduled.push(callback);return scheduled.length;};
 w.setInterval=()=>1;w.clearTimeout=()=>{};
 const flush=()=>{while(scheduled.length)scheduled.shift()();};
 const microtasks=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};

 w.eval(guard);
 flush();await microtasks();
 assert.equal(probeCalls,0,"the login screen must not trigger a backend probe");
 w.dispatchEvent(new w.Event("online"));flush();await microtasks();
 assert.equal(probeCalls,0,"online recovery while login is visible must not probe Auth");

 w.document.getElementById("app-shell").classList.add("visible");
 w.dispatchEvent(new w.Event("online"));flush();await microtasks();
 assert.equal(probeCalls,1,"authenticated resume must use the shared backend health probe");
 assert.equal(authCalls,0,"the guard must not start a separate /auth/v1/user request");
 assert.equal(syncCalls,0,"queue recovery belongs to the canonical backend-reconnected event");
 assert.equal(nullMarks,0,"online event must not clear the last confirmed connectivity state");
 dom.window.close();
});
