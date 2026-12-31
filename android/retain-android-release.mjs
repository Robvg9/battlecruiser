import fs from "node:fs/promises";
import path from "node:path";
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {validateManifest,assertBytes} from "./unified-release.mjs";
const live=new URL("https://battlecruiser.robvg9.workers.dev"),hash=b=>createHash("sha256").update(b).digest("hex");
async function get(origin,p){const r=await fetch(new URL(p,origin),{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(40000)});if(!r.ok)throw Error("Missing asset "+p);const b=Buffer.from(await r.arrayBuffer());if(!b.length||b.length>24*1024*1024)throw Error("Asset size");return b;}
const sha=process.env.GITHUB_SHA,mode=process.argv[2];
if(!/^[0-9a-f]{40}$/.test(sha||"")||execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim()!==sha)throw Error("Wrong checkout");
const raw=mode==="stage"?await get(live,"/android-release/latest.json"):await fs.readFile("public/android-release/latest.json");
const m=JSON.parse(raw);validateManifest(m,{version:m.version,source_sha:m.source_sha});
const cert=(process.env.BC_ANDROID_CERT_SHA256||"").replaceAll(":","").toLowerCase();
if(!/^[0-9a-f]{64}$/.test(cert)||cert!==m.certificate_sha256)throw Error("Wrong certificate");
execFileSync("git",["merge-base","--is-ancestor",m.source_sha,sha]);
const files=[["android-release/"+m.apk.file,m.apk],["android-updates/"+m.ota.file,m.ota],["android-updates/latest.json",m.ota_metadata]];
if(mode==="stage"){
 await fs.mkdir("public/android-release",{recursive:true});await fs.mkdir("public/android-updates",{recursive:true});
 for(const [p,d] of files){const b=await get(live,"/"+p);assertBytes(b,d);await fs.writeFile(path.join("public",p),b);}
 await fs.writeFile("public/android-release/latest.json",raw);
 execFileSync(process.execPath,["android/verify-web-update.mjs","public/android-updates","--retained"],{stdio:"inherit"});
 console.log("Android retained, no signing: "+m.version+" "+m.source_sha);
}else if(mode==="live"){
 const dep=JSON.parse(await fs.readFile("test-results/release/deployment.json","utf8"));if(dep.source_sha!==sha)throw Error("PWA deployment SHA mismatch");
 const exact=new URL(dep.worker_version_url);if(exact.protocol!=="https:"||!exact.hostname.endsWith(".workers.dev"))throw Error("Invalid Worker");
 const all=[...files,["android-release/latest.json",{bytes:raw.length,sha256:hash(raw)}]];
 for(const o of [exact,live]){for(const [p,d] of all){let ok=false;for(let i=0;i<8&&!ok;i++){try{assertBytes(await get(o,"/"+p),d);ok=true;}catch{}if(!ok)await new Promise(r=>setTimeout(r,3000));}if(!ok)throw Error("Retained asset changed "+p);}
 const release=JSON.parse(await get(o,"/release-"+sha+".json"));if(release.source_sha!==sha||all.some(([p,d])=>release.asset_inventory?.[p]?.sha256!==d.sha256||release.asset_inventory?.[p]?.bytes!==d.bytes))throw Error("PWA provenance mismatch");}
 execFileSync(process.execPath,["android/verify-web-update.mjs","public/android-updates","--retained","--live"],{stdio:"inherit"});
 console.log("PWA and unchanged Android verified.");
}else throw Error("Expected stage or live");