"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const {JSDOM}=require("jsdom");
const source=fs.readFileSync("public/js/m75-productos-ui-compacto.js","utf8");
const products=fs.readFileSync("public/js/productos.js","utf8");
test("category picker reads canonical lexical cache rather than empty legacy window cache",()=>{
 const start=source.indexOf("  function categoryCatalogCache()");
 const end=source.indexOf("  function ensureToolbar()",start);
 const dom=new JSDOM('<select id="bc-productos-categoria-filter"></select><div id="lista-productos"><div data-ctx-tipo="producto" data-ctx-id="a"></div><div data-ctx-tipo="producto" data-ctx-id="b"></div></div>',{runScripts:"outside-only"});
 try {
 const w=dom.window;w._cache={categorias:[],productos:[]};
 const functions=w.eval('const _cache={categorias:[{id:"c",nombre:"Bebidas"}],productos:[{id:"a",categoria_id:"c"},{id:"b",categoria_id:"d"}]};'+source.slice(start,end)+";({refreshCategoryOptions,applyCategoryFilter})");
 const select=w.document.querySelector("select");functions.refreshCategoryOptions(select);
 assert.equal(select.options.length,2);select.value="c";functions.applyCategoryFilter();
 assert.equal(w.document.querySelector('[data-ctx-id="a"]').classList.contains("bc-category-hidden"),false);
 assert.equal(w.document.querySelector('[data-ctx-id="b"]').classList.contains("bc-category-hidden"),true);
 }finally{dom.window.close();}
});
test("catalog refresh persists fetched categories and updates picker after rows render",()=>{
 assert.match(products,/_cache\.categorias = categorias;/);
 assert.match(products,/renderProductosLista\(\);\s*if\(typeof window\.__BCM75_apply === "function"\)window\.__BCM75_apply\(\);/);
});
