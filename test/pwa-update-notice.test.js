"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const APP = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
const AUTH = fs.readFileSync(path.join(__dirname, "..", "public", "js", "auth.js"), "utf8");
const SW = fs.readFileSync(path.join(__dirname, "..", "public", "service-worker.js"), "utf8");
const start = APP.indexOf("function esVersionMasNueva(");
const end = APP.indexOf("\n  }", start) + 4;
assert.ok(start >= 0 && end > start, "app.js debe comparar versiones semánticas");
const compare = new Function(APP.slice(start, end) + "; return esVersionMasNueva;")();

test("un Service Worker igual o más antiguo no genera un aviso falso", () => {
  assert.equal(compare("9.5.132", "9.5.133"), false);
  assert.equal(compare("9.5.133", "9.5.133"), false);
  assert.equal(compare("9.5.134", "9.5.133"), true);
  assert.equal(compare("9.6.0", "9.5.133"), true);
  assert.equal(compare("desconocida", "9.5.133"), false);
  assert.equal(compare("9.5.133-rc1", "9.5.132"), false);
  assert.equal(compare("9.5.244", "9.5.243"), true);
});

test("la entrega Jornada 9.5.254 se publica con una versión estrictamente superior a la anterior", () => {
  assert.match(APP, /const VERSION="9\.5\.254"/);
  assert.match(SW, /BC_SW_VERSION = "9\.5\.254"/);
  assert.equal(compare("9.5.244", "9.5.243"), true);
});

test("el aviso valida la versión antes de mostrarla y antes de activarla", () => {
  assert.match(APP, /await leerVersionEsperando\(waiting\)/);
  assert.match(APP, /esVersionMasNueva\(waitingVersion, currentVersion\)/);
  assert.match(APP, /esVersionMasNueva\(latestVersion, window\.__BC_VERSION__\)/);
  assert.match(SW, /BC_GET_VERSION/);
  assert.match(SW, /type: "BC_SW_VERSION", version: BC_SW_VERSION/);
});

test("el registro también observa el Service Worker que ya estaba instalándose", () => {
  assert.match(AUTH, /watchInstalling\(registration\.installing\)/);
  assert.match(AUTH, /if \(worker\.state === "installed"\) announceWaiting\(\)/);
});
