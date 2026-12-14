"use strict";
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const source=fs.readFileSync(path.join(__dirname,"../public/js/aprobaciones-admin.js"),"utf8");
const begin=source.indexOf("// Periodic reads are useful"),end=source.indexOf("window.refrescarAprobacionesAdmin=load;",begin);
assert.ok(begin>=0&&end>begin);
const timers=[],listeners={},holds=[];
let loads=0,forms=0,hold=false;
const win={},doc={visibilityState:"visible",addEventListener(k,f){listeners[k]=f}};
const start=new Function("document","window","hasLiveSession","ensurePanel","ensureForms","load","setInterval",source.slice(begin,end)+"\nreturn start;")(
  doc,win,async()=>true,()=>{},
  async()=>{forms++;if(hold)await new Promise(r=>holds.push(r))},
  async()=>{loads++;if(hold)await new Promise(r=>holds.push(r))},
  fn=>{timers.push(fn);return timers.length}
);
(async()=>{
  await start();assert.equal(loads,1);assert.equal(forms,1);
  doc.visibilityState="hidden";
  for(let i=0;i<10;i++)await timers[0]();
  assert.equal(loads,1,"no hidden periodic loads");assert.equal(forms,1);
  doc.visibilityState="visible";hold=true;listeners.visibilitychange();
  const p1=timers[0](),p2=timers[0]();
  assert.equal(p1,p2,"automatic refresh is single-flight");
  assert.equal(loads,2);assert.equal(forms,2);
  hold=false;for(const resolve of holds.splice(0))resolve();await p1;
  await timers[0]();assert.equal(loads,3);assert.equal(forms,3);
  console.log("PERF_APPROVALS_VISIBLE_POLL_PASS");
})().catch(e=>{console.error(e);process.exitCode=1});
