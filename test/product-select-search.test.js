"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const root=path.join(__dirname,".."),source=fs.readFileSync(path.join(root,"public/js/product-select-search.js"),"utf8"),manager=fs.readFileSync(path.join(root,"public/js/bc-modal-manager.js"),"utf8");
test("product selects use one modal search and keep the native select contract",async()=>{
 const {JSDOM}=require("jsdom");
 const dom=new JSDOM(`<!doctype html><body><label><span>Producto</span><select id="trf-producto"><option value="" disabled selected>Producto</option><option value="juice">Jugo La Estancia</option><option value="water">Agua</option></select></label><label><span>Producto</span><select id="bc-baja-producto-1"><option value="">Producto</option><option value="coffee">Café</option></select></label><label><span>Categoría</span><select id="prod-categoria"><option value="">Categoría</option><option value="bebidas">Bebidas</option></select></label><label><span>Almacén de origen</span><select id="mov-multiple-origen"><option value="">Origen</option><option value="a">Almacén Central</option><option value="b">La Cueva</option></select></label><label><span>Almacén de destino</span><select id="mov-multiple-destino"><option value="">Destino</option><option value="a">Almacén Central</option><option value="b">La Cueva</option></select></label><input id="venta-producto-buscar"><select id="venta-producto"><option value="">Producto</option></select><section id="tab-compras"><div class="compra-cabecera"><div><label>Almacén destino</label><select id="compra-multiple-almacen"><option value="">Seleccionar</option><option value="w1">Almacén Central</option></select></div></div><div class="compra-linea-editor"><select id="compra-multiple-producto" aria-label="Producto"><option value="">Producto</option><option value="p1">Arroz</option></select><select id="compra-multiple-presentacion" aria-label="Unidad o presentación"><option value="">Unidad base</option><option value="u1">Saco · ×25</option></select></div></section></body>`,{runScripts:"outside-only"});
 try{
  dom.window.eval(manager);dom.window.eval(source);const select=dom.window.document.getElementById("trf-producto"),field=select.parentElement;
  assert.ok(field.querySelector(".bc-product-picker-trigger"));assert.equal(field.querySelectorAll("input").length,0);
  assert.ok(select.classList.contains("bc-product-picker-native-select"));
  assert.equal(dom.window.document.querySelectorAll("#bc-product-picker-modal").length,0,"the shared modal is created on demand");
  field.querySelector("button").click();const modal=dom.window.document.getElementById("bc-product-picker-modal");
  assert.equal(dom.window.document.querySelectorAll("#bc-product-picker-modal").length,1);assert.equal(modal.hidden,false);assert.equal(modal.style.zIndex,"2147483000");
  const search=modal.querySelector("#bc-product-picker-search");search.value="jugo";search.dispatchEvent(new dom.window.Event("input",{bubbles:true}));
  assert.equal(modal.querySelectorAll(".bc-product-picker-result").length,1);
  modal.querySelector(".bc-product-picker-result").click();assert.equal(select.value,"juice");assert.equal(modal.hidden,true);
  assert.equal(field.querySelector("button").textContent,"Jugo La Estancia");
  assert.ok(dom.window.document.getElementById("bc-baja-producto-1").parentElement.querySelector(".bc-product-picker-trigger"));
  const origin=dom.window.document.getElementById("mov-multiple-origen"),originField=origin.parentElement;
  assert.ok(originField.querySelector(".bc-product-picker-trigger"),"warehouse selects use the same searchable picker");
  originField.querySelector("button").click();
  assert.equal(modal.querySelector("#bc-product-picker-title").textContent,"Elegir almacén");
  search.value="cueva";search.dispatchEvent(new dom.window.Event("input",{bubbles:true}));
  assert.equal(modal.querySelectorAll(".bc-product-picker-result").length,1);
  modal.querySelector(".bc-product-picker-result").click();assert.equal(origin.value,"b");
  assert.equal(originField.querySelector("button").textContent,"La Cueva");
  const category=dom.window.document.querySelector("#prod-categoria"),categoryField=category.parentElement;
  assert.ok(categoryField.querySelector(".bc-product-picker-trigger"),"all entity selectors share the chooser");
  categoryField.querySelector("button").click();
  assert.equal(modal.querySelector("#bc-product-picker-title").textContent,"Elegir categoría");
  search.value="bebidas";search.dispatchEvent(new dom.window.Event("input",{bubbles:true}));
  assert.equal(modal.querySelectorAll(".bc-product-picker-result").length,1);
  modal.querySelector(".bc-product-picker-result").click();assert.equal(category.value,"bebidas");
  assert.equal(dom.window.document.querySelector("#venta-producto").closest(".bc-product-picker-field"),null);
  const purchaseProduct=dom.window.document.getElementById("compra-multiple-producto"),purchaseProductField=purchaseProduct.parentElement;
  assert.ok(purchaseProductField.classList.contains("bc-product-picker-field--purchase"));
  assert.equal(purchaseProductField.querySelector(".bc-product-picker-field-label").textContent,"Producto");
  const purchaseTrigger=purchaseProductField.querySelector(".bc-product-picker-trigger");
  purchaseTrigger.click();
  assert.equal(modal.querySelector("#bc-product-picker-title").textContent,"Elegir producto");
  assert.equal(dom.window.document.activeElement.id,"bc-product-picker-search");
  assert.equal(purchaseTrigger.getAttribute("aria-expanded"),"true");
  const escape=new dom.window.KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true});
  search.dispatchEvent(escape);
  assert.equal(modal.hidden,true,"Escape is handled by the shared modal manager");
  assert.equal(dom.window.document.activeElement,purchaseTrigger,"focus returns to the exact purchase control");
  assert.equal(purchaseTrigger.getAttribute("aria-expanded"),"false");
  const purchaseUnit=dom.window.document.getElementById("compra-multiple-presentacion"),unitField=purchaseUnit.parentElement;
  assert.ok(unitField.classList.contains("bc-product-picker-field--purchase"));
  assert.equal(unitField.querySelector(".bc-product-picker-field-label").textContent,"Unidad base");
  unitField.querySelector(".bc-product-picker-trigger").click();
  assert.equal(modal.querySelector("#bc-product-picker-title").textContent,"Elegir unidad base");
  assert.match(modal.querySelector(".bc-product-picker-status").textContent,/1 unidad$/);
  modal.querySelector(".bc-product-picker-result").click();
  assert.equal(purchaseUnit.value,"u1");
  assert.equal(modal.hidden,true);
  assert.match(dom.window.document.getElementById("bc-purchase-picker-ux-style").textContent,/grid-column:1\/-1/);

 }finally{dom.window.close();}
});
test("module and cache manifest are versioned together",()=>{
 const app=fs.readFileSync(path.join(root,"public/app.js"),"utf8"),sw=fs.readFileSync(path.join(root,"public/service-worker.js"),"utf8");
 assert.match(app,/\["product-select-search\.js","2\.8"\]/);assert.match(sw,/product-select-search\.js\?v=2\.8/);assert.match(sw,/bajas-multiple\.js\?v=1\.9/);
});
test("warehouse and receiver pickers leave the keyboard closed, product search retains focus",()=>{
 const {JSDOM}=require("jsdom");
 const dom=new JSDOM('<body>'+["mov-multiple-origen","mov-multiple-destino","mov-multiple-recibido-por","trf-producto"].map(id=>'<label><select id="'+id+'"><option value="">Elegir</option><option value="1">Opción 1</option><option value="2">Opción 2</option></select></label>').join("")+'</body>',{runScripts:"outside-only"});
 try{const w=dom.window,d=w.document;w.eval(manager);w.eval(source);
  for(const id of ["mov-multiple-origen","mov-multiple-destino","mov-multiple-recibido-por","trf-producto","mov-multiple-origen"]){
   const select=d.getElementById(id);select.parentElement.querySelector("button").click();
   const search=d.getElementById("bc-product-picker-search"),modal=d.getElementById("bc-product-picker-modal");
   assert.equal(d.activeElement===search,id==="trf-producto",id);
   assert.equal(modal.querySelectorAll(".bc-product-picker-result").length,2);
   if(id!=="trf-producto"){search.focus();assert.equal(d.activeElement,search);}
   modal.querySelector(".bc-product-picker-result").click();assert.equal(select.value,"1");assert.equal(modal.hidden,true);
  }
 }finally{dom.window.close();}
});

