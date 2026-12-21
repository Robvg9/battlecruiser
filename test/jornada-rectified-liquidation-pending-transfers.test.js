"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");

const migration=fs.readFileSync(
  path.join(__dirname,"..","supabase","migrations","20261221210000_jornada_rectificada_bloquea_transferencias_pendientes.sql"),
  "utf8"
);

test("rectified Jornada report preserves the base pending-transfer guard",()=>{
  assert.match(migration,/bc7_obtener_revision_jornada_rectificada\(uuid\)/);
  assert.match(migration,/entradas_transferencia_periodo_pendientes/);
  assert.match(migration,/v_line_count>0 THEN/);
  assert.match(migration,/AND coalesce\(\(v_liq->>'entradas_transferencia_periodo_pendientes'\)::integer,0\)=0/);
});

test("rectified report cannot mark the settlement calculable while the sales guard returns NULL",()=>{
  assert.match(migration,/AND coalesce\(\(v_liq->>'entradas_transferencia_periodo_pendientes'\)::integer,0\)=0/);
  assert.match(migration,/'calculable',coalesce\(\(v_liq->>'calculable'\)::boolean,false\) AND v_sales IS NOT NULL/);
  assert.match(migration,/'entradas_transferencia_periodo_pendientes'/);
  assert.match(migration,/v_sales IS NOT NULL/);
});

test("rectified pending-transfer migration is read-only with respect to business movements",()=>{
  assert.doesNotMatch(migration,/INSERT INTO public\.turno_jornada_entradas_/i);
  assert.doesNotMatch(migration,/UPDATE public\.(stock|transferencias|turno_declaraciones|cuadres)/i);
});
