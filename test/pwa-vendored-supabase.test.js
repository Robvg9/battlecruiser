"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const root=path.join(__dirname,"..");
const read=p=>fs.readFileSync(path.join(root,p),"utf8");
const html=read("public/index.html");
const worker=read("public/service-worker.js");
const android=read("android/prepare-assets.mjs");
const vendor=read("scripts/vendor-supabase.js");
const pkg=JSON.parse(read("package.json"));

test("Supabase Auth UMD is pinned, checksum-verified and served from the app origin",()=>{
  assert.ok(vendor.includes("@supabase/supabase-js@2.117.3/dist/umd/supabase.js"));
  assert.ok(vendor.includes("A15041936805CE4CF32348981685EA534C8B7D12AD7586B6F10C353F4315C5B7"));
  assert.ok(vendor.includes('createHash("sha256")'));
  assert.ok(html.includes('<script src="vendor/supabase.js?v=2.117.3"></script>'));
  assert.ok(!html.includes("cdn.jsdelivr.net/npm/@supabase/supabase-js"));
  assert.ok(worker.includes('"./vendor/supabase.js?v=2.117.3"'));
  assert.ok(worker.includes("var BC_OFFLINE_EXTERNAL = [];"));
  assert.ok(!worker.includes("cdn.jsdelivr.net/npm/@supabase/supabase-js"));
});

test("test, deploy and Android packaging prepare the same verified SDK",()=>{
  assert.equal(pkg.scripts.pretest,"node scripts/vendor-supabase.js");
  assert.ok(android.includes("scripts/vendor-supabase.js"));
  assert.ok(android.includes("expectedSdkSha256"));
});
