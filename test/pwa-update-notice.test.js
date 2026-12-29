"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const APP = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
const AUTH = fs.readFileSync(path.join(__dirname, "..", "public", "js", "auth.js"), "utf8");
const SW = fs.readFileSync(path.join(__dirname, "..", "public", "service-worker.js"), "utf8");
const INDEX = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");

const compareStart = APP.indexOf("function esVersionMasNueva(");
const compareEnd = APP.indexOf("\n  }", compareStart) + 4;
assert.ok(compareStart >= 0 && compareEnd > compareStart, "app.js debe comparar versiones semánticas");
const compare = new Function(APP.slice(compareStart, compareEnd) + "; return esVersionMasNueva;")();

const stateStart = AUTH.indexOf("function compararVersionesPWA(");
const stateEnd = AUTH.indexOf("function leerVersionDelWorker(", stateStart);
assert.ok(stateStart >= 0 && stateEnd > stateStart, "auth.js debe comparar servidor, pantalla y Service Worker");
const classify = new Function(AUTH.slice(stateStart, stateEnd) + "; return clasificarEstadoActualizacionPWA;")();

test("un Service Worker igual o más antiguo no genera un aviso falso", () => {
  assert.equal(compare("9.5.132", "9.5.133"), false);
  assert.equal(compare("9.5.133", "9.5.133"), false);
  assert.equal(compare("9.5.134", "9.5.133"), true);
  assert.equal(compare("9.6.0", "9.5.133"), true);
  assert.equal(compare("desconocida", "9.5.133"), false);
  assert.equal(compare("9.5.133-rc1", "9.5.132"), false);
  assert.equal(compare("9.5.244", "9.5.243"), true);
});

test("la entrega PWA 9.5.268 alinea HTML, app y Service Worker", () => {
  assert.match(APP, /const VERSION="9\.5\.268"/);
  assert.match(SW, /BC_SW_VERSION = "9\.5\.268"/);
  assert.match(INDEX, /v9\.5\.268 — BattleCruiser/);
  assert.match(INDEX, /app\.js\?v=9\.5\.268/);
});

test("el actualizador nunca llama latest si hay una discrepancia", () => {
  assert.equal(classify("9.5.261", "9.5.265", "9.5.261", null), "update-installation-failed");
  assert.equal(classify("9.5.261", "9.5.265", "9.5.265", null), "reload-page");
  assert.equal(classify("9.5.261", "9.5.265", "9.5.261", "9.5.265"), "waiting-update");
  assert.equal(classify("9.5.265", "9.5.265", "9.5.265", null), "current");
  assert.equal(classify("9.5.265", "9.5.265", "9.5.262", null), "active-worker-mismatch");
  assert.equal(classify("9.5.265", "9.5.262", "9.5.262", null), "server-behind-page");
});

test("el actualizador consulta servidor sin caché y fija el script URL a la versión publicada", () => {
  assert.match(AUTH, /cache:\s*"no-store"/);
  assert.match(AUTH, /bc_update_probe/);
  assert.match(AUTH, /searchParams\.set\("bc_release", publishedVersion\)/);
  assert.match(AUTH, /clasificarEstadoActualizacionPWA\(documentVersion, publishedVersion, activeVersion, waitingVersion\)/);
  assert.match(AUTH, /state === "update-installation-failed"/);
  assert.doesNotMatch(AUTH.slice(AUTH.indexOf("async function actualizarApp(btn)"), AUTH.indexOf('safeInit("actualizar-app-login"')), /status\("Ya tienes la versión más reciente"\)/);
});

test("el aviso de instalación valida la versión antes de mostrarla y activarla", () => {
  assert.match(APP, /await leerVersionEsperando\(waiting\)/);
  assert.match(APP, /esVersionMasNueva\(waitingVersion, currentVersion\)/);
  assert.match(APP, /esVersionMasNueva\(latestVersion, window\.__BC_VERSION__\)/);
  assert.match(SW, /BC_GET_VERSION/);
  assert.match(SW, /type: "BC_SW_VERSION", version: BC_SW_VERSION/);
});

test("el registro inicial también usa el número de release en el script URL", () => {
  assert.match(INDEX, /meta name="bc-app-version" content="9\.5\.268"/);
  assert.match(AUTH, /bcServiceWorkerURL\.searchParams\.set\("bc_release", bcReleaseVersion\)/);
});