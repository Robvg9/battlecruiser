import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {fileURLToPath} from "node:url";
import {execFileSync} from "node:child_process";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const maxAsset=24*1024*1024;
const digest=b=>createHash("sha256").update(b).digest("hex");
const readJson=p=>JSON.parse(fs.readFileSync(p,"utf8"));
export function releaseIdentity(app,sw,sha){
  const version=String(app).match(/const VERSION="([0-9]+\.[0-9]+\.[0-9]+)"/)?.[1];
  if(!version||String(sw).match(/BC_SW_VERSION\s*=\s*"([^"]+)"/)?.[1]!==version||! /^[0-9a-f]{40}$/.test(sha||""))throw Error("Invalid release identity");
  return {version,source_sha:sha};
}
export function validateManifest(m,identity){
  if(!m||m.version!==identity.version||m.source_sha!==identity.source_sha||m.application_id!=="dev.robvg9.battlecruiser")throw Error("Release identity mismatch");
  const expected="BattleCruiser-"+identity.version+"-"+identity.source_sha+".apk";
  if(m.apk?.file!==expected||! /^[0-9a-f]{64}$/.test(m.certificate_sha256||""))throw Error("Invalid APK identity");
  if(!/^web-[0-9a-f]{64}\.json\.gz$/.test(m.ota?.file||""))throw Error("Invalid OTA filename");
  for(const e of [m.apk,m.ota,m.ota_metadata]){
    if(!e||!Number.isSafeInteger(e.bytes)||e.bytes<=0||e.bytes>maxAsset||! /^[0-9a-f]{64}$/.test(e.sha256||""))throw Error("Invalid release asset descriptor");
  }
  if(m.ota_metadata.file!=="latest.json"||m.ota.file!=="web-"+m.ota.sha256+".json.gz")throw Error("Invalid OTA descriptor");
  return m;
}
export function assertBytes(bytes,descriptor){
  if(bytes.length!==descriptor.bytes||digest(bytes)!==descriptor.sha256)throw Error("Asset integrity mismatch");
}
function descriptor(file,bytes){return {file,bytes:bytes.length,sha256:digest(bytes)};}
function identity(){
  const sha=String(process.env.GITHUB_SHA||"");
  if(execFileSync("git",["rev-parse","HEAD"],{cwd:root,encoding:"utf8"}).trim()!==sha)throw Error("Wrong checked out source");
  return releaseIdentity(fs.readFileSync(path.join(root,"public/app.js"),"utf8"),fs.readFileSync(path.join(root,"public/service-worker.js"),"utf8"),sha);
}
function verifyOta(dir){execFileSync(process.execPath,[path.join(root,"android/verify-web-update.mjs"),dir],{cwd:root,stdio:"inherit"});}
function checkedCertificate(){
  const v=String(process.env.BC_ANDROID_CERT_SHA256||"").replaceAll(":","").toLowerCase();
  if(!/^[0-9a-f]{64}$/.test(v))throw Error("Missing expected permanent APK certificate");
  return v;
}
function inputs(dir,m){
  return [[path.join(dir,"BattleCruiser-release.apk"),m.apk],[path.join(dir,"android-updates",m.ota.file),m.ota],[path.join(dir,"android-updates/latest.json"),m.ota_metadata]];
}
function create(dir,id){
  const otaDir=path.join(dir,"android-updates");
  verifyOta(otaDir);
  const raw=fs.readFileSync(path.join(otaDir,"latest.json"));
  const meta=JSON.parse(Buffer.from(JSON.parse(raw).metadata,"base64"));
  if(meta.version!==id.version||meta.source_sha!==id.source_sha||!/^web-[0-9a-f]{64}\.json\.gz$/.test(meta.file))throw Error("Stale or invalid OTA");
  const apk=fs.readFileSync(path.join(dir,"BattleCruiser-release.apk"));
  const packed=fs.readFileSync(path.join(otaDir,meta.file));
  const m=validateManifest({...id,application_id:"dev.robvg9.battlecruiser",certificate_sha256:checkedCertificate(),apk:descriptor("BattleCruiser-"+id.version+"-"+id.source_sha+".apk",apk),ota:descriptor(meta.file,packed),ota_metadata:descriptor("latest.json",raw)},id);
  fs.writeFileSync(path.join(dir,"release.json"),JSON.stringify(m,null,2)+"\n");
}
function stage(dir,id){
  const m=validateManifest(readJson(path.join(dir,"release.json")),id);
  if(m.certificate_sha256!==checkedCertificate())throw Error("Wrong permanent certificate");
  verifyOta(path.join(dir,"android-updates"));
  const signed=JSON.parse(Buffer.from(readJson(path.join(dir,"android-updates/latest.json")).metadata,"base64"));
  if(signed.source_sha!==id.source_sha||signed.version!==id.version||signed.file!==m.ota.file||signed.sha256!==m.ota.sha256||signed.bytes!==m.ota.bytes)throw Error("Manifest does not describe the signed OTA");
  for(const [p,d] of inputs(dir,m))assertBytes(fs.readFileSync(p),d);
  const otaDir=path.join(root,"public/android-updates"),apkDir=path.join(root,"public/android-release");
  // Only generated deployment staging directories in the ephemeral checkout.
  for(const p of [otaDir,apkDir]){fs.rmSync(p,{recursive:true,force:true});fs.mkdirSync(p,{recursive:true});}
  fs.copyFileSync(path.join(dir,"BattleCruiser-release.apk"),path.join(apkDir,m.apk.file));
  fs.copyFileSync(path.join(dir,"release.json"),path.join(apkDir,"latest.json"));
  for(const d of [m.ota,m.ota_metadata])fs.copyFileSync(path.join(dir,"android-updates",d.file),path.join(otaDir,d.file));
  verifyOta(otaDir);
}
async function live(id){
  const base=path.join(root,"public/android-release");
  const raw=fs.readFileSync(path.join(base,"latest.json"));
  const m=validateManifest(JSON.parse(raw),id);
  const deployment=readJson(path.join(root,"test-results/release/deployment.json"));
  if(deployment.source_sha!==id.source_sha)throw Error("Wrong LIVE release");
  const exact=new URL(deployment.worker_version_url),stable=new URL("https://battlecruiser.robvg9.workers.dev");
  if(exact.protocol!=="https:"||!exact.hostname.endsWith(".workers.dev"))throw Error("Unexpected Worker");
  for(const target of [exact,stable]){
    for(const [url,expected] of [["/android-release/latest.json",descriptor("latest.json",raw)],["/android-release/"+m.apk.file,m.apk],["/android-updates/latest.json",m.ota_metadata],["/android-updates/"+m.ota.file,m.ota]]){
      let ok=false;
      for(let attempt=0;attempt<8&&!ok;attempt++){
        try{const r=await fetch(new URL(url,target),{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(30000)});if(r.ok){assertBytes(Buffer.from(await r.arrayBuffer()),expected);ok=true;}}catch{}
        if(!ok&&attempt<7)await new Promise(resolve=>setTimeout(resolve,3000));
      }
      if(!ok)throw Error("LIVE release asset mismatch "+target.host+url);
    }
  }
  for(const target of [exact,stable]){
    let ok=false;
    for(let attempt=0;attempt<8&&!ok;attempt++){
      try{
        const [app,res]=await Promise.all([fetch(new URL("/app.js",target),{cache:"no-store",signal:AbortSignal.timeout(30000)}),fetch(new URL("/release-"+id.source_sha+".json",target),{cache:"no-store",signal:AbortSignal.timeout(30000)})]);
        if(app.ok&&res.ok){
          const manifest=await res.json(),version=(await app.text()).match(/const VERSION="([0-9.]+)"/)?.[1];
          const entries=[["android-release/"+m.apk.file,m.apk],["android-updates/"+m.ota.file,m.ota],["android-updates/latest.json",m.ota_metadata],["android-release/latest.json",descriptor("latest.json",raw)]];
          ok=version===id.version&&manifest.source_sha===id.source_sha&&manifest.app_version===id.version&&entries.every(([p,d])=>manifest.asset_inventory?.[p]?.sha256===d.sha256&&manifest.asset_inventory?.[p]?.bytes===d.bytes);
        }
      }catch{}
      if(!ok&&attempt<7)await new Promise(resolve=>setTimeout(resolve,3000));
    }
    if(!ok)throw Error("LIVE PWA and Android release provenance mismatch "+target.host);
  }
  console.log("Unified release verified on exact and stable endpoints",id.version,id.source_sha);
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const cmd=process.argv[2],id=identity();
  if(cmd==="create")create(path.resolve(process.argv[3]),id);
  else if(cmd==="stage")stage(path.resolve(process.argv[3]),id);
  else if(cmd==="live")await live(id);
  else throw Error("Expected create, stage, or live");
}
