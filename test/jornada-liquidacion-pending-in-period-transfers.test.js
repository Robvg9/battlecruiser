"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");

const migration=fs.readFileSync(
  path.join(__dirname,"..","supabase","migrations","20261221195500_jornada_liquidacion_bloquea_transferencias_pendientes.sql"),
  "utf8"
);

test("sealed Jornada settlement blocks exact unlinked inbound lines after cutoff but inside scheduled period",()=>{
  assert.match(migration,/v_pending_period_transfers integer:=0/);
  assert.match(migration,/v_s\.estado='CERRADA_OPERATIVAMENTE'/);
  assert.match(migration,/t\.fecha>v_s\.corte_operativo_at/);
  assert.match(migration,/t\.fecha>v_start_at/);
  assert.match(migration,/t\.fecha <= \([\s\S]*?coalesce\(v_p\.fecha_fin,v_p\.fecha\)/);
  assert.match(migration,/t\.recibido_por IS NOT DISTINCT FROM v_p\.responsable_id/);
  assert.match(migration,/linked_line\.transferencia_linea_id=tl\.id/);
});

test("pending in-period lines prevent provisional sales, salary and cash difference from appearing final",()=>{
  assert.match(migration,/IF v_pending_post>0 OR v_pending_period_transfers>0 THEN/);
  assert.match(migration,/AND v_pending_period_transfers=0/);
  assert.match(migration,/entradas_transferencia_periodo_pendientes/);
  assert.match(migration,/transferencias_entrada_periodo/);
});

test("the migration never creates transfer attribution rows or changes warehouse stock",()=>{
  assert.doesNotMatch(migration,/INSERT INTO public\.turno_jornada_entradas_(?:vinculadas|lineas_vinculadas)/i);
  assert.doesNotMatch(migration,/UPDATE public\.stock/i);
});
