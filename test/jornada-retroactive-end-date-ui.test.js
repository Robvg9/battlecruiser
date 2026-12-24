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
  assert.match(ui, /Ampliar o corregir fecha final/);
  assert.match(ui, /Si la fecha ya pas[oó], corrige el per[ií]odo hist[oó]rico sin reabrir ni alterar el cierre operativo/);
  assert.match(ui, /M[aá]ximo 31 d[ií]as en total/);
  assert.match(ui, /el motivo queda registrado en la auditor[ií]a/i);
  assert.match(ui, /Confirmar cambio de fecha/);
  assert.match(ui, /next<=previous/);
  assert.match(ui, /p_fin_nuevo:next/);
  assert.match(ui, /bc7_admin_ampliar_jornada/);
  assert.match(ui, /p_idempotency_key:state\.extendAttempt\.key/);
  assert.match(ui, /Fecha final actualizada correctamente/);
});

test("the correction ships as a distinct PWA release and versions the Jornada module consistently", () => {
  assert.match(app, /const VERSION="9\.5\.255"/);
  assert.match(app, /\["bc7-jornada-ui\.js","8\.12"\]/);
  assert.match(serviceWorker, /BC_SW_VERSION = "9\.5\.255"/);
  assert.match(serviceWorker, /bc7-jornada-ui\.js\?v=8\.12/);
});
