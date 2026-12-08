"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {createHash}=require("node:crypto");
const modulePromise=import("../android/unified-release.mjs");
const sha="a".repeat(40),version="9.5.213";
const id={version,source_sha:sha};
const bytes=Buffer.from("fixture");
const hash=createHash("sha256").update(bytes).digest("hex");
function fixture(){return {...id,application_id:"dev.robvg9.battlecruiser",certificate_sha256:"b".repeat(64),apk:{file:"BattleCruiser-"+version+"-"+sha+".apk",bytes:bytes.length,sha256:hash},ota:{file:"web-"+hash+".json.gz",bytes:bytes.length,sha256:hash},ota_metadata:{file:"latest.json",bytes:bytes.length,sha256:hash}};}
test("unified release requires matching PWA, SW and exact commit",async()=>{
  const {releaseIdentity}=await modulePromise;
  assert.deepEqual(releaseIdentity('const VERSION="9.5.213"','var BC_SW_VERSION = "9.5.213"',sha),id);
  assert.throws(()=>releaseIdentity('const VERSION="9.5.213"','var BC_SW_VERSION = "9.5.209"',sha));
  assert.throws(()=>releaseIdentity('const VERSION="9.5.213"','var BC_SW_VERSION = "9.5.213"',"main"));
});
test("manifest rejects stale release, wrong source, package or certificate",async()=>{
  const {validateManifest}=await modulePromise;
  assert.deepEqual(validateManifest(fixture(),id),fixture());
  for(const patch of [{version:"9.5.209"},{source_sha:"c".repeat(40)},{application_id:"dev.robvg9.battlecruiser.qa"},{certificate_sha256:"invalid"}]){
    assert.throws(()=>validateManifest({...fixture(),...patch},id));
  }
});
test("manifest requires all three Android assets and safe immutable filenames",async()=>{
  const {validateManifest}=await modulePromise;
  for(const patch of [{apk:null},{ota:null},{ota_metadata:null},{apk:{...fixture().apk,file:"../unsigned.apk"}},{ota:{...fixture().ota,file:"../latest.gz"}},{ota_metadata:{...fixture().ota_metadata,file:"other.json"}},{apk:{...fixture().apk,bytes:25*1024*1024}},{ota:{...fixture().ota,bytes:0}}]){
    assert.throws(()=>validateManifest({...fixture(),...patch},id));
  }
});
test("binary verification rejects modified or truncated assets",async()=>{
  const {assertBytes}=await modulePromise;
  assert.doesNotThrow(()=>assertBytes(bytes,fixture().apk));
  assert.throws(()=>assertBytes(Buffer.from("Fixture"),fixture().apk));
  assert.throws(()=>assertBytes(Buffer.from("fix"),fixture().apk));
});
test("production workflow cannot publish before same-run signing and staging",()=>{
  const root=path.join(__dirname,"..");
  const deploy=fs.readFileSync(path.join(root,".github/workflows/deploy-pwa.yml"),"utf8");
  const sign=fs.readFileSync(path.join(root,".github/workflows/android-signed-release.yml"),"utf8");
  assert.match(deploy,/BC_UNIFIED_RELEASE_READY/);
  assert.match(deploy,/android:\s*\n\s*needs: preflight/);
  assert.match(deploy,/deploy:\s*\n\s*needs: android/);
  assert.ok(deploy.indexOf("unified-release.mjs stage")<deploy.indexOf("test/deploy-production-pwa.js"));
  assert.ok(deploy.indexOf("test/deploy-production-pwa.js")<deploy.indexOf("unified-release.mjs live"));
  assert.doesNotMatch(deploy,/--retained|BC_ANDROID_OTA_SIGNED_REF/);
  assert.match(sign,/workflow_call:/);
  assert.doesNotMatch(sign,/workflow_dispatch:/);
  assert.match(sign,/environment: android-release/);
  assert.match(sign,/apksigner" verify/);
  assert.match(sign,/node android\/verify-web-update\.mjs dist\/android-updates/);
});