test("personnel chooser distinguishes missing catalog from search mismatch and blocks disabled selectors",async()=>{
 const {JSDOM}=require("jsdom");
 const dom=new JSDOM('<body><label><select id="mov-multiple-recibido-por"><option value="">Sin copia local de responsables</option></select></label></body>',{runScripts:"outside-only"});
 try{
  const w=dom.window,d=w.document;w.eval(manager);w.eval(source);
  const select=d.querySelector("select"),trigger=select.parentElement.querySelector("button");
  trigger.click();
  const modal=d.getElementById("bc-product-picker-modal");
  assert.equal(modal.querySelector("#bc-product-picker-title").textContent,"Elegir persona");
  assert.equal(modal.querySelector(".bc-product-picker-status").textContent,"Sin copia local de responsables");
  select.innerHTML='<option value="">Elegir</option><option value="1">Persona A</option>';
  await Promise.resolve();
  assert.equal(modal.querySelectorAll(".bc-product-picker-result").length,1);
  select.disabled=true;
  await Promise.resolve();
  assert.equal(modal.querySelectorAll(".bc-product-picker-result").length,0);
  assert.equal(trigger.disabled,true);
  w.__BC_PRODUCT_PICKER_CLOSE__();
  w.__BC_PRODUCT_PICKER_OPEN__(select,"generic");
  assert.equal(modal.hidden,true);
 }finally{dom.window.close();}
});

test("ranking filters never focus or show search; Todos is selectable inside categories",()=>{
 const {JSDOM}=require("jsdom");const dom=new JSDOM('<body><select id="bc-m42-top-sort" aria-label="Ordenar ranking de productos"><option value="a">Más ventas</option><option value="b">Más bajas</option></select><select id="bc-m73-ranking-sort"><option value="a">Más ventas</option></select><select id="bc-productos-categoria-filter" data-bc-allow-empty="1"><option value="">Todos</option><option value="bebidas" selected>Bebidas</option></select><select id="bc-pc-product"><option value="">Seleccionar</option><option value="beer">Cerveza</option></select></body>',{runScripts:"outside-only"});
 try{const w=dom.window,d=w.document;w.eval(manager);w.eval(source);
 for(const id of ["bc-m42-top-sort","bc-m73-ranking-sort"]){const sel=d.getElementById(id);sel.parentElement.querySelector("button").click();const search=d.getElementById("bc-product-picker-search");assert.equal(search.hidden,true);assert.equal(search.disabled,true);assert.notEqual(d.activeElement,search);w.__BC_PRODUCT_PICKER_CLOSE__();}
 const cat=d.getElementById("bc-productos-categoria-filter");cat.parentElement.querySelector("button").click();d.querySelector('[data-bc-product-value=""]').click();assert.equal(cat.value,"");assert.equal(cat.parentElement.querySelector("button").textContent,"Todos");
 d.getElementById("bc-pc-product").parentElement.querySelector("button").click();assert.equal(d.getElementById("bc-product-picker-search").hidden,false);assert.equal(d.activeElement.id,"bc-product-picker-search");
 }finally{dom.window.close();}
});
