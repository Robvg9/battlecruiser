"use strict";
const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
const root=path.join(__dirname,"..");
const url="https://unpkg.com/@supabase/supabase-js@2.117.3/dist/umd/supabase.js";
const expected="A15041936805CE4CF32348981685EA534C8B7D12AD7586B6F10C353F4315C5B7",dest=path.join(root,"public/vendor/supabase.js"),licensePath=path.join(root,"public/vendor/LICENSE.supabase.txt");
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function build(){
 let last;
 for(let n=1;n<=4;n++){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),30000);
  try{
   const r=await fetch(url,{redirect:"follow",headers:{accept:"application/javascript"},signal:controller.signal});
   if(!r.ok){const e=new Error("Supabase UMD download failed: HTTP "+r.status);e.status=r.status;if(![408,425,429,500,502,503,504].includes(r.status))throw e;throw e;}
   const raw=await r.text(),normalized=raw.replace(/\r\n?/g,"\n").split("\n").map(x=>x.replace(/[\t ]+$/g,"")).join("\n");
   const actual=crypto.createHash("sha256").update(normalized,"utf8").digest("hex").toUpperCase();
   if(actual!==expected)throw new Error("Supabase UMD SHA-256 mismatch; refusing unverified runtime asset.");
   fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,normalized,"utf8");
   if(!fs.existsSync(licensePath))fs.writeFileSync(licensePath,"MIT License\n\nCopyright (c) 2020 Supabase\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the \"Software\"), to deal\nin the Software without restriction, including without limitation the rights\nto use, copy, modify, merge, publish, distribute, sublicense, and/or sell\ncopies of the Software, and to permit persons to whom the Software is\nfurnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\nFITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\nLIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\nOUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE\nSOFTWARE.\n","utf8");
   console.log("[SUPABASE VENDOR] v2.117.3 verified SHA-256="+actual+" bytes="+Buffer.byteLength(normalized));return;
  }catch(e){last=e;const s=Number(e&&e.status)||0,transient=[408,425,429].includes(s)||s>=500||e.name==="TypeError"||e.name==="AbortError"||e.name==="TimeoutError";if(!transient||n===4)break;await sleep(Math.min(2000,300*Math.pow(2,n-1)));}finally{clearTimeout(timer);}
 }
 throw new Error("Unable to prepare verified Supabase runtime asset: "+(last&&last.message||"unknown"));
}
build().catch(e=>{console.error("[SUPABASE VENDOR] "+e.message);process.exitCode=1;});
