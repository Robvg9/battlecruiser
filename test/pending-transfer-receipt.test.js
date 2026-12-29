"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const {JSDOM}=require("jsdom");
const src=fs.readFileSync("public/js/offline.js","utf8");
function setup(){
 const dom=new JSDOM('<section id="tab-pendientes" class="visible"><div id="lista-pendientes"></div><div id="pendiente-detalle" class="hidden"></div></section>',{runScripts:"outside-only",url:"https://battlecruiser.test/"});
 const w=dom.window;
 Object.defineProperty(w.navigator,"userAgent",{value:"Android test"});
 w._cache={almacenes:[],productos:[]};
 w.usuarioIdParaCola=()=>"owner-fixture";
 w.fechaHoraCompleta=()=> "09/12/2026, 08:29";
 w.ETIQUETA_TIPO_OP={transferencia:"Transferencia"};
 w.resumenOperacionPendiente=()=>"Resumen";
 w.eval(src.slice(src.indexOf("function etiquetaEstadoPanel("),src.indexOf("// Reintentar una operacion en REQUIERE_ATENCION")));
 return {dom,w,d:w.document};
}
const op={id:"operation-uuid",usuario_id:"owner-fixture",tipo:"transferencia",estado:"PENDIENTE",creado_en:"2026-12-09T13:29:00Z",intentos:0,idempotency_key:"secret-test-uuid",payload:{p_origen_id:"warehouse-A",p_destino_id:"warehouse-B",p_recibido_por:"receiver-id",p_lineas:[{producto_id:"product-1",cantidad:100},{producto_id:"product-2",cantidad:20}]},ui_summary:{origen:"Almacén Casa",destino:"Cafetería La Cueva",recibe:"Dependienta A",productos:["Nayara","Sorbetos"],precios_venta:[150,null]}};
test("pending transfer shows local names, receipt, quantities and no internal identifiers",()=>{
 const {dom,w,d}=setup();try{
 w.renderizarPanelPendientes([op]);w.mostrarDetalleOperacion(op);
 const visible=d.body.textContent;
 for(const name of ["Almacén Casa","Cafetería La Cueva","Dependienta A","Nayara","100 unidades","Sorbetos","20 unidades","Pendiente de sincronización"])assert.ok(visible.includes(name),name);
 for(const id of [op.id,op.idempotency_key,"product-1","receiver-id","idempotency_key","Intentos","Último intento","Todo sincronizado"])assert.ok(!visible.includes(id),id);
 const link=d.querySelector("[data-bc-pending-share] a");
 assert.equal(link.dataset.bcWhatsappShare,"transferencia");
 const msg=link.dataset.bcWhatsappText;
 assert.match(msg,/Pendiente de sincronización/);
 assert.match(msg,/- 100 Nayara \(\$150\)/);
 assert.match(msg,/- 20 Sorbetos/);
 assert.match(msg,/Dependienta A/);
 assert.doesNotMatch(msg,/CUP|\.00|Precio de venta|no configurado/);
 w.renderizarPanelPendientes(null);assert.match(d.querySelector("#lista-pendientes").textContent,/No se pudo leer/);
 w.renderizarPanelPendientes([]);assert.match(d.querySelector("#lista-pendientes").textContent,/No hay operaciones pendientes/);
 }finally{dom.window.close();}
});
test("panel refresh closes stale detail after sync and rejects old-account details",async()=>{
 const {dom,w,d}=setup();try{
 w.mostrarDetalleOperacion(op);assert.equal(d.querySelector("#pendiente-detalle").classList.contains("hidden"),false);
 w.obtenerOperacionesVisiblesPanel=async()=>[];
 await w.refrescarPanelPendientes();
 assert.equal(d.querySelector("#pendiente-detalle").classList.contains("hidden"),true);
 w.mostrarDetalleOperacion({...op,usuario_id:"other"});
 assert.equal(d.querySelector("#pendiente-detalle").classList.contains("hidden"),true);
 }finally{dom.window.close();}
});
test("legacy pending row recovers only receiver from same account cache",async()=>{
 const {dom,w}=setup();try{
 const legacy={...op,ui_summary:undefined};
 w.bcOfflineReadRpcSnapshot=async()=>({found:true,data:[{id:"receiver-id",nombre:"Dependienta A"}]});
 const rows=await w.bcPendingHydrateReceivers([legacy],"owner-fixture");
 assert.equal(rows[0].ui_summary.recibe,"Dependienta A");
 assert.equal(legacy.ui_summary,undefined);
 w.usuarioIdParaCola=()=>"other";
 const foreign=await w.bcPendingHydrateReceivers([legacy],"owner-fixture");
 assert.equal(foreign[0].ui_summary,undefined);
 }finally{dom.window.close();}
});
