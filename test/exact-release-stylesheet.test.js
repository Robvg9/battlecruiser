"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const {exactReleaseStylesheet}=require("../scripts/exact-release-stylesheet");
test("exact stylesheet uses the HTML link and the same SW key",()=>{
 const html='<link href="style.css?v=9.5.212" rel="stylesheet">',sw='["./style.css?v=9.5.212"]';
 assert.equal(exactReleaseStylesheet(html,sw,"9.5.212"),"style.css?v=9.5.212");
 assert.throws(()=>exactReleaseStylesheet(html.replace("212","210"),sw,"9.5.212"),/href/);
 assert.throws(()=>exactReleaseStylesheet(html,sw.replace("212","210"),"9.5.212"),/cache key/);
 assert.throws(()=>exactReleaseStylesheet(html+html,sw,"9.5.212"),/href/);
});
test("real release and all three verification paths use exact CSS",()=>{
 const read=f=>fs.readFileSync(f,"utf8");
 const v=read("public/app.js").match(/const VERSION="([^"]+)"/)[1];
 assert.equal(exactReleaseStylesheet(read("public/index.html"),read("public/service-worker.js"),v),"style.css?v="+v);
 for(const f of ["test/deploy-production-pwa.js","test/verify-production-version.js","test/live-offline-e2e.js"]){
  const s=read(f);assert.match(s,/exactReleaseStylesheet\(/);assert.doesNotMatch(s,/style\.css\?bc_deploy_ready=/);
 }
});
