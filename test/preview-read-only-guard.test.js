"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const read=file=>fs.readFileSync(path.join(__dirname,"..",file),"utf8");
const BRANCH="https://fix-jornada-mobile-ux-polish-20261128-battlecruiser.robvg9.workers.dev";
const COMMIT_PREVIEW="https://fe193bc1-battlecruiser.robvg9.workers.dev";
const LIVE="https://battlecruiser.robvg9.workers.dev";
const SUPABASE="https://papxnkkjtkxsitcsvcme.supabase.co";
function bootGuard(origin){
  const calls=[];
  const document={readyState:"loading",getElementById:()=>null,addEventListener:()=>{}};
  const window={location:{origin},fetch:async(input,init)=>{calls.push({url:String(input),init:init||{}});return new Response("allowed",{status:200});},addEventListener:()=>{}};
  vm.runInNewContext(read("public/js/preview-guard.js"),{window,document,URL,Set,Response,Promise,console},{filename:"preview-guard.js"});
  return {window,calls};
}
test("the current branch preview installs its read-only boundary before Supabase starts",()=>{
  const html=read("public/index.html"),sw=read("public/service-worker.js"),guard=read("public/js/preview-guard.js");
  assert.ok(html.indexOf("js/preview-guard.js?v=1.5")<html.indexOf("vendor/supabase.js?v=2.117.3"));
  assert.match(sw, /\.\/js\/preview-guard\.js\?v=1\.4/);
  assert.match(guard,/PREVIEW_HOST_PATTERN/);
  assert.match(guard,/__BC_PREVIEW_READ_ONLY__ = true/);
  assert.match(guard,/__BC_PREVIEW_GUARD_VERSION__ = "1.5"/);
  assert.match(guard,/"bc_actor_is_admin"/);
  assert.match(guard,/"tiene_permiso"/);
  assert.match(guard,/PREVIEW · consulta de datos LIVE/);
});
test("preview permits Auth and explicitly read-only RPCs but blocks mutations",async()=>{
  const h=bootGuard(BRANCH);
  assert.equal(h.window.__BC_PREVIEW_READ_ONLY__,true);
  const auth=await h.window.fetch(SUPABASE+"/auth/v1/token?grant_type=password",{method:"POST"});
  assert.equal(auth.status,200);
  const read=await h.window.fetch(SUPABASE+"/rest/v1/rpc/perfil_usuario_actual",{method:"POST"});
  assert.equal(read.status,200);
  const adminCheck=await h.window.fetch(SUPABASE+"/rest/v1/rpc/bc_actor_is_admin",{method:"POST"});
  assert.equal(adminCheck.status,200);
  const permissionCheck=await h.window.fetch(SUPABASE+"/rest/v1/rpc/tiene_permiso",{method:"POST"});
  assert.equal(permissionCheck.status,200);
  const mutation=await h.window.fetch(SUPABASE+"/rest/v1/rpc/registrar_compra_multiple",{method:"POST"});
  assert.equal(mutation.status,403);
  assert.equal((await mutation.json()).code,"BC_PREVIEW_READ_ONLY");
  const tableWrite=await h.window.fetch(SUPABASE+"/rest/v1/stock",{method:"PATCH"});
  assert.equal(tableWrite.status,403);
  assert.equal(h.calls.length,4);
});
test("immutable commit previews also enforce read-only Supabase access",async()=>{
  const h=bootGuard(COMMIT_PREVIEW);
  assert.equal(h.window.__BC_PREVIEW_READ_ONLY__,true);
  const write=await h.window.fetch(SUPABASE+"/rest/v1/rpc/registrar_compra_multiple",{method:"POST"});
  assert.equal(write.status,403);
  assert.equal((await write.json()).code,"BC_PREVIEW_READ_ONLY");
  assert.equal(h.calls.length,0);
});
test("branch and commit previews use the same-origin auth proxy; LIVE does not",async()=>{
  const auth=read("public/js/auth.js"),worker=read("preview-worker.mjs"),config=read("wrangler.jsonc");
  assert.match(auth,/PREVIEW_HOST_PATTERN/);
  assert.match(worker,/PREVIEW_HOST_PATTERN/);
  const workerFirst=JSON.parse(config).assets.run_worker_first;
  for(const route of ["/","/index.html","/app.js","/service-worker.js","/style.css","/js/preview-guard.js","/vendor/supabase.js","/js/core.js","/js/auth.js","/js/offline.js","/js/network-core.js","/js/loading-guard.js","/__bc_preview/*"])assert.ok(workerFirst.includes(route),"missing Worker-first route "+route);
  const previewWorker=(await import("../preview-worker.mjs")).default;
  const env={ASSETS:{fetch:async()=>new Response("ASSETS")}};
  for(const origin of [BRANCH,COMMIT_PREVIEW]){
    const response=await previewWorker.fetch(new Request(origin+"/__bc_preview/functions/v1/bc-username-login",{method:"OPTIONS",headers:{Origin:origin}}),env);
    assert.equal(response.status,204,"preflight must be handled on "+origin);
    assert.equal(response.headers.get("Access-Control-Allow-Origin"),origin);
  }
  const live=await previewWorker.fetch(new Request(LIVE+"/__bc_preview/functions/v1/bc-username-login",{method:"OPTIONS",headers:{Origin:LIVE}}),env);
  assert.equal(await live.text(),"ASSETS","production must not enter the preview proxy");
});
test("LIVE origin does not activate the preview write guard",async()=>{
  const h=bootGuard(LIVE);
  assert.equal(h.window.__BC_PREVIEW_READ_ONLY__,undefined);
  const result=await h.window.fetch(SUPABASE+"/rest/v1/rpc/registrar_compra_multiple",{method:"POST"});
  assert.equal(result.status,200);
  assert.equal(h.calls.length,1);
});
