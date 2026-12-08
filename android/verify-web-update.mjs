import fs from "node:fs";
import path from "node:path";
import {createPublicKey,createHash,verify} from "node:crypto";
import {gunzipSync} from "node:zlib";
const local=path.resolve(process.argv[2]||"public/android-updates");
const expected=process.env.BC_WEB_UPDATE_PUBLIC_KEY_DER_BASE64;
if(!expected)throw new Error("Missing trusted public key");
const key=createPublicKey({key:Buffer.from(expected,"base64"),type:"spki",format:"der"});
const raw=fs.readFileSync(path.join(local,"latest.json"));
const wrapper=JSON.parse(raw),metadata=Buffer.from(wrapper.metadata,"base64");
if(!verify("sha256",metadata,key,Buffer.from(wrapper.signature,"base64")))throw new Error("Invalid signature");
const m=JSON.parse(metadata);
if(m.protocol!==1||m.source_sha!==process.env.GITHUB_SHA||!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(m.version)||!/^[0-9a-f]{64}$/.test(m.sha256)||m.file!=="web-"+m.sha256+".json.gz")throw new Error("Incorrect package metadata");
const version=fs.readFileSync("public/app.js","utf8").match(/const VERSION="([^"]+)"/)?.[1];
if(version!==m.version)throw new Error("Incorrect release version");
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
 if(deployment.source_sha!==m.source_sha)throw new Error("Wrong deployed source SHA");
 const origin=new URL(deployment.worker_version_url);
 if(origin.protocol!=="https:"||!origin.hostname.endsWith(".workers.dev"))throw new Error("Unexpected deployed Worker URL");
 for(const [name,bytes] of [["latest.json",raw],[m.file,packed]]){
   const response=await fetch(new URL("/android-updates/"+name,origin),{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(30000)});
   if(!response.ok||!Buffer.from(await response.arrayBuffer()).equals(bytes))throw new Error("LIVE OTA bytes mismatch: "+name);
 }
}
console.log("OTA verified:",m.version,m.source_sha,m.bytes,"bytes",process.argv.includes("--live")?"LIVE exact Worker":"local package");
