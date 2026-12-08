"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const migration=fs.readFileSync("supabase/migrations/20261130091500_movimientos_price_history_and_pastel_final_correction.sql","utf8");
const m51=fs.readFileSync("public/js/m51-movimientos-centro.js","utf8"),m76=fs.readFileSync("public/js/m76-movimientos-operaciones.js","utf8");
const app=fs.readFileSync("public/app.js","utf8"),sw=fs.readFileSync("public/service-worker.js","utf8"),index=fs.readFileSync("public/index.html","utf8");
test("price history RPC is permission-gated and returns audit fields",()=>{
 const rpc=migration.slice(migration.indexOf("CREATE OR REPLACE FUNCTION public.bc_movimientos_historial_cambios_precio"),migration.indexOf("REVOKE ALL ON FUNCTION public.bc_movimientos_historial_cambios_precio"));
 assert.match(rpc,/SECURITY DEFINER/);assert.match(rpc,/auth\.uid\(\) IS NULL/);assert.match(rpc,/tiene_permiso\('reportes','ver'\)/);
 for(const f of ["precio_anterior","precio_nuevo","costo_anterior","costo_nuevo","confirmado_en","creado_en","stock_contado","solicitado_por","aplicado_por","responsible.nombre"])assert.ok(rpc.includes(f),f);
 assert.doesNotMatch(rpc,/INSERT INTO|UPDATE public\.|DELETE FROM/);
});
test("Movimientos merges price events without fake stock and exposes filter/detail",()=>{
 for(const s of ["bc_movimientos_historial_cambios_precio","tipo: 'cambio_precio'","cantidad: 0","precio_anterior","precio_nuevo","solicitado_por","aplicado_por","Cambios de precio","Conteo físico"])assert.ok(m51.includes(s),s);
 for(const s of ["cambio_precio: 'Cambio de precio'","priceChange","Precio anterior","Precio nuevo","Fecha de aplicación","Responsable de Jornada","Conteo físico"])assert.ok(m76.includes(s),s);
});
test("Pastel correction is audit-overlaid and Picapau 48 is guarded",()=>{
 assert.match(migration,/Pastel de \$180 fue omitido/);assert.match(migration,/coalesce\(v_effective,0\),23/);
 assert.match(migration,/IS DISTINCT FROM 48/);assert.match(migration,/INVENTARIO_FINAL_CORREGIDO/);
 assert.match(migration,/cantidad_final_fisica',23/);assert.match(migration,/v_system IS DISTINCT FROM 100/);
});
test("PWA cache keys align with 9.5.212",()=>{
 assert.match(app,/const VERSION="9\.5\.212"/);assert.match(sw,/BC_SW_VERSION = "9\.5\.212"/);
 assert.match(index,/app\.js\?v=9\.5\.212/);assert.match(sw,/app\.js\?v=9\.5\.212/);
 assert.match(app,/m51-movimientos-centro\.js","51\.12"/);assert.match(sw,/m51-movimientos-centro\.js\?v=51\.12/);
 assert.match(app,/m76-movimientos-operaciones\.js","76\.5"/);assert.match(sw,/m76-movimientos-operaciones\.js\?v=76\.5/);
});

test("M51 ignores stale asynchronous movement refreshes",()=>{
 assert.match(m51,/const requestId = \+\+_loadSequence/);
 assert.match(m51,/requestId !== _loadSequence/);
});

test("the Pastel correction reaches the pending successor handover without publishing the structural zero",()=>{
 const correctionAt=migration.indexOf("INSERT INTO public.turno_jornada_inventario_correcciones(");
 const lineAt=migration.indexOf("INSERT INTO public.turno_jornada_inventario_lineas(");
 assert.ok(correctionAt>=0 && lineAt>correctionAt,"correction must precede structural source line");
 assert.match(migration,/bc7_sync_pending_handover_product_from_final\(v_cut_id,v_product_id,v_owner_id\)/);
 assert.doesNotMatch(migration,/bc7_sync_pending_handover_from_final_cut\(v_cut_id,v_owner_id\)/);
 assert.match(migration,/v_delivery_id IS NULL OR v_delivery_quantity IS DISTINCT FROM 23/);
 assert.match(migration,/v_pending_delivery_count IS DISTINCT FROM 1/);
 assert.match(migration,/d\.cantidad_efectiva IS NOT NULL/);
 assert.match(migration,/productos ajenos a Pastel/);
 assert.match(migration,/nombre='Pastel de \$180' AND precio_normal=180/);
 assert.match(migration,/nombre='Galletas Picapau'/);
});


test("legacy price-change rows with missing costs remain visible",()=>{
 assert.match(m51,/field\('Costo anterior', m\.costo_anterior == null \? 'No registrado'/);
 assert.match(m51,/field\('Costo nuevo', m\.costo_nuevo == null \? 'No registrado'/);
});
