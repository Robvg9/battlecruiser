"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const {JSDOM}=require("jsdom");
const src=fs.readFileSync("public/js/offline-auth.js","utf8");
test("local banner is collapsed initially, does not add a shell grid item, and preserves both actions",()=>{
 const dom=new JSDOM('<div id="app-shell"><header></header><main class="main-content"><section>Jornada</section></main></div>',{runScripts:"outside-only"});
 try{
 const w=dom.window;let revalidations=0,logins=0;
 w.bcOfflineTryReconnect=async(interactive)=>{assert.equal(interactive,true);revalidations++};w.bcOfflineShowOnlineLogin=()=>logins++;
 const a=src.indexOf("function bannerMsg("),b=src.indexOf("window.bcOfflineSaveContext=",a);
 const api=w.eval(src.slice(a,b)+";({banner,bannerMsg,removeBanner})");
 api.banner();const node=w.document.getElementById("bc-offline-auth-banner");
 assert.equal(node.tagName,"DETAILS");assert.equal(node.open,false);
 assert.equal(node.parentNode.tagName,"MAIN");assert.equal(w.document.querySelector("#app-shell").children.length,2);
 assert.match(node.querySelector("summary").textContent,/sincronización pausada/);
 node.open=true;api.bannerMsg("La sesión necesita validación.");assert.match(node.querySelector("[role=status]").textContent,/validación/);
 node.querySelector("[data-reconnect]").click();node.querySelector("[data-online-login]").click();
 assert.equal(revalidations,1);assert.equal(logins,1);api.banner();assert.equal(node.open,true);assert.equal(w.document.querySelectorAll("#bc-offline-auth-banner").length,1);
 api.removeBanner();assert.equal(w.document.getElementById("bc-offline-auth-banner"),null);
 }finally{dom.window.close();}
});
