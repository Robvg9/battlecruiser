"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const {JSDOM}=require("jsdom");
const source=fs.readFileSync("public/js/jornada-price-changes.js","utf8");
test("Rentabilidad is admin-only, shows recommendations, saves target and clears on account switch",async t=>{
 const dom=new JSDOM('<section id="bc-markup-dashboard" hidden></section><section id="bc-markup-admin" hidden></section>',{url:"https://bc.test/",runScripts:"outside-only"});
 t.after(()=>dom.window.close());const w=dom.window,d=w.document;let uid="worker",admin=false,target=30;const calls=[];
 w.__BC_AUTH_REQUEST_GUARD__={isAuthenticated:()=>true};w.bcCurrentRefreshOwnerId=()=>uid;
 w.tienePermiso=(s,a)=>admin&&s==="turnos"&&a==="editar_any";
 w.client={rpc:async(name,args)=>{calls.push(name);if(name==="bc_admin_markup_set"){target=args.p_objetivo;return {data:{objetivo:target},error:null};}
 if(name==="bc_admin_markup_review")return {data:{objetivo:target,total:2,evaluados:1,sin_datos:1,alertas:1,productos:[{nombre:"QA",costo:100,precio:125,recargo:25,sugerido:100*(1+target/100),fuente:"COMPRA"}],sin_datos_productos:[{nombre:"Sin dato"}]},error:null};
 return {data:[],error:null};}};
 w.eval(source);await new Promise(r=>w.setTimeout(r,20));
 const dash=d.getElementById("bc-markup-dashboard"),settings=d.getElementById("bc-markup-admin");
 assert.equal(dash.hidden,true);assert.equal(settings.hidden,true);assert.equal(calls.includes("bc_admin_markup_review"),false);
 uid="owner";admin=true;w.dispatchEvent(new w.CustomEvent("bc:auth-session-state",{detail:{authenticated:true}}));
 await new Promise(r=>w.setTimeout(r,450));
 assert.equal(dash.hidden,false);assert.match(dash.textContent,/Recomendado 130 CUP/);assert.equal(dash.querySelector('[data-bc-markup-alerts]').open,false);assert.equal(dash.querySelector('[data-bc-markup-alerts] summary').textContent,'1 productos por debajo del objetivo');dash.querySelector('[data-bc-markup-alerts]').open=true;assert.equal(settings.hidden,false);
 settings.querySelector("[data-bc-markup-target]").value="40";settings.querySelector("[data-bc-markup-save]").click();
 await new Promise(r=>w.setTimeout(r,20));assert.equal(target,40);assert.match(dash.textContent,/Recomendado 140 CUP/);assert.equal(dash.querySelector('[data-bc-markup-alerts]').open,true);
 uid="worker";admin=false;w.dispatchEvent(new w.CustomEvent("bc:auth-session-state",{detail:{authenticated:false}}));
 assert.equal(dash.hidden,true);assert.equal(dash.textContent,"");assert.equal(settings.textContent,"");
});
