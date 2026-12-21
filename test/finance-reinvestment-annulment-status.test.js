"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const root=path.join(__dirname,"..");
const read=file=>fs.readFileSync(path.join(root,file),"utf8");

test("financial reinvestment history retrieves and displays annulled status",()=>{
  const migration=read("supabase/migrations/20261220191500_reinversion_historial_estado_anulacion.sql");
  const ui=read("public/js/operaciones-financieras.js");
  const app=read("public/app.js");
  const sw=read("public/service-worker.js");

  assert.match(migration,/CREATE OR REPLACE FUNCTION public\.listar_reinversiones_historial/);
  assert.match(migration,/PERFORM public\._validar_usuario_operacion\('reinversiones','ver'\)/);
  assert.match(migration,/r\.estado[\s\S]*r\.anulada_en[\s\S]*r\.anulacion_motivo/);
  assert.match(migration,/GRANT EXECUTE ON FUNCTION public\.listar_reinversiones_historial/);
  assert.match(ui,/rpc\('listar_reinversiones_historial'/);
  assert.match(ui,/status==='ANULADA'/);
  assert.match(ui,/badgeLabel=annulled\?'ANULADA'/);
  assert.match(ui,/no computa como reinversión aprobada/);
  assert.match(ui,/r\.anulacion_motivo/);
  assert.match(ui,/bc-finance-history-badge\.is-annulled/);
  assert.match(app,/\["operaciones-financieras\.js","20261220\.2"\]/);
  assert.match(sw,/operaciones-financieras\.js\?v=20261220\.2/);
});
