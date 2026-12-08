"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const vm=require("node:vm");
const root=path.join(__dirname,"..");
const auth=fs.readFileSync(path.join(root,"public/js/auth.js"),"utf8");
const helper=auth.slice(auth.indexOf("const BC_REMEMBERED_USERNAME_KEY"),auth.indexOf('safeInit("login",'));
const html=fs.readFileSync(path.join(root,"public/index.html"),"utf8");
const native=fs.readFileSync(path.join(root,"android/app/src/main/java/dev/robvg9/battlecruiser/MainActivity.java"),"utf8");
const KEY="bc-remembered-username-v1";
function fixture(extra={}) {
  const entries=new Map(), calls=[], timers=[];
  const win={localStorage:{getItem:k=>entries.get(k)||null,setItem:(k,v)=>entries.set(k,v),removeItem:k=>entries.delete(k)},setTimeout:f=>timers.push(f),...extra.window};
  const sandbox={window:win,navigator:extra.navigator||{},Promise};
  vm.runInNewContext(helper,sandbox);
  const checkbox={checked:false,addEventListener:(type,fn)=>{checkbox.change=fn;}};
  const input={value:""};
  return {entries,calls,timers,win,checkbox,input,init:()=>sandbox.bcInitRememberAccess(input,checkbox),remember:(u,p)=>sandbox.bcRememberLoginAccess(u,p,checkbox,()=>calls.push("clear"))};
}
test("remembered username is opt-in; BattleCruiser never writes a raw password",()=>{
  const f=fixture();
  f.init();assert.equal(f.checkbox.checked,false);
  f.remember("qa-user","synthetic-password");assert.equal(f.entries.size,0);
  f.checkbox.checked=true;f.remember("qa-user","synthetic-password");
  assert.deepEqual([...f.entries],[[KEY,"qa-user"]]);
  f.input.value="";f.init();assert.equal(f.input.value,"qa-user");assert.equal(f.checkbox.checked,true);
  f.checkbox.checked=false;f.checkbox.change();assert.equal(f.entries.size,0);
  assert.equal(f.calls.length,2);
});
test("supported browser manager receives a credential only after opt-in",()=>{
  const offered=[];
  const f=fixture({window:{PasswordCredential:function(v){this.id=v.id;this.password=v.password;}},navigator:{credentials:{store(c){offered.push(c);return Promise.resolve(c);}}}});
  f.init();f.remember("qa-user","qa-pass");assert.equal(offered.length,0);
  f.checkbox.checked=true;f.remember("qa-user","qa-pass");
  assert.equal(offered.length,1);assert.equal(offered[0].id,"qa-user");assert.equal(offered[0].password,"qa-pass");
  assert.deepEqual([...f.entries],[[KEY,"qa-user"]]);
});
test("native autofill gets a non-secret event, waits for acknowledgment, and clears once",()=>{
  const sent=[];const bridge={postMessage:v=>sent.push(v)};
  const f=fixture({window:{BcNativeAutofill:bridge}});
  f.init();f.checkbox.checked=true;f.remember("qa-user","qa-pass");
  assert.deepEqual(sent,["login-success"]);assert.equal(f.calls.length,0);
  bridge.onmessage({data:"finished"});assert.deepEqual(f.calls,["clear"]);
  f.timers[0]();assert.deepEqual(f.calls,["clear"]);assert.equal(bridge.onmessage,null);
});
test("blocked storage or missing manager does not prevent login",()=>{
  const f=fixture({window:{localStorage:{getItem(){throw Error("blocked");},setItem(){throw Error("blocked");},removeItem(){throw Error("blocked");}}}});
  f.init();f.checkbox.checked=true;assert.doesNotThrow(()=>f.remember("qa-user","qa-pass"));assert.deepEqual(f.calls,["clear"]);
});
test("login markup, server success ordering and native origin restrictions remain explicit",()=>{
  assert.match(html,/<form id="login-form"[^>]*method="post" action="about:blank"/);
  assert.match(html,/<input id="email" name="username"[^>]*autocomplete="username"/);
  assert.match(html,/<input id="password" name="password"[^>]*autocomplete="current-password"/);
  assert.match(html,/id="bc-remember-access" type="checkbox"/);
  const login=auth.slice(auth.indexOf('safeInit("login",'),auth.indexOf('safeInit("password-recovery-request",'));
  assert.ok(login.indexOf("if (errorSesion)")<login.indexOf("bcRememberLoginAccess(nombreUsuario"));
  assert.equal((native.match(/addWebMessageListener/g)||[]).length,1);
  assert.match(native,/!isMainFrame\|\|!local\(sourceOrigin\)/);
  assert.match(native,/manager.commit\(\)/);
});
