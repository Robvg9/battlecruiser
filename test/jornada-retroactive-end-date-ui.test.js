"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const ui = fs.readFileSync(path.join(root, "public/js/bc7-jornada-ui.js"), "utf8");
const app = fs.readFileSync(path.join(root, "public/app.js"), "utf8");
const serviceWorker = fs.readFileSync(path.join(root, "public/service-worker.js"), "utf8");

test("Jornada administration explains and permits an audited retroactive end-date correction", () => {
  assert.match(ui, /Corregir fecha final/);
  assert.match(ui, /actividad de ESTA jornada/);
  assert.match(ui, /operaciones vinculadas a la jornada siguiente se conservan/);
  assert.match(ui, /Maximo 31 dias en total/);
  assert.match(ui, /motivo queda registrado en la auditoria/i);
  assert.match(ui, /next===previous\|\|next<s.fecha\|\|next>addDays\(s.fecha,30\)/);
  assert.match(ui, /p_fin_nuevo:next/);
  assert.match(ui, /bc7_admin_previsualizar_fecha_final_jornada/);
  assert.match(ui, /bc7_admin_corregir_fecha_final_jornada/);
  assert.match(ui, /p_idempotency_key:state\.extendAttempt\.key/);
  assert.match(ui, /Fecha final actualizada correctamente/);
});

test("the correction ships as a distinct PWA release and versions the Jornada module consistently", () => {
  assert.match(app, /const VERSION="9\.5\.274"/);
  assert.match(app, /\["bc7-jornada-ui\.js","8\.27"\]/);
  assert.match(serviceWorker, /BC_SW_VERSION = "9\.5\.274"/);
  assert.match(serviceWorker, /bc7-jornada-ui\.js\?v=8\.27/);
});
