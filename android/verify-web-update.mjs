import fs from "node:fs";
import path from "node:path";
import {createPublicKey,createHash,verify} from "node:crypto";
import {gunzipSync} from "node:zlib";
import {execFileSync} from "node:child_process";
const local=path.resolve(process.argv[2]||"public/android-updates");
const expected=process.env.BC_WEB_UPDATE_PUBLIC_KEY_DER_BASE64;
if(!expected)throw new Error("Missing trusted public key");
const key=createPublicKey({key:Buffer.from(expected,"base64"),type:"spki",format:"der"});
const raw=fs.readFileSync(path.join(local,"latest.json"));
const wrapper=JSON.parse(raw),metadata=Buffer.from(wrapper.metadata,"base64");
if(!verify("sha256",metadata,key,Buffer.from(wrapper.signature,"base64")))throw new Error("Invalid signature");
const m=JSON.parse(metadata);
const retained=process.argv.includes("--retained");
const currentSha=process.env.GITHUB_SHA;
if(!/^[0-9a-f]{40}$/.test(currentSha||"")||!/^[0-9a-f]{40}$/.test(m.source_sha||""))throw new Error("Invalid source SHA");
if(retained){
  const actual=execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim();
  if(actual!==currentSha)throw new Error("Deployment checkout does not match source SHA");
  // A retained owner-signed package may lag a web deploy, never precede it.
  execFileSync("git",["merge-base","--is-ancestor",m.source_sha,currentSha],{stdio:"pipe"});
}
if(m.protocol!==1||(!retained&&m.source_sha!==currentSha)||!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(m.version)||!/^[0-9a-f]{64}$/.test(m.sha256)||m.file!=="web-"+m.sha256+".json.gz")throw new Error("Incorrect package metadata");
const source=retained?execFileSync("git",["show",m.source_sha+":public/app.js"],{encoding:"utf8"}):fs.readFileSync("public/app.js","utf8");
const version=source.match(/const VERSION="([^"]+)"/)?.[1];
if(version!==m.version)throw new Error("Incorrect release version");
if(retained){
 const current=fs.readFileSync("public/app.js","utf8").match(/const VERSION="([0-9]+\.[0-9]+\.[0-9]+)"/)?.[1];
 if(!current)throw new Error("No current PWA version");
 const a=m.version.split(".").map(Number),b=current.split(".").map(Number);
 for(let i=0;i<3;i++){if(a[i]>b[i])throw new Error("OTA version ahead of current PWA");if(a[i]<b[i])break;}
}
const packed=fs.readFileSync(path.join(local,m.file));
if(packed.length!==m.bytes||createHash("sha256").update(packed).digest("hex")!==m.sha256)throw new Error("Package integrity error");
const body=JSON.parse(gunzipSync(packed,{maxOutputLength:80*1024*1024}));
if(body.version!==m.version||Object.keys(body.files).length<100)throw new Error("Incomplete bundle");
for(const file of ["index.html","app.js","style.css","vendor/supabase.js","js/auth.js"])if(!body.files[file])throw new Error("Missing "+file);
for(const file of Object.keys(body.files)){
 if(!/^[A-Za-z0-9._/-]+$/.test(file)||file.split("/").some(x=>!x||x==="."||x==="..")||file.startsWith("android-updates/")||file==="update-public-key.der")throw new Error("Forbidden file in bundle");
}
if(process.argv.includes("--live")){
 const deployment=JSON.parse(fs.readFileSync("test-results/release/deployment.json","utf8"));
 if(deployment.source_sha!==currentSha)throw new Error("Wrong deployed source SHA");
 const origin=new URL(deployment.worker_version_url);
 if(origin.protocol!=="https:"||!origin.hostname.endsWith(".workers.dev"))throw new Error("Unexpected deployed Worker URL");
 for(const target of [origin,new URL("https://battlecruiser.robvg9.workers.dev")]){
   for(const [name,bytes] of [["latest.json",raw],[m.file,packed]]){
     let matched=false;
     for(let attempt=0;attempt<8&&!matched;attempt++){
       const response=await fetch(new URL("/android-updates/"+name,target),{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(30000)});
       matched=response.ok&&Buffer.from(await response.arrayBuffer()).equals(bytes);
       if(!matched&&attempt<7)await new Promise(resolve=>setTimeout(resolve,3000));
     }
     if(!matched)throw new Error("LIVE OTA bytes mismatch: "+target.host+"/"+name);
   }
   console.log("OTA endpoint verified:",target.host);
 }
}
console.log("OTA verified:",m.version,m.source_sha,m.bytes,"bytes",process.argv.includes("--live")?"LIVE exact Worker and stable Android endpoint":"local package");
