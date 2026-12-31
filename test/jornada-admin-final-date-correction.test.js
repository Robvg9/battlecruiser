"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const root=path.join(__dirname,".."),read=f=>fs.readFileSync(path.join(root,f),"utf8");
const ui=read("public/js/bc7-jornada-ui.js"),app=read("public/app.js"),sw=read("public/service-worker.js"),sql=read("supabase/migrations/20261230120000_jornada_admin_final_date_correction.sql");
test("admin form accepts earlier and later end dates within the same start and 31 days",()=>{
 assert.match(ui,/Corregir fecha final/);assert.ok(ui.includes("min=" + String.fromCharCode(34,39) + "+esc(s.fecha)"));assert.match(ui,/next===previous\|\|next<s.fecha\|\|next>addDays\(s.fecha,30\)/);
 assert.match(ui,/bc7_admin_previsualizar_fecha_final_jornada/);assert.match(ui,/bc7_admin_corregir_fecha_final_jornada/);
 const i=ui.indexOf("if(t.hasAttribute('data-bc7-extend-period'))");
 const h=ui.slice(i,ui.indexOf("if(t.hasAttribute('data-bc7-open-visual-calendar'))",i));
 assert.ok(h.indexOf("bc7_admin_previsualizar_fecha_final_jornada")<h.indexOf("window.confirm"));
 assert.ok(h.indexOf("window.confirm")<h.indexOf("bc7_admin_corregir_fecha_final_jornada"));
 assert.match(h,/preview\.permitido!==true/);assert.match(h,/p_idempotency_key:state\.extendAttempt\.key/);
 assert.match(h,/requireFresh:true/);assert.match(h,/finally\{t.disabled=false;\}/);
});
test("date change uses distinct versioned module and retains PWA candidate version",()=>{
 assert.match(app,/\["bc7-jornada-ui\.js","8\.27"\]/);assert.match(sw,/bc7-jornada-ui\.js\?v=8\.27/);
 assert.match(app,/const VERSION="9\.5\.274"/);assert.match(sw,/BC_SW_VERSION = "9\.5\.274"/);
});
test("migration rechecks under locks, logs audit, and has no business-table mutations",()=>{
 assert.match(sql,/SHARE ROW EXCLUSIVE MODE NOWAIT/);
 assert.match(sql,/bc7_admin_fecha_final_preflight\(p_sesion_id,p_fin_anterior,p_fin_nuevo,true,v_selected\)/);
 assert.match(sql,/auth\.uid\(\) IS NULL OR NOT public\.bc_actor_is_admin\(\)/);
 const updates=Array.from(sql.matchAll(/\bUPDATE\s+public\.(\w+)\s+SET/gi),m=>m[1]);assert.deepEqual(updates,["turno_jornada_programacion","turnos"]);
 const deletes=Array.from(sql.matchAll(/\bDELETE\s+FROM\s+public\.(\w+)/gi),m=>m[1]);assert.deepEqual(deletes,["turno_jornada_entradas_vinculadas"]);assert.match(sql,/private\.bc7_jornada_transfer_exclusions/);assert.match(sql,/bc7_guard_excluded_transfer_link/);
 assert.match(sql,/turno_jornada_reprogramacion_idempotencia/);assert.match(sql,/turno_jornada_eventos/);
});
test("explicit transfer correction is reviewed before write and next Jornada sees durable pending evidence",()=>{assert.ok(ui.includes("preview.exclusiones_disponibles"));assert.ok(ui.includes("p_exclusiones:selected"));assert.match(sql,/bc7_admin_entradas_reclasificadas_pendientes/);assert.match(sql,/bc7_transfer_receipt_responses/);assert.match(sql,/vinculo_anterior/);});

test("new migration retains original receipt and verifies exact lot provenance before correcting attribution",()=>{const migration=read("supabase/migrations/20261230190000_jornada_atribucion_recepcion_lotes.sql");assert.match(migration,/recepcion_anterior jsonb/);assert.match(migration,/bc7_transferencia_recepcion_reclasificable/);assert.match(migration,/bc7_transferencia_lotes_coinciden/);assert.match(migration,/to_jsonb\(rr\)=x\.recepcion_anterior/);assert.match(migration,/recepcion_original_conservada/);assert.match(ui,/entry\.recepcion_original/);});
