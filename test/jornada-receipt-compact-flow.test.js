"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");

const ui=fs.readFileSync("public/js/bc7-jornada-ui.js","utf8");

test("physical receipt has two direct choices without duplicate confirmations or observation",()=>{
  assert.match(ui,/¿Contaste la mercancía\?/);
  assert.match(ui,/data-bc7-receive-mode="fast"[\s\S]*?Todo coincide/);
  assert.match(ui,/data-bc7-receive-mode="diff"[\s\S]*?Registrar diferencias/);
  assert.match(ui,/await saveReceipt\(form,modeBtn\)/);
  assert.match(ui,/p_observacion:null/);
  assert.doesNotMatch(ui,/data-bc7-receive-attest-fast|data-bc7-receive-attest-diff|data-bc7-receive-note|data-bc7-receive-summary/);
  assert.doesNotMatch(ui,/Guardar recepción física/);
});

test("difference receipt still preserves unchanged delivery quantities and requires amounts for selected products",()=>{
  assert.match(ui,/if\(!marked\)return \{producto_id:l\.producto_id,cantidad:Number\(l\.cantidad_declarada\)\}/);
  assert.match(ui,/Cada producto seleccionado requiere una cantidad física válida/);
  assert.match(ui,/data-bc7-receive-continue/);
  assert.match(ui,/data-bc7-receive-count/);
  const numericLine=ui.split("\n").find(line=>line.includes("if(!/^")&&line.includes(".test(raw)"));
  assert.ok(numericLine,"the physical quantity validation pattern must be present");
  const regexSource=numericLine.slice(numericLine.indexOf("if(!")+4,numericLine.indexOf(".test(raw)"));
  const acceptsQuantity=new Function("return "+regexSource)();
  assert.equal(acceptsQuantity.test("12"),true);
  assert.equal(acceptsQuantity.test("12.5"),true);
  assert.equal(acceptsQuantity.test("12.345"),true);
  assert.equal(acceptsQuantity.test("12.3456"),false);
  assert.equal(acceptsQuantity.test("abc"),false);
});

test("receipt errors are translated as inventory receipt errors, not scheduling conflicts",()=>{
  assert.match(ui,/friendlyError\(e,'receive'\)/);
  assert.match(ui,/context==='receive'&&code==='23514'/);
});
