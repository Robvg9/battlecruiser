"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const migration=fs.readFileSync(path.join(__dirname,"..","supabase","migrations","20261221115429_jornada_pending_in_period_transfer_lines.sql"),"utf8");
const ui=fs.readFileSync(path.join(__dirname,"..","public","js","bc7-jornada-ui.js"),"utf8");

test("pending inbound list includes after-cut transfers received by the assigned Jornada responsible",()=>{
  assert.match(migration,/v_s\.corte_operativo_at IS NOT NULL/);
  assert.match(migration,/t\.fecha>v_s\.corte_operativo_at/);
  assert.match(migration,/t\.fecha<=v_period_end/);
  assert.match(migration,/t\.recibido_por IS NOT DISTINCT FROM v_p\.responsable_id/);
  assert.match(migration,/linked_line\.transferencia_linea_id=tl\.id/);
  assert.match(migration,/GRANT EXECUTE ON FUNCTION public\.bc7_transferencias_pendientes_vinculo_jornada\(uuid\) TO authenticated/);
});

test("pending inbound UI describes post-cut attribution without claiming out-of-period movements",()=>{
  assert.match(ui,/Entradas pendientes de atribución/);
  assert.match(ui,/La transferencia ya existe/);
  assert.match(ui,/No hay entradas posteriores al corte operativo pendientes de vincular/);
  assert.match(ui,/bc7_vincular_lineas_transferencia_jornada/);
});
