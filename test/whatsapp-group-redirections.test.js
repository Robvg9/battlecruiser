"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {JSDOM}=require("jsdom");

const source=fs.readFileSync(path.join(__dirname,"..","public","js","whatsapp-redirections.js"),"utf8");
const migration=fs.readFileSync(path.join(__dirname,"..","supabase","migrations","20261229203000_whatsapp_group_or_contact_destinations.sql"),"utf8");
const fixtureLinks={
  transferencia:"https://chat.whatsapp.com/TransferGroup123456",
  cambio_precio:"https://chat.whatsapp.com/PriceGroup12345678",
  reporte_jornada:"https://wa.me/18095551234",
  correcciones_inventario:"https://wa.me/18095554321"
};

function createApp({admin=true,permissions=null}={}){
  const dom=new JSDOM('<!doctype html><html><head></head><body>'+
    '<div id="app-shell"></div><span id="user-email">Owner</span>'+
    '<nav id="tabs"><button data-tab="config">Administración</button></nav>'+
    '<section id="tab-config"><div class="bc-admin-grid"></div></section>'+
    '<section id="tab-shares"></section>'+
    '</body></html>',{
      runScripts:"outside-only",
      url:"https://battlecruiser.test/",
      pretendToBeVisual:true
    });
  const w=dom.window,d=w.document;
  Object.defineProperty(w.navigator,"onLine",{value:true,configurable:true});
  Object.defineProperty(w.navigator,"clipboard",{value:{writeText:async text=>{w.__copied=(w.__copied||[]).concat(text);}},configurable:true});
  w._usuarioActual={id:"owner-fixture"};
  w.tienePermiso=(section,action)=>{
    if(permissions)return !!permissions(section,action);
    return admin&&(
      (section==="turnos"&&action==="editar_any")||
      (section==="ciclos"&&action==="editar_any")
    );
  };
  const calls=[];
  w.client={rpc:async(name,args)=>{
    calls.push({name,args});
    if(name==="bc_whatsapp_redirects_get")return {data:admin?{...fixtureLinks}:{transferencia:fixtureLinks.transferencia},error:null};
    if(name==="bc_whatsapp_redirects_set")return {data:args.p_links,error:null};
    throw new Error("RPC inesperada: "+name);
  }};
  w.eval(source);
  return {dom,w,d,calls};
}
function click(w,element){
  const event=new w.MouseEvent("click",{bubbles:true,cancelable:true,view:w});
  element.dispatchEvent(event);
  return event;
}
function tick(w){return new Promise(resolve=>w.setTimeout(resolve,0));}

