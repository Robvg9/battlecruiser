"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const AUTH = fs.readFileSync(path.join(__dirname, "..", "public", "js", "auth.js"), "utf8");
const START = AUTH.indexOf("async function actualizarApp(btn) {");
const END = AUTH.indexOf('\nsafeInit("actualizar-app-login"', START);

assert.ok(START >= 0 && END > START, "auth.js debe contener el único helper de actualización de app");
const UPDATE_SOURCE = AUTH.slice(START, END).trim();

function createHarness(online=true, fail=false) {
  const removed=[],unregistered=[],events=[];
  let updates=0;
  const registration={waiting:{state:"installed"},update:async()=>{updates++;if(fail)throw Error("network unavailable");},unregister:async()=>unregistered.push("shell")};
  const caches={delete:async name=>removed.push(name)};
  const win={dispatchEvent:event=>events.push(event),caches};
  const nav={onLine:online,serviceWorker:{getRegistration:async()=>registration}};
  const update=new Function("window","navigator","caches","CustomEvent","setTimeout","return ("+UPDATE_SOURCE+");")(win,nav,caches,class{constructor(type,options){this.type=type;this.detail=options.detail;}},()=>0);
  return {update,button:{disabled:false,textContent:"Comprobar actualizaciones"},removed,unregistered,events,get updates(){return updates;}};
}

test("Paso 4 RWHT 006: comprueba nueva versión sin destruir la anterior",async()=>{
  const h=createHarness();
  assert.equal(await h.update(h.button),true);
  assert.equal(h.updates,1);
  assert.deepEqual(h.unregistered,[]);
  assert.deepEqual(h.removed,[]);
  assert.equal(h.events[0].type,"bc:pwa-update-ready");
  assert.equal(h.button.disabled,false);
});
test("Paso 4 RWHT 006: offline o red débil conserva el shell",async()=>{
  for(const h of [createHarness(false),createHarness(true,true)]){
    assert.equal(await h.update(h.button),false);
    assert.deepEqual(h.removed,[]);assert.deepEqual(h.unregistered,[]);
    assert.deepEqual(h.events,[]);assert.equal(h.button.disabled,false);
  }
});

test("Paso 4 RWHT 006: el botón de login está vinculado al helper único de actualización", () => {
  assert.match(
    AUTH,
    /safeInit\("actualizar-app-login",\s*\(\)\s*=>\s*\{\s*const btn = document\.getElementById\("update-app-btn-login"\);\s*if \(btn\) btn\.addEventListener\("click", \(\) => actualizarApp\(btn\)\);/
  );
});
