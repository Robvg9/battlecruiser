"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");

const ui=fs.readFileSync(path.join(__dirname,"..","public","js","bc7-jornada-ui.js"),"utf8");

test("Jornada liquidation explains exact pending in-period transfer attribution",()=>{
  const start=ui.indexOf("function renderInventorySettlement");
  const end=ui.indexOf("\n  function financeReviewText",start);
  assert.notEqual(start,-1,"inventory settlement renderer must exist");
  assert.notEqual(end,-1,"inventory settlement renderer boundary must exist");
  const renderer=ui.slice(start,end);
  assert.match(renderer,/pending\.transferencias_entrada_periodo/);
  assert.match(renderer,/entradas_transferencia_periodo_pendientes/);
  assert.match(renderer,/líneas de transferencias recibidas dentro del período siguen sin atribuir/);
  assert.match(renderer,/Entradas pendientes de atribución/);
});
