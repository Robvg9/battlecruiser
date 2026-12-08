"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const s=fs.readFileSync("public/js/offline.js","utf8");
test("offline queue uses crash-released Web Locks and atomic IndexedDB lease fallback",()=>{
 assert.match(s,/navigator\.locks\.request\(BC_SYNC_LOCK_NAME/);
 assert.match(s,/db\.transaction\(IDB_STORE,"readwrite"\)/);
 assert.match(s,/await recuperarOperacionesAtrapadasBajoBloqueo\(\)/);
 assert.doesNotMatch(s,/if \(localStorage\.getItem\('battlecruiser-sincronizando'\)\) return/);
});
test("exclusive Web Lock defers competing drains and ignores an abandoned legacy marker",async()=>{
 const start=s.indexOf("async function bcConBloqueoSincronizacion");
 const end=s.indexOf("async function recuperarOperacionesAtrapadas()",start);
 let busy=false,runs=0;
 const navigator={locks:{request:async(_name,_opts,fn)=>{if(busy)return fn(null);busy=true;try{return await fn({})}finally{busy=false}}}};
 const run=new Function("navigator","BC_SYNC_LOCK_NAME",s.slice(start,end)+";return bcConBloqueoSincronizacion;")(navigator,"qa");
 let finish;const first=run(async()=>{runs++;await new Promise(r=>finish=r)});
 await run(async()=>{runs++});assert.equal(runs,1);finish();await first;
 await run(async()=>{runs++});assert.equal(runs,2);
});

test("unavailable IndexedDB lease fails closed without unhandled rejection or executing work",async()=>{
 const start=s.indexOf("async function bcConBloqueoSincronizacion");
 const end=s.indexOf("async function recuperarOperacionesAtrapadas()",start);
 let runs=0;
 const fn=new Function("navigator","crypto","bcSyncLease","console",s.slice(start,end)+";return bcConBloqueoSincronizacion;")({}, {randomUUID:()=>"qa"}, async()=>{throw new Error("InvalidStateError")}, {warn:()=>{}});
 assert.equal(await fn(async()=>{runs++}),false);
 assert.equal(runs,0);
});

test("drain retries transient lock contention and stops if account changes",async()=>{
 const a=s.indexOf("async function procesarColaSincronizacion()"),b=s.indexOf("async function procesarColaBajoBloqueo(",a);
 let attempts=0,runs=0,uid="worker";
 const fn=new Function("window","navigator","usuarioIdParaCola","bcConBloqueoSincronizacion","procesarColaBajoBloqueo","setTimeout",s.slice(a,b)+";return procesarColaSincronizacion;")({}, {onLine:true},()=>uid,async work=>{attempts++;if(attempts===1)return false;return work()},()=>{runs++},resolve=>resolve());
 await fn();assert.equal(attempts,2);assert.equal(runs,1);
 attempts=0;runs=0;
 const stop=new Function("window","navigator","usuarioIdParaCola","bcConBloqueoSincronizacion","procesarColaBajoBloqueo","setTimeout",s.slice(a,b)+";return procesarColaSincronizacion;")({}, {onLine:true},()=>uid,async()=>{attempts++;uid="other";return false},()=>{runs++},resolve=>resolve());
 await stop();assert.equal(attempts,1);assert.equal(runs,0);
});
