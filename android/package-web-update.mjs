import fs from "node:fs";
import path from "node:path";
import {gzipSync} from "node:zlib";
import {createHash,createPrivateKey,createPublicKey,sign} from "node:crypto";
import {fileURLToPath} from "node:url";
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const dir=path.join(root,"android/app/src/main/assets");
const destination=process.argv[2]||path.join(root,"dist/android-updates");
const secret=process.env.BC_WEB_UPDATE_PRIVATE_KEY_PEM;
if(!secret)throw new Error("Dedicated private update signing key required.");
const version=fs.readFileSync(path.join(dir,"app.js"),"utf8").match(/const VERSION="([0-9]+\.[0-9]+\.[0-9]+)"/)?.[1];
if(!version)throw new Error("No release version");
const files={};
function walk(current,prefix=""){
 for(const item of fs.readdirSync(current,{withFileTypes:true})){
  const full=path.join(current,item.name),name=prefix+item.name;
  if(item.isSymbolicLink())throw new Error("Symlinks prohibited");
  if(item.isDirectory())walk(full,name+"/");
  else if(item.isFile()&&name!=="update-public-key.der")files[name]=fs.readFileSync(full).toString("base64");
 }
}
walk(dir);
const body=gzipSync(Buffer.from(JSON.stringify({version,files})),{level:9});
if(body.length>24*1024*1024)throw new Error("Package exceeds deployment asset limit");
const sha256=createHash("sha256").update(body).digest("hex"),file="web-"+sha256+".json.gz";
const source_sha=process.env.GITHUB_SHA;
if(!/^[0-9a-f]{40}$/.test(source_sha||""))throw new Error("An exact source SHA is required");
const metadata=Buffer.from(JSON.stringify({protocol:1,version,bytes:body.length,sha256,file,source_sha}));
const passphrase=process.env.BC_WEB_UPDATE_PRIVATE_KEY_PASSPHRASE;
const encrypted=/-----BEGIN ENCRYPTED PRIVATE KEY-----/.test(secret);
if(encrypted&&!passphrase)throw new Error("Encrypted OTA signing key requires its passphrase.");
const key=createPrivateKey({key:secret,format:"pem",...(passphrase?{passphrase}:{})});
if(key.asymmetricKeyType!=="rsa"||key.asymmetricKeyDetails.modulusLength<2048)throw new Error("RSA key of at least 2048 bits required");
const expected=process.env.BC_WEB_UPDATE_PUBLIC_KEY_DER_BASE64;
if(!expected||!createPublicKey(key).export({type:"spki",format:"der"}).equals(Buffer.from(expected,"base64")))throw new Error("Signing key does not match APK trust key");
const signature=sign("sha256",metadata,key);
fs.mkdirSync(destination,{recursive:true});
fs.writeFileSync(path.join(destination,file),body);
fs.writeFileSync(path.join(destination,"latest.json"),JSON.stringify({metadata:metadata.toString("base64"),signature:signature.toString("base64")}));
console.log("Signed web update "+version+": "+body.length+" bytes");
