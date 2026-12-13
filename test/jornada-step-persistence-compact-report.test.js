"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const ui=fs.readFileSync("public/js/bc7-jornada-ui.js","utf8"),picker=fs.readFileSync("public/js/product-select-search.js","utf8");
test("individual cash saves do not dismiss the worker step",()=>{const code=ui.slice(ui.indexOf("async function saveCashDaysWorkspace"),ui.indexOf("async function saveAdminCashDeclaration"));assert.doesNotMatch(code,/finishWorkerQuick\(/);assert.match(code,/renderCashDaysWorkspace\(state.detail\)/);});
test("record steps use hidden composers and refresh after save",()=>{assert.match(ui,/Nuevo gasto/);assert.match(ui,/Nueva reinversión/);assert.match(ui,/Nueva baja/);assert.match(ui,/composer\.hidden=true;composer\.open=false/);assert.match(ui,/await keepStepAfterSave\(form/);assert.match(ui,/Cerrar paso de esta jornada/);});
test("shared picker overlays Jornada and quick portal",()=>{assert.match(picker,/setProperty\('z-index','2147483000','important'\)/);assert.match(ui,/e\.defaultPrevented\|\|document\.body\.classList\.contains\('bc-product-picker-open'\)/);});
