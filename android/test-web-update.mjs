import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {generateKeyPairSync,sign} from "node:crypto";
import {execFileSync} from "node:child_process";
const temp=fs.mkdtempSync(path.join(os.tmpdir(),"bc-ota-qa-"));
const keys=generateKeyPairSync("rsa",{modulusLength:2048});
const env={...process.env,BC_WEB_UPDATE_PRIVATE_KEY_PEM:keys.privateKey.export({type:"pkcs8",format:"pem"}),BC_WEB_UPDATE_PUBLIC_KEY_DER_BASE64:keys.publicKey.export({type:"spki",format:"der"}).toString("base64")};
try{
 execFileSync(process.execPath,["android/prepare-assets.mjs"],{stdio:"inherit",env:{...process.env,BC_WEB_UPDATE_PUBLIC_KEY_DER_BASE64:""}});
 execFileSync(process.execPath,["android/package-web-update.mjs",temp],{stdio:"inherit",env});
 execFileSync(process.execPath,["android/verify-web-update.mjs",temp],{stdio:"inherit",env});
 const m=JSON.parse(Buffer.from(JSON.parse(fs.readFileSync(path.join(temp,"latest.json"),"utf8")).metadata,"base64"));
 const manifest=path.join(temp,"latest.json"),original=fs.readFileSync(manifest);
 execFileSync(process.execPath,["android/verify-web-update.mjs",temp,"--retained"],{stdio:"inherit",env});
 // Even a valid owner signature cannot authorize a package from an unknown source.
 const unrelated=Buffer.from(JSON.stringify({...m,source_sha:"0".repeat(40)}));
 fs.writeFileSync(manifest,JSON.stringify({metadata:unrelated.toString("base64"),signature:sign("sha256",unrelated,keys.privateKey).toString("base64")}));
 let unknownRejected=false;
 try{execFileSync(process.execPath,["android/verify-web-update.mjs",temp,"--retained"],{stdio:"pipe",env})}catch(_){unknownRejected=true}
 if(!unknownRejected)throw new Error("Unknown signed source was accepted");
 fs.writeFileSync(manifest,original);
 console.log("Retained exact source and unknown signed source rejection PASS");
 const bundle=path.join(temp,m.file);const bytes=fs.readFileSync(bundle);bytes[Math.floor(bytes.length/2)]^=1;fs.writeFileSync(bundle,bytes);
 let rejected=false;try{execFileSync(process.execPath,["android/verify-web-update.mjs",temp],{stdio:"pipe",env})}catch(_){rejected=true}
 if(!rejected)throw new Error("Corrupt update was accepted");
 console.log("QA signed web package and corrupt package rejection PASS");
}finally{fs.rmSync(temp,{recursive:true,force:true});}
