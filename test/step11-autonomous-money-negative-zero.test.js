"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
const source=fs.readFileSync("public/js/core.js","utf8");
const code=source.match(/^function money\(n\)[^\r\n]+/m)?.[0];
test("production money normalizes negative zero without losing grouping or rounding",()=>{
  assert.ok(code);
  const money=vm.runInNewContext(code+";money");
  for(const n of [-0,-0.001,0,0.0049,NaN,Infinity,"abc"])assert.equal(money(n),"0.00");
  assert.equal(money(-0.005),"-0.01");
  assert.equal(money(0.005),"0.01");
  assert.equal(money(-12.345),"-12.35");
  assert.equal(money(1234567.89),"1\u202f234\u202f567.89");
  assert.equal(money(-1234567.89),"-1\u202f234\u202f567.89");
});
