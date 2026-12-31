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
  assert.match(deploy,/inputs\.request_android == true/);
  assert.doesNotMatch(deploy,/^  push:/m);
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


test("validation-only dispatch cannot activate production, and uses new trust identity",()=>{
  const root=path.join(__dirname,"..");
  const deploy=fs.readFileSync(path.join(root,".github/workflows/deploy-pwa.yml"),"utf8");
  const signer=fs.readFileSync(path.join(root,".github/workflows/android-signed-release.yml"),"utf8");
  assert.match(deploy,/validate_only:\s*\n[\s\S]*?default: true/);
  assert.match(deploy,/deploy:\s*\n\s*needs: android\s*\n\s*if:.*!\(github\.event_name == 'workflow_dispatch' && inputs\.validate_only\)/);
  assert.match(deploy,/test "\$READY" = true/);
  for(const workflow of [deploy,signer]){
    assert.match(workflow,/vars\.BC_RELEASE_CERT_SHA256/);
    assert.match(workflow,/vars\.BC_RELEASE_OTA_PUBLIC_KEY_DER_BASE64/);
  }
  assert.ok(signer.indexOf("unified-release.mjs create dist")<signer.indexOf("unified-release.mjs stage dist"));
  assert.ok(signer.indexOf("unified-release.mjs stage dist")<signer.indexOf("actions/upload-artifact@v4"));
});

test("encrypted OTA fixture signs only with the correct passphrase and public key",()=>{
  const {generateKeyPairSync,verify}=require("node:crypto");
  const {spawnSync}=require("node:child_process");
  const os=require("node:os");
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"bc-ota-fixture-"));
  try{
    const android=path.join(root,"android");
    const assets=path.join(android,"app/src/main/assets");
    fs.mkdirSync(assets,{recursive:true});
    fs.copyFileSync(path.join(__dirname,"../android/package-web-update.mjs"),path.join(android,"package-web-update.mjs"));
    fs.writeFileSync(path.join(assets,"app.js"),'const VERSION="9.5.221";');
    const {privateKey,publicKey}=generateKeyPairSync("rsa",{modulusLength:2048});
    const passphrase="isolated-test-fixture-only";
    const env={...process.env,GITHUB_SHA:sha,BC_WEB_UPDATE_PRIVATE_KEY_PEM:privateKey.export({type:"pkcs8",format:"pem",cipher:"aes-256-cbc",passphrase}),BC_WEB_UPDATE_PUBLIC_KEY_DER_BASE64:publicKey.export({type:"spki",format:"der"}).toString("base64")};
    const dest=path.join(root,"dist");
    const run=extra=>spawnSync(process.execPath,[path.join(android,"package-web-update.mjs"),dest],{env:{...env,...extra},encoding:"utf8"});
    assert.notEqual(run({BC_WEB_UPDATE_PRIVATE_KEY_PASSPHRASE:""}).status,0);
    assert.notEqual(run({BC_WEB_UPDATE_PRIVATE_KEY_PASSPHRASE:"incorrect-fixture"}).status,0);
    assert.notEqual(run({BC_WEB_UPDATE_PRIVATE_KEY_PASSPHRASE:passphrase,BC_WEB_UPDATE_PUBLIC_KEY_DER_BASE64:"AAAA"}).status,0);
    assert.equal(fs.existsSync(dest),false);
    const result=run({BC_WEB_UPDATE_PRIVATE_KEY_PASSPHRASE:passphrase});
    assert.equal(result.status,0,result.stderr);
    const manifest=JSON.parse(fs.readFileSync(path.join(dest,"latest.json"),"utf8"));
    const metadata=Buffer.from(manifest.metadata,"base64");
    assert.equal(verify("sha256",metadata,publicKey,Buffer.from(manifest.signature,"base64")),true);
    assert.equal(JSON.parse(metadata).source_sha,sha);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test("PWA route never builds Android and explicitly retains exact assets",()=>{const pwa=fs.readFileSync(path.join(__dirname,"../.github/workflows/deploy-pwa-only.yml"),"utf8");assert.match(pwa,/branches: \[main, .nexo-preflight\/\*\*.\]/);assert.match(pwa,/retain-android-release\.mjs stage/);assert.match(pwa,/retain-android-release\.mjs live/);assert.doesNotMatch(pwa,/android-signed-release\.yml|apksigner|gradlew|package-web-update\.mjs/);assert.match(pwa,/Preflight PWA and Cloudflare without deployment/);assert.match(pwa,/Deploy exact PWA only[\s\S]*?if: github\.ref == .refs\/heads\/main./);});
