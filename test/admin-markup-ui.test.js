"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const {JSDOM}=require("jsdom");
const source=fs.readFileSync("public/js/jornada-price-changes.js","utf8");
test("Rentabilidad is admin-only, refreshes stale alerts, and prepares selected recommended prices",async t=>{
 const dom=new JSDOM('<section id="bc-markup-dashboard" hidden></section><section id="bc-markup-admin" hidden></section><section id="tab-movimientos"><div class="bc-m51-hero"><div class="bc165-actions"></div></div></section>',{url:"https://bc.test/",runScripts:"outside-only"});
 t.after(()=>dom.window.close());const w=dom.window,d=w.document;Object.defineProperty(w.navigator,"onLine",{value:true,configurable:true});w.CSS={escape:value=>String(value)};let uid="worker",admin=false,target=30;
 let report={objetivo:30,total:3,evaluados:2,sin_datos:1,alertas:2,productos:[
  {producto_id:"qa-1",nombre:"QA uno",costo:100,precio:125,recargo:25,sugerido:130,fuente:"COMPRA"},
  {producto_id:"qa-2",nombre:"QA dos",costo:80,precio:90,recargo:12.5,sugerido:104,fuente:"COMPRA"}
 ],sin_datos_productos:[{nombre:"Sin dato"}]};
 const calls=[];
 w.__BC_AUTH_REQUEST_GUARD__={isAuthenticated:()=>true};w.bcCurrentRefreshOwnerId=()=>uid;
 w.tienePermiso=(s,a)=>admin&&s==="turnos"&&a==="editar_any";
 w.client={rpc:async(name,args)=>{calls.push({name,args});
  if(name==="bc_admin_markup_set"){target=args.p_objetivo;return {data:{objetivo:target},error:null};}
  if(name==="bc_admin_markup_review")return {data:{...report,objetivo:target,productos:report.productos.map(p=>({...p,sugerido:Number((p.costo*(1+target/100)).toFixed(2))}))},error:null};
  if(name==="bc_actor_is_admin")return {data:admin,error:null};
  if(name==="bc7_cambios_precio_contexto")return {data:[{sesion_id:"session-1",fecha_inicio:"2026-12-23",fecha_fin:"2026-12-23",almacen_nombre:"Cafetería",productos:[
   {producto_id:"qa-1",nombre:"QA uno",unidad:"Unidad",precio_actual:125},
   {producto_id:"qa-2",nombre:"QA dos",unidad:"Unidad",precio_actual:90}
  ]}],error:null};
  if(name==="bc7_solicitar_cambios_precio_jornada")return {data:{ok:true,productos_pendientes_de_conteo:1},error:null};
  return {data:[],error:null};
 }};
 w.eval(source);await new Promise(r=>w.setTimeout(r,40));
 const dash=d.getElementById("bc-markup-dashboard"),settings=d.getElementById("bc-markup-admin");
 assert.equal(dash.hidden,true);assert.equal(settings.hidden,true);
 assert.equal(calls.some(x=>x.name==="bc_admin_markup_review"),false);
 uid="owner";admin=true;w.dispatchEvent(new w.CustomEvent("bc:auth-session-state",{detail:{authenticated:true}}));
 await new Promise(r=>w.setTimeout(r,420));
 assert.equal(dash.hidden,false);assert.equal(dash.querySelectorAll("[data-bc-markup-select]").length,2);
 assert.equal(dash.querySelector('[data-bc-markup-price="qa-1"]').value,"130");
 assert.equal(dash.querySelector('[data-bc-markup-alerts]').open,false);
 settings.querySelector("[data-bc-markup-target]").value="40";
 settings.querySelector("[data-bc-markup-save]").click();
 const saveDeadline=Date.now()+1200;
 while((!dash.querySelector('[data-bc-markup-price="qa-1"]')||dash.querySelector('[data-bc-markup-price="qa-1"]').value!=="140")&&Date.now()<saveDeadline)await new Promise(r=>w.setTimeout(r,25));
 assert.equal(target,40);
 const savedPrice=dash.querySelector('[data-bc-markup-price="qa-1"]');
 assert.ok(savedPrice,"the profitability dashboard must retain its editable price field after saving the target: "+dash.innerHTML);
 assert.equal(savedPrice.value,"140");
 report={...report,alertas:1,productos:[{producto_id:"qa-2",nombre:"QA dos",costo:80,precio:90,recargo:12.5,sugerido:112,fuente:"COMPRA"}]};
 w.dispatchEvent(new w.Event("focus"));
 await new Promise(r=>w.setTimeout(r,40));
 assert.equal(dash.querySelector('[data-bc-markup-select="qa-1"]'),null,"an item that no longer qualifies disappears after a fresh server read");
 assert.equal(dash.querySelector('[data-bc-markup-price="qa-2"]').value,"112");
 dash.querySelector('[data-bc-markup-alerts]').open=true;
 dash.querySelector('[data-bc-markup-prepare]').click();
 await new Promise(r=>w.setTimeout(r,100));
 const modal=d.getElementById("bc-jpc-owner-modal");
 assert.ok(modal,"selected recommendations open the audited price-change wizard");
 assert.equal(modal.querySelectorAll("[data-bc-jpc-price]").length,1);
 assert.equal(modal.querySelector('[data-bc-jpc-price="qa-2"]').value,"112");
 assert.match(modal.textContent,/QA dos/);
 assert.equal(modal.textContent.includes("QA uno"),false);
 uid="worker";admin=false;w.dispatchEvent(new w.CustomEvent("bc:auth-session-state",{detail:{authenticated:false}}));
 assert.equal(dash.hidden,true);assert.equal(dash.textContent,"");assert.equal(settings.textContent,"");
});
