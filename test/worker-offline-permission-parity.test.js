"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const {JSDOM}=require("jsdom");
const nav=fs.readFileSync("public/js/permisos-navegacion.js","utf8");
const local=fs.readFileSync("public/js/p0a-local-reads.js","utf8");
test("worker stock permission does not grant global financial reports",()=>{
 const dom=new JSDOM('<div id="app-shell"></div>',{runScripts:"outside-only",url:"https://qa.invalid/"});
 try{const w=dom.window;w._usuarioActual={id:"worker",rol:"Dependienta"};w._permisosCargaExitosa=true;w._permisosEfectivos={stock:{ver:true},turnos:{ver:true},gastos:{crear:true},bajas:{ver:true,crear:true},reinversiones:{crear:true}};w.eval(nav);
 assert.equal(w.__BC_ROUTE_CAN_VIEW__("jornada"),true);assert.equal(w.__BC_ROUTE_CAN_VIEW__("mi-jornada"),true);
 assert.equal(w.__BC_ROUTE_CAN_VIEW__("inventario"),false);assert.equal(w.__BC_ROUTE_CAN_VIEW__("movimientos"),false);
 assert.equal(w.tienePermiso("stock","ver"),true);
 w._permisosEfectivos.reportes={ver:true};assert.equal(w.__BC_ROUTE_CAN_VIEW__("inventario"),true);assert.equal(w.__BC_ROUTE_CAN_VIEW__("movimientos"),true);
 }finally{dom.window.close();}
});
test("offline fallback denies reports before touching cached rows; permitted owner remains usable",async()=>{
 const dom=new JSDOM('<div id="inv-detalle">old data</div><div id="mov-detalle">old data</div>',{runScripts:"outside-only",url:"https://qa.invalid/"});
 try{const w=dom.window;let reads=0,renders=0,allowed=false;w._usuarioActualId="worker";w.tienePermiso=(s,a)=>allowed&&s==="reportes"&&a==="ver";Object.defineProperty(w.navigator,"onLine",{value:false,configurable:true});w.leerDeCache=async()=>{reads++;return []};w.renderInventario=()=>renders++;w.renderMovimientos=()=>renders++;w.refrescarInventario=async()=>{};w.refrescarMovimientos=async()=>{};w.eval(local);
 await w.refrescarInventario();await w.refrescarMovimientos();await w.__bcInventarioProyectado();assert.equal(reads,0);assert.equal(renders,0);assert.doesNotMatch(w.document.body.textContent,/old data/);
 allowed=true;await w.refrescarInventario();assert.ok(reads>0);assert.equal(renders,1);
 }finally{dom.window.close();}
});
