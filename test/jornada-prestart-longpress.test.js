"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");

const ui=fs.readFileSync("public/js/bc7-jornada-ui.js","utf8");
const css=fs.readFileSync("public/bc7-jornada-inventory-mobile.css","utf8");
const priceUi=fs.readFileSync("public/js/jornada-price-changes.js","utf8");
const migration=fs.readFileSync("supabase/migrations/20261225190000_bc_jornada_price_change_prestart_notifications.sql","utf8");

test("Jornada dashboard renders circular completion states from the server checklist",()=>{
  assert.match(ui,/bc7_estado_confirmaciones_jornada/);
  assert.match(ui,/const status=verified\?\(done\?'is-done':'is-pending'\)/);
  assert.match(css,/bc7-checklist-row\.is-pending \.bc7-checklist-mark/);
  assert.match(css,/bc7-checklist-row\.is-done \.bc7-checklist-mark/);
});

test("completed checklist blocks require a deliberate long press to reopen",()=>{
  assert.match(ui,/data-bc7-checklist-reopen-hold="1"/);
  assert.match(ui,/CHECKLIST_REOPEN_HOLD_MS=750/);
  assert.match(ui,/document\.addEventListener\('pointerdown'/);
  assert.match(ui,/toggleChecklistBlock\(button\)/);
  assert.match(ui,/aria-keyshortcuts="Alt\+Enter"/);
});

test("price-change requests can be registered for assigned scheduled sessions",()=>{
  assert.match(migration,/s\.estado='PROGRAMADA'/);
  assert.match(migration,/jp\.responsable_id IS NOT NULL/);
  assert.match(migration,/ta\.retirado_at IS NULL/);
  assert.match(migration,/v_program\.responsable_id/);
});

test("scheduled requests notify only the assigned responsible before start",()=>{
  assert.match(migration,/'preinicio',\(s\.estado='PROGRAMADA'\)/);
  assert.match(migration,/jp\.responsable_id=auth\.uid\(\)/);
  assert.match(priceUi,/renderPrestartNotice/);
  assert.match(priceUi,/Solicitud registrada:/);
  assert.match(priceUi,/hora_inicio_prevista/);
});

test("new prices remain unchanged until the active worker confirms the physical count",()=>{
  assert.match(migration,/'catalogo_modificado',false/);
  assert.match(migration,/'requiere_conteo_fisico',true/);
  assert.match(migration,/stock_sistema',CASE\s+WHEN s\.estado='PROGRAMADA' THEN NULL/);
  assert.match(priceUi,/bc7_confirmar_cambios_precio_conteo/);
  assert.match(migration,/PENDIENTE_CONTEO/);
});
