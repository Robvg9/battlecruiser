"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const {JSDOM}=require("jsdom");
const guard=fs.readFileSync(path.join(__dirname,"../public/js/online-offline-guard.js"),"utf8");
test("connectivity guard does not call Supabase Auth while login is active",async()=>{
 const dom=new JSDOM("<!doctype html><html><body><form id='login-form'></form><main id='app-shell'></main></body></html>",{url:"https://battlecruiser.test/",runScripts:"outside-only",pretendToBeVisual:true}),w=dom.window;
 const scheduled=[];let authCalls=0;Object.defineProperty(w.navigator,"onLine",{configurable:true,value:true});
 w.client={auth:{getUser:async()=>{authCalls++;return{data:{user:{id:"user-1"}},error:null}}}};w.marcarConectividadReal=()=>{};
 w.setTimeout=callback=>{scheduled.push(callback);return scheduled.length};w.setInterval=()=>1;w.clearTimeout=()=>{};
 const flush=()=>{while(scheduled.length)scheduled.shift()()},microtasks=async()=>{for(let i=0;i<6;i++)await Promise.resolve()};
 w.eval(guard);flush();await microtasks();assert.equal(authCalls,0,"login boot must not issue /auth/v1/user");
 w.dispatchEvent(new w.Event("online"));flush();await microtasks();assert.equal(authCalls,0,"online recovery before login must not poll Auth");
 w.document.getElementById("app-shell").classList.add("visible");w.dispatchEvent(new w.Event("online"));flush();await microtasks();
 assert.equal(authCalls,1,"connectivity checks resume when authenticated app shell is visible");dom.window.close();
});

test("canonical watchdog prevents legacy Auth polling and duplicate recovery listeners",async()=>{
 const dom=new JSDOM("<main id='app-shell' class='visible'></main>",{url:"https://battlecruiser.test/",runScripts:"outside-only"}),w=dom.window;
 let auth=0,intervals=0,timeouts=0,marks=0;
 w.__BC_CONNECTIVITY_WATCHDOG_INSTALLED__=true;w.client={auth:{getUser:async()=>{auth++;return{error:null}}}};
 w.setInterval=()=>{intervals++;return 1};w.setTimeout=()=>{timeouts++;return 1};w.marcarConectividadReal=()=>marks++;
 w.eval(guard);w.dispatchEvent(new w.Event("online"));w.dispatchEvent(new w.Event("offline"));w.document.dispatchEvent(new w.Event("visibilitychange"));
 await Promise.resolve();
 assert.deepEqual([auth,intervals,timeouts,marks],[0,0,0,0]);
 assert.equal(w.esErrorDeRed(new Error("Permission denied")),false);
 assert.equal(w.esErrorDeRed(new Error("Failed to fetch")),true);
 dom.window.close();
});
test("fallback does not classify business errors as network errors or recurse",()=>{
 const dom=new JSDOM("<main id='app-shell'></main>",{url:"https://battlecruiser.test/",runScripts:"outside-only"}),w=dom.window;
 w.setInterval=()=>1;w.setTimeout=()=>1;
 w.eval(guard);assert.equal(w.esErrorDeRed(new Error("Invalid business operation")),false);assert.equal(w.esErrorDeRed(new Error("connection refused")),true);
 dom.window.close();
});
