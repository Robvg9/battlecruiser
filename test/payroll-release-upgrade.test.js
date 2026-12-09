"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
test("Payroll release is strictly newer than the installed 9.5.221 and serves updated modules",()=>{
 const app=fs.readFileSync("public/app.js","utf8"),sw=fs.readFileSync("public/service-worker.js","utf8"),html=fs.readFileSync("public/index.html","utf8");
 const v=app.match(/const VERSION="(\d+\.\d+\.\d+)"/)[1],a=v.split(".").map(Number),b=[9,5,221];
 assert.ok(a[0]>b[0]||a[0]===b[0]&&(a[1]>b[1]||a[1]===b[1]&&a[2]>b[2]));
 assert.ok(sw.includes('BC_SW_VERSION = "'+v+'"'));assert.ok(html.includes('app.js?v='+v));
 assert.match(app,/\["payroll-bridge\.js","1\.6"\]/);assert.match(app,/\["payroll-economic\.js","1\.3"\]/);
 assert.match(sw,/payroll-bridge\.js\?v=1\.6/);assert.match(sw,/payroll-economic\.js\?v=1\.3/);
 assert.match(fs.readFileSync("public/js/payroll-bridge.js","utf8"),/data-bcpay-tab/);
 assert.match(fs.readFileSync("public/js/payroll-economic.js","utf8"),/turnos','editar_any'/);
});
