import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash,createPublicKey,verify} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import https from 'node:https';
import assert from 'node:assert/strict';
const base=new URL('https://battlecruiser.robvg9.workers.dev/');
const [oldApk,newApk]=process.argv.slice(2);
function key(apk){return execFileSync('unzip',['-p',apk,'assets/update-public-key.der']);}
function sha(b){return createHash('sha256').update(b).digest('hex');}
async function download(path,encoding='identity'){
  return new Promise((resolve,reject)=>{
    const req=https.get(new URL(path,base),{headers:{'Accept-Encoding':encoding,'Cache-Control':'no-cache','User-Agent':'BattleCruiser-release-compatibility-audit'}},res=>{
      if(res.statusCode!==200){res.resume();reject(Error('HTTP '+res.statusCode+' '+path));return;}
      const chunks=[];let size=0;
      res.on('data',c=>{size+=c.length;if(size>30*1024*1024)req.destroy(Error('Response exceeds native limit'));else chunks.push(c);});
      res.on('end',()=>resolve({body:Buffer.concat(chunks),encoding:res.headers['content-encoding']||'identity',type:res.headers['content-type']||''}));
      res.on('error',reject);
    });req.setTimeout(25000,()=>req.destroy(Error('Download timeout')));req.on('error',reject);
  });
}
const oldKey=key(oldApk),newKey=key(newApk);
assert.ok(oldKey.length>0&&newKey.length>0,'both signed APKs must contain a public OTA trust key');
assert.equal(sha(oldKey),sha(newKey),'9.5.220 APK trust key differs from 9.5.225 APK');
const latest=await download('android-updates/latest.json');
const raw=latest.body;assert.ok(raw.length<=65536,'manifest native size limit');
const wrapper=JSON.parse(raw),metadata=Buffer.from(wrapper.metadata,'base64'),signature=Buffer.from(wrapper.signature,'base64');
assert.ok(verify('sha256',metadata,createPublicKey({key:oldKey,format:'der',type:'spki'}),signature),'LIVE OTA signature invalid for 9.5.220 APK key');
const m=JSON.parse(metadata);
assert.equal(m.protocol,1);
assert.match(m.version,/^[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}$/);
assert.ok(m.version.split('.').map(Number).reduce((a,n)=>a*100000+n,0)>9*10000000000+5*100000+220);
assert.match(m.sha256,/^[0-9a-f]{64}$/);assert.equal(m.file,'web-'+m.sha256+'.json.gz');
const packed=await download('android-updates/'+m.file);
assert.equal(packed.body.length,m.bytes);assert.equal(sha(packed.body),m.sha256);
const compressed=await download('android-updates/'+m.file,'gzip');
const nativeDecoded=compressed.encoding==='gzip'?gunzipSync(compressed.body):compressed.body;
assert.equal(sha(nativeDecoded),m.sha256,'Android automatic HTTP decompression changes signed OTA bytes');
const bundle=JSON.parse(gunzipSync(packed.body,{maxOutputLength:80*1024*1024}));
assert.equal(bundle.version,m.version);
const paths=Object.keys(bundle.files);assert.ok(paths.length>=100&&paths.length<=1000);
let bytes=0;
for(const p of paths){assert.match(p,/^[A-Za-z0-9._/-]+$/);assert.ok(p.split('/').every(x=>x&&x!=='.'&&x!=='..'));bytes+=Buffer.from(bundle.files[p],'base64').length;}
assert.ok(bytes<=80*1024*1024);
for(const required of ['index.html','app.js','style.css','vendor/supabase.js','js/auth.js'])assert.ok(bundle.files[required]);
const app=Buffer.from(bundle.files['app.js'],'base64'),html=Buffer.from(bundle.files['index.html'],'base64');
assert.ok(app.length<=4*1024*1024&&html.length<=4*1024*1024);
assert.ok(app.toString().includes('const VERSION="'+m.version+'"')&&html.toString().includes('vendor/supabase.js'));
const release=JSON.parse((await download('android-release/latest.json')).body);
assert.equal(release.version,m.version);assert.equal(release.ota.sha256,m.sha256);
console.log('OTA_220_COMPATIBILITY_PASS: historical 9.5.220 signed APK public key, current 9.5.225 APK key, stable LIVE signature, identity and gzip negotiation, native size/path/version constraints:',m.version,m.source_sha,'files='+paths.length,'encoding='+compressed.encoding);
