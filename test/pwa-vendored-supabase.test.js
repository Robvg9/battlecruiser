"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const root=path.join(__dirname,".."),read=p=>fs.readFileSync(path.join(root,p),"utf8");
const html=read("public/index.html"),worker=read("public/service-worker.js"),auth=read("public/js/auth.js");
const android=read("android/prepare-assets.mjs"),vendor=read("scripts/vendor-supabase.js"),pkg=JSON.parse(read("package.json"));
test("Supabase runtime is generated from a pinned, checksum-verified UMD bundle",()=>{
 assert.ok(vendor.includes("@supabase/supabase-js@2.117.3/dist/umd/supabase.js"));
 assert.ok(vendor.includes("A15041936805CE4CF32348981685EA534C8B7D12AD7586B6F10C353F4315C5B7"));assert.ok(vendor.includes('createHash("sha256")'));
 assert.ok(html.includes('<script src="vendor/supabase.js?v=2.117.3"></script>'));
 assert.ok(!html.includes("cdn.jsdelivr.net/npm/@supabase/supabase-js"));
 assert.ok(worker.includes('"./vendor/supabase.js?v=2.117.3"'));
 assert.ok(worker.includes("var BC_OFFLINE_EXTERNAL = [];"));
});
test("test and Android packaging paths generate the local SDK",()=>{
 assert.equal(pkg.scripts.pretest,"node scripts/vendor-supabase.js");
 assert.ok(android.includes("scripts/vendor-supabase.js"));assert.ok(android.includes("expectedSdkSha256"));
 assert.ok(!android.includes("cdn.jsdelivr.net/npm/@supabase"));
});
test("stalled boot exposes recovery without clearing local data or logging out",()=>{
 assert.ok(html.includes('id="bc-boot-failed"'));assert.ok(html.includes('id="bc-boot-retry"'));
 assert.ok(html.includes("window.location.reload()"));
 assert.ok(html.includes("datos locales y operaciones pendientes no se han borrado"));
 assert.ok(auth.includes('classList.remove("bc-auth-booting", "bc-boot-failed")'));
 assert.ok(!html.includes("localStorage.clear()"));assert.ok(!html.includes("indexedDB.deleteDatabase"));
 assert.ok(!worker.includes("caches.delete("));
});
