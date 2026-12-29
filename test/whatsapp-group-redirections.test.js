"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const {JSDOM}=require("jsdom");

const source=fs.readFileSync(path.join(__dirname,"..","public","js","whatsapp-redirections.js"),"utf8");
const fixtureLinks={
  transferencia:"https://chat.whatsapp.com/TransferGroup123456",
  cambio_precio:"https://chat.whatsapp.com/PriceGroup12345678",
  reporte_jornada:"https://chat.whatsapp.com/ReportGroup12345678",
  correcciones_inventario:"https://chat.whatsapp.com/InventoryGroup123456"
};

function createApp({admin=true,permissions=null}={}){
  const dom=new JSDOM('<!doctype html><html><body>'+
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
  w._usuarioActual={id:"owner-fixture"};
  w.tienePermiso=(section,action)=>{
    if(permissions) return !!permissions(section,action);
    return admin && (
      (section==="turnos" && action==="editar_any") ||
      (section==="ciclos" && action==="editar_any")
    );
  };
  const calls=[];
  w.client={rpc:async(name,args)=>{
    calls.push({name,args});
    if(name==="bc_whatsapp_redirects_get"){
      return {data:admin?{...fixtureLinks}:{transferencia:fixtureLinks.transferencia},error:null};
    }
    if(name==="bc_whatsapp_redirects_set") return {data:args.p_links,error:null};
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

test("admin can edit four group destinations, validate links and persist through the protected RPC",async()=>{
  const {dom,w,d,calls}=createApp({admin:true});
  try{
    await w.bcWhatsAppRedirectsRefresh();
    const card=d.querySelector(".bc-admin-wa-redirections");
    assert.ok(card,"admin redirection card should render");
    assert.equal(card.querySelectorAll("[data-bc-wa-route]").length,4);

    const invalid=card.querySelector('[data-bc-wa-route="transferencia"]');
    assert.equal(w.bcWhatsAppRedirectsValidate(fixtureLinks.transferencia),true);
    assert.equal(w.bcWhatsAppRedirectsValidate("http://chat.whatsapp.com/TransferGroup123456"),false);
    assert.equal(w.bcWhatsAppRedirectsValidate("https://chat.whatsapp.com.evil.test/TransferGroup123456"),false);
    assert.equal(w.bcWhatsAppRedirectsValidate("https://user@chat.whatsapp.com/TransferGroup123456"),false);
    assert.equal(w.bcWhatsAppRedirectsValidate("https://chat.whatsapp.com/short"),false);

    invalid.value="https://example.com/not-a-group";
    const form=card.querySelector("[data-bc-wa-admin-form]");
    form.dispatchEvent(new w.Event("submit",{bubbles:true,cancelable:true}));
    await new Promise(resolve=>setTimeout(resolve,0));
    assert.equal(calls.some(call=>call.name==="bc_whatsapp_redirects_set"),false);
    assert.match(card.querySelector("[data-bc-wa-admin-status]").textContent,/Revisa los enlaces/);

    invalid.value=fixtureLinks.transferencia;
    card.querySelector('[data-bc-wa-route="cambio_precio"]').value=fixtureLinks.cambio_precio;
    card.querySelector('[data-bc-wa-route="reporte_jornada"]').value=fixtureLinks.reporte_jornada;
    card.querySelector('[data-bc-wa-route="correcciones_inventario"]').value=fixtureLinks.correcciones_inventario;
    form.dispatchEvent(new w.Event("submit",{bubbles:true,cancelable:true}));
    await new Promise(resolve=>setTimeout(resolve,0));
    assert.equal(calls.filter(call=>call.name==="bc_whatsapp_redirects_set").length,1);
    assert.match(card.querySelector("[data-bc-wa-admin-status]").textContent,/guardadas/);
    const snapshot=w.bcWhatsAppRedirectsSnapshot();\n    Object.keys(fixtureLinks).forEach(key=>assert.equal(snapshot[key],fixtureLinks[key]));
  }finally{dom.window.close();}
});

test("admin share actions copy the message and send the exact configured group to the native bridge",async()=>{
  const {dom,w,d}=createApp({admin:true});
  const nativeCalls=[];
  try{
    await w.bcWhatsAppRedirectsRefresh();
    w.BcNativeWhatsApp={postMessage:raw=>nativeCalls.push(JSON.parse(raw))};
    const panel=d.createElement("div");
    panel.innerHTML='<a href="#" data-bc-whatsapp-share="transferencia" data-bc-whatsapp-text="📥 Entradas · Cueva">Compartir</a><small data-bc-whatsapp-status role="status"></small>';
    d.body.appendChild(panel);
    const event=click(w,panel.querySelector("a"));
    assert.equal(event.defaultPrevented,true);
    assert.deepEqual(nativeCalls,[{
      action:"open-group",
      url:fixtureLinks.transferencia,
      text:"📥 Entradas · Cueva"
    }]);
    assert.match(panel.querySelector("[role=status]").textContent,/Abriendo el grupo/);
  }finally{dom.window.close();}
});

test("price, shift-report and inventory-correction share buttons map to their own group",async()=>{
  const {dom,w,d}=createApp({admin:true});
  const nativeCalls=[];
  try{
    await w.bcWhatsAppRedirectsRefresh();
    w.BcNativeWhatsApp={postMessage:raw=>nativeCalls.push(JSON.parse(raw))};
    const price=d.createElement("section");
    price.id="bc-jpc-share-message";
    price.innerHTML='<textarea>Precio actualizado</textarea><a href="#" data-share-wa>Abrir grupo</a><p role="status"></p>';
    d.body.appendChild(price);
    const report=d.createElement("section");
    report.className="bc7-checklist-modal";
    report.innerHTML='<pre data-bc7-report-text>Reporte del turno completo</pre><a href="#" data-bc7-report-whatsapp>Compartir reporte</a><p data-bc7-report-status role="status"></p>';
    d.body.appendChild(report);
    const correction=d.createElement("div");
    correction.innerHTML='<a href="whatsapp://send?text=Correcciones%20de%20inicio%0A%0APastel%202%20%E2%86%92%203">Compartir correcciones por WhatsApp</a>';
    d.body.appendChild(correction);

    for(const a of [price.querySelector("a"),report.querySelector("a"),correction.querySelector("a")]){
      const event=click(w,a);
      assert.equal(event.defaultPrevented,true);
    }
    assert.deepEqual(nativeCalls,[
      {action:"open-group",url:fixtureLinks.cambio_precio,text:"Precio actualizado"},
      {action:"open-group",url:fixtureLinks.reporte_jornada,text:"Reporte del turno completo"},
      {action:"open-group",url:fixtureLinks.correcciones_inventario,text:"Correcciones de inicio\n\nPastel 2 → 3"}
    ]);
  }finally{dom.window.close();}
});

test("non-admin users cannot see settings and receive only permission-scoped routes",async()=>{
  const permissions=(section,action)=>
    (section==="transferencias" && ["ver","crear"].includes(action));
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