test("admin config is a single floating button and accepts both group and private-contact destinations",async()=>{
  const {dom,w,d,calls}=createApp({admin:true});
  try{
    await w.bcWhatsAppRedirectsRefresh();
    const card=d.querySelector(".bc-admin-wa-redirections");
    assert.ok(card);
    const trigger=card.querySelector("[data-bc-wa-open]");
    const modal=card.querySelector("[data-bc-wa-modal]");
    assert.ok(trigger);
    assert.equal(modal.hidden,true,"modal starts collapsed");
    assert.equal(card.querySelectorAll("[data-bc-wa-route]").length,4);
    assert.equal(card.querySelector("[data-bc-wa-route]").closest("[data-bc-wa-modal]"),modal);
    click(w,trigger);
    assert.equal(modal.hidden,false,"button opens floating settings");
    assert.equal(modal.querySelectorAll("[data-bc-wa-route]").length,4);
    assert.equal(w.bcWhatsAppRedirectsValidate(fixtureLinks.transferencia),true);
    assert.equal(w.bcWhatsAppRedirectsValidate(fixtureLinks.reporte_jornada),true);
    assert.equal(w.bcWhatsAppRedirectsType(fixtureLinks.transferencia),"group");
    assert.equal(w.bcWhatsAppRedirectsType(fixtureLinks.reporte_jornada),"contact");
    for(const invalid of [
      "http://wa.me/18095551234",
      "https://wa.me/+18095551234",
      "https://wa.me/0123456789",
      "https://wa.me/1234567",
      "https://wa.me/18095551234?redirect=https://evil.test",
      "https://wa.me.evil.test/18095551234",
      "https://chat.whatsapp.com.evil.test/TransferGroup123456",
      "https://user@chat.whatsapp.com/TransferGroup123456",
      "https://chat.whatsapp.com/short"
    ])assert.equal(w.bcWhatsAppRedirectsValidate(invalid),false,invalid);
    const form=card.querySelector("[data-bc-wa-admin-form]");
    const invalidInput=card.querySelector('[data-bc-wa-route="reporte_jornada"]');
    invalidInput.value="https://wa.me/+18095551234";
    invalidInput.dispatchEvent(new w.Event("input",{bubbles:true}));
    form.dispatchEvent(new w.Event("submit",{bubbles:true,cancelable:true}));
    await tick(w);
    assert.equal(calls.some(call=>call.name==="bc_whatsapp_redirects_set"),false);
    assert.match(card.querySelector("[data-bc-wa-admin-status]").textContent,/Revisa los enlaces/);
    Object.entries(fixtureLinks).forEach(([key,value])=>{
      const input=card.querySelector('[data-bc-wa-route="'+key+'"]');
      input.value=value;
      input.dispatchEvent(new w.Event("input",{bubbles:true}));
    });
    form.dispatchEvent(new w.Event("submit",{bubbles:true,cancelable:true}));
    await tick(w);
    assert.equal(calls.filter(call=>call.name==="bc_whatsapp_redirects_set").length,1);
    assert.match(card.querySelector("[data-bc-wa-admin-status]").textContent,/guardadas/);
    assert.equal(JSON.stringify(w.bcWhatsAppRedirectsSnapshot()),JSON.stringify(fixtureLinks));
    click(w,card.querySelector("[data-bc-wa-close]"));
    assert.equal(modal.hidden,true);
  }finally{dom.window.close();}
});

test("group share requires the explicit copy-then-open steps",async()=>{
  const {dom,w,d}=createApp({admin:true});
  const nativeCalls=[];
  try{
    await w.bcWhatsAppRedirectsRefresh();
    w.BcNativeWhatsApp={postMessage:raw=>nativeCalls.push(JSON.parse(raw))};
    const link=d.createElement("a");
    link.href="#";
    link.dataset.bcWhatsappShare="transferencia";
    link.dataset.bcWhatsappText="📥 Entrada · Cueva\nFecha: hoy";
    link.textContent="Compartir";
    d.body.appendChild(link);
    click(w,link);
    const modal=d.getElementById("bc-whatsapp-share-modal");
    assert.ok(modal);
    assert.equal(modal.hidden,false);
    assert.equal(modal.querySelector("[data-bc-wa-open-group]").disabled,true);
    assert.deepEqual(nativeCalls,[],"must not open the group before the copy step");
    click(w,modal.querySelector("[data-bc-wa-copy]"));
    await tick(w);
    await tick(w);
    assert.deepEqual(w.__copied,["📥 Entrada · Cueva\nFecha: hoy"]);
    assert.equal(modal.querySelector("[data-bc-wa-open-group]").disabled,false);
    click(w,modal.querySelector("[data-bc-wa-open-group]"));
    assert.deepEqual(nativeCalls,[{
      action:"open-group",
      url:fixtureLinks.transferencia,
      text:"📥 Entrada · Cueva\nFecha: hoy"
    }]);
    assert.equal(modal.hidden,true);
  }finally{dom.window.close();}
});

