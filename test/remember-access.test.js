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
  assert.equal((native.match(/addWebMessageListener/g)||[]).length,3);
  assert.match(native,/BcNativeWhatsApp/);
  assert.match(native,/!isMainFrame\|\|!local\(sourceOrigin\)/);
  assert.match(native,/manager.commit\(\)/);
});

test("native autofill promise settles only after commit acknowledgment or timeout",async()=>{
  const bridge={postMessage(){}};
  const f=fixture({window:{BcNativeAutofill:bridge}});
  f.checkbox.checked=true;
  let resolved=false;
  const p=f.remember("qa-user","qa-pass").then(()=>{resolved=true;});
  await Promise.resolve();assert.equal(resolved,false);assert.deepEqual(f.calls,[]);
  bridge.onmessage({data:"finished"});await p;
  assert.equal(resolved,true);assert.deepEqual(f.calls,["clear"]);
  f.timers[0]();assert.deepEqual(f.calls,["clear"]);
  const g=fixture({window:{BcNativeAutofill:{postMessage(){}}}});
  g.checkbox.checked=true;const pending=g.remember("qa-user","qa-pass");
  g.timers[0]();await pending;assert.deepEqual(g.calls,["clear"]);
});
test("SIGNED_IN cannot hide the form until the Android remember gate is released",()=>{
  const start=auth.indexOf("let _bcNativeRememberGate = null;");
  const end=auth.indexOf("// No descartar una sesión",start);
  const appStart=auth.indexOf("function showApp(session) {");
  const appEnd=auth.indexOf("  const metadata = session.user.app_metadata",appStart);
  assert.ok(start>=0&&end>start&&appStart>=0&&appEnd>appStart);
  const seen=[];
  const w={BcNativeAutofill:{postMessage(){}}};
  const ctx={window:w,_bcLegacyRecoveryRejected:false,_bcRecoveryMode:false,_bcAuthSessionDiscovered:false,seen};
  vm.runInNewContext(auth.slice(start,end)+auth.slice(appStart,appEnd)+"seen.push(session.user.id);}",ctx);
  const s={user:{id:"qa-user"}};
  const gate=ctx.bcBeginNativeRememberGate(s,{checked:true});
  ctx.showApp(s);assert.deepEqual(seen,[]);assert.equal(gate.session,s);
  ctx.bcFinishNativeRememberGate(gate,s);assert.deepEqual(seen,["qa-user"]);
  ctx.bcFinishNativeRememberGate(gate,s);assert.deepEqual(seen,["qa-user"]);
  const cancelled=ctx.bcBeginNativeRememberGate(s,{checked:true});
  ctx.showApp({user:{id:"other"}});assert.deepEqual(seen,["qa-user","other"]);
  ctx.bcFinishNativeRememberGate(cancelled,s);assert.deepEqual(seen,["qa-user","other"]);
  assert.equal(ctx.bcBeginNativeRememberGate(s,{checked:false}),null);
  assert.match(auth,/function showLogin\(\) \{\s*_bcNativeRememberGate = null;/);
  const login=auth.slice(auth.indexOf('safeInit("login",'),auth.indexOf('safeInit("password-recovery-request",'));
  assert.ok(login.indexOf("rememberGate = bcBeginNativeRememberGate")<login.indexOf("await client.auth.setSession"));
  assert.ok(login.indexOf("await bcRememberLoginAccess")<login.indexOf("bcFinishNativeRememberGate(rememberGate, committedSession)"));
});

test("explicit native provider receives only an opted-in successful login request, never local password storage",async()=>{
  const messages=[];const bridge={postMessage:v=>messages.push(JSON.parse(v))};
  const f=fixture({window:{BcNativeCredentialSave:bridge,BcNativeAutofill:{postMessage(){throw Error("legacy should not run");}}}});
  f.init();f.remember("fixture-user","fixture-only");
  assert.equal(messages.length,0);
  f.checkbox.checked=true;
  const p=f.remember("fixture-user","fixture-only");
  assert.deepEqual(messages,[{action:"save-after-login",id:"fixture-user",password:"fixture-only"}]);
  assert.deepEqual([...f.entries],[[KEY,"fixture-user"]]);
  assert.equal(f.calls.length,1);
  bridge.onmessage({data:"requested"});await p;
  assert.equal(f.calls.length,2);
  f.timers[0]();assert.equal(f.calls.length,2);
});
test("provider rejection and absent native response cannot block ordinary login",async()=>{
  for(const reply of ["rejected",null]){
    const bridge={postMessage(){}};
    const f=fixture({window:{BcNativeCredentialSave:bridge}});
    f.checkbox.checked=true;const p=f.remember("fixture-user","fixture-only");
    if(reply)bridge.onmessage({data:reply});else f.timers[0]();
    await p;assert.deepEqual(f.calls,["clear"]);
  }
});
test("native retrieval requires a real gesture, a trusted local document and does not submit",()=>{
  const mgr=fs.readFileSync(path.join(root,"android/app/src/main/java/dev/robvg9/battlecruiser/NativePasswordManager.java"),"utf8");
  assert.match(native,/local\(uri\) && "\/__bc_native_credentials__"\.equals\(uri\.getPath\(\)\)[\s\S]*?request\.hasGesture\(\)[\s\S]*?requestSavedPassword\(\)/);
  assert.match(native,/generation != documentGeneration \|\| !trustedLoginDocument\(\)/);
  assert.match(native,/view!=web \|\| !isMainFrame \|\| !local\(sourceOrigin\) \|\| !trustedLoginDocument\(\)/);
  assert.match(native,/b\.disabled\|\|p\.value\)return/);
  assert.match(mgr,/new CreatePasswordRequest\(id, password, null, false, false\)/);
  assert.match(mgr,/new GetPasswordOption\(Collections\.emptySet\(\), false, Collections\.emptySet\(\)\)/);
  assert.doesNotMatch(mgr,/SharedPreferences|FileOutputStream|android\.util\.Log|System\.out/);
  assert.match(auth,/link\.href = "\/__bc_native_credentials__"/);
});
