"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const ui=fs.readFileSync(path.join(__dirname,"../public/js/bc7-jornada-ui.js"),"utf8");
const owner=fs.readFileSync(path.join(__dirname,"../public/js/jornada-owner-review.js"),"utf8");
test("initial corrections report only differing confirmed quantities, including zero",()=>{
 const start=ui.indexOf("function initialCorrectionsText"),end=ui.indexOf("function initialCorrectionsShareHtml",start);
 const format=new Function("arr","qty",ui.slice(start,end)+";return initialCorrectionsText")(x=>Array.isArray(x)?x:[],String);
 assert.equal(format([{nombre:"Bombón",cantidad_declarada:20,cantidad_recibida:37},{nombre:"Sésamo",cantidad_declarada:50,cantidad_recibida:32},{nombre:"Igual",cantidad_declarada:3,cantidad_recibida:3},{nombre:"Cero",cantidad_declarada:2,cantidad_recibida:0}]),"Correcciones de inicio\n\nBombón 20 → 37\nSésamo 50 → 32\nCero 2 → 0");
 assert.equal(format([{nombre:"Igual",cantidad_declarada:3,cantidad_recibida:3},{nombre:"Sin conteo",cantidad_declarada:3,cantidad_recibida:null}]),"");
});
test("validation warnings link to the existing audited values editor",()=>{
 assert.match(owner,/data-bcjr-open-values data-session/);
 assert.match(owner,/Indicar precio real/);
 assert.match(owner,/Indicar costo de compra/);
 assert.match(owner,/\+fixPanel\+/);
});