test("private destinations open a private chat with the message prefetched and never auto-send",async()=>{
  const {dom,w,d}=createApp({admin:true});
  const nativeCalls=[];
  try{
    await w.bcWhatsAppRedirectsRefresh();
    w.BcNativeWhatsApp={postMessage:raw=>nativeCalls.push(JSON.parse(raw))};
    const report=d.createElement("a");
    report.dataset.bcWhatsappShare="reporte_jornada";
    report.dataset.bcWhatsappText="Reporte completo\nTurno cerrado";
    report.href="#";
    d.body.appendChild(report);
    click(w,report);
    const correction=d.createElement("a");
    correction.dataset.bcWhatsappShare="correcciones_inventario";
    correction.dataset.bcWhatsappText="Diferencias iniciales\nPastel 2 → 3";
    correction.href="#";
    d.body.appendChild(correction);
    click(w,correction);
    assert.deepEqual(nativeCalls,[
      {action:"open-contact",url:fixtureLinks.reporte_jornada,text:"Reporte completo\nTurno cerrado"},
      {action:"open-contact",url:fixtureLinks.correcciones_inventario,text:"Diferencias iniciales\nPastel 2 → 3"}
    ]);
    assert.match(d.body.textContent,/pulsa Enviar/i);
  }finally{dom.window.close();}
});

test("all existing route-specific controls continue to use their mapped WhatsApp destination",async()=>{
  const {dom,w,d}=createApp({admin:true});
  const nativeCalls=[];
  try{
    await w.bcWhatsAppRedirectsRefresh();
    w.BcNativeWhatsApp={postMessage:raw=>nativeCalls.push(JSON.parse(raw))};
    const price=d.createElement("section");
    price.id="bc-jpc-share-message";
    price.innerHTML='<textarea>Precio actualizado</textarea><a href="#" data-share-wa>Compartir</a><p role="status"></p>';
    d.body.appendChild(price);
    const report=d.createElement("section");
    report.className="bc7-checklist-modal";
    report.innerHTML='<pre data-bc7-report-text>Reporte de jornada</pre><a href="#" data-bc7-report-whatsapp>Compartir reporte</a><p data-bc7-report-status role="status"></p>';
    d.body.appendChild(report);
    const correction=d.createElement("a");
    correction.href="whatsapp://send?text=Correcciones%20de%20inicio%0A%0APastel%202%20%E2%86%92%203";
    correction.textContent="Compartir correcciones por WhatsApp";
    d.body.appendChild(correction);
    click(w,price.querySelector("a"));
    click(w,report.querySelector("a"));
    click(w,correction);
    assert.equal(d.getElementById("bc-whatsapp-share-modal").hidden,false);
    assert.deepEqual(nativeCalls,[
      {action:"open-contact",url:fixtureLinks.reporte_jornada,text:"Reporte de jornada"},
      {action:"open-contact",url:fixtureLinks.correcciones_inventario,text:"Correcciones de inicio\n\nPastel 2 → 3"}
    ]);
  }finally{dom.window.close();}
});

test("non-admin users cannot see configuration and still receive only permission-scoped routes",async()=>{
  const permissions=(section,action)=>section==="transferencias"&&["ver","crear"].includes(action);
  const {dom,w,d}=createApp({admin:false,permissions});
  try{
    await w.bcWhatsAppRedirectsRefresh();
    assert.equal(d.querySelector(".bc-admin-wa-redirections"),null);
    const snapshot=w.bcWhatsAppRedirectsSnapshot();
    assert.equal(snapshot.transferencia,fixtureLinks.transferencia);
    assert.equal(snapshot.cambio_precio,"");
    assert.equal(snapshot.reporte_jornada,"");
    assert.equal(snapshot.correcciones_inventario,"");
  }finally{dom.window.close();}
});

test("database migration permits only safe private wa.me numbers alongside existing group invites",()=>{
  assert.ok(migration.includes("chat[.]whatsapp[.]com"));
  assert.ok(migration.includes("wa[.]me/[1-9][0-9]{7,14}"));
  assert.ok(migration.includes("text=[A-Za-z0-9._~+%-]*"));
  assert.ok(migration.includes("public.bc_actor_is_admin()"));
  assert.ok(migration.includes("GRANT EXECUTE ON FUNCTION public.bc_whatsapp_redirects_set(jsonb) TO authenticated"));
});
