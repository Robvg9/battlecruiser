"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const source=fs.readFileSync("public/js/offline-auth.js","utf8");
test("slow connection uses bounded retries after the first online event, never needs a cached password",async()=>{
 const start=source.indexOf("var bcReconnectPending="),end=source.indexOf("var logout=",start);
 const tasks=[];let calls=0;const window={__BC_OFFLINE_AUTH__:true};const navigator={onLine:true};
 const fn=new Function("window","navigator","bcOfflineReconnectOnce","setTimeout",source.slice(start,end)+";return scheduleOfflineReconnect;")(window,navigator,async()=>{calls++;if(calls===2){window.__BC_OFFLINE_AUTH__=false;return true;}return false},(f,ms)=>{tasks.push({f,ms});return tasks.length});
 fn(true);fn(false);assert.equal(tasks.length,1);
 await tasks.shift().f();assert.equal(calls,1);assert.equal(tasks.length,1);
 await tasks.shift().f();assert.equal(calls,2);assert.equal(tasks.length,0);
});
test("reconnect is triggered on real backend response, not only browser connectivity",()=>{
 assert.match(source,/addEventListener\("bc:backend-reconnected"/);
 assert.match(source,/__BC_BACKEND_PROBE__\?\.status==="online"/);
});
