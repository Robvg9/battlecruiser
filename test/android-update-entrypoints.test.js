"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { JSDOM } = require("jsdom");
const html = fs.readFileSync("public/index.html","utf8");
const native = fs.readFileSync("android/app/src/main/java/dev/robvg9/battlecruiser/MainActivity.java","utf8");
const auth = fs.readFileSync("public/js/auth.js","utf8");

test("native login and Preferences use the identical trusted native update route, without PWA handlers", async () => {
  const {nativeUpdateEntrypoints} = await import("../android/update-entrypoints.mjs");
  const dom = new JSDOM(nativeUpdateEntrypoints(html), {url:"https://battlecruiser.robvg9.workers.dev/"});
  try {
    const doc=dom.window.document;
    const a=doc.querySelector("#login-form #bc-native-update-login");
    const b=doc.querySelector("#tab-preferencias #bc-native-update-settings a");
    assert.equal(a.tagName,"A");
    assert.equal(a.getAttribute("href"),"/__bc_native_updates__");
    assert.equal(b.getAttribute("href"),a.getAttribute("href"));
    assert.equal(a.origin,"https://battlecruiser.robvg9.workers.dev");
    assert.equal(a.target,"");
    assert.equal(doc.querySelectorAll("#update-app-btn-login,#bc-pwa-update-btn,#bc-pwa-update-settings").length,0);
    assert.equal(doc.querySelectorAll('a[href="/__bc_native_updates__"]').length,2);
    assert.match(native,/local\(uri\) && "\/__bc_native_updates__"\.equals\(uri\.getPath\(\)\)/);
    assert.match(native,/request\.hasGesture\(\)[\s\S]*?showUpdateMenu\(\)/);
    assert.throws(()=>nativeUpdateEntrypoints(html.replace('id="update-app-btn-login"','id="missing"')),/anchor/);
  } finally {dom.window.close();}
});
test("browser has manual update in login and Preferences, never the native URL", () => {
  const dom = new JSDOM(html);
  try {
    const d=dom.window.document;
    assert.equal(d.querySelector("#login-form #update-app-btn-login").tagName,"BUTTON");
    assert.equal(d.querySelector("#tab-preferencias #bc-pwa-update-btn").tagName,"BUTTON");
    assert.equal(d.querySelectorAll('a[href="/__bc_native_updates__"]').length,0);
    assert.match(auth,/getElementById\("bc-pwa-update-btn"\)[\s\S]*?actualizarApp\(updateAppBtn\)/);
  } finally {dom.window.close();}
});
