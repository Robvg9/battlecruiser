"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

const jornada = read("public/js/bc7-jornada-ui.js");
const offline = read("public/js/offline.js");
const almacenes = read("public/js/almacenes.js");
const vales = read("public/js/vales.js");
const app = read("public/app.js");
const index = read("public/index.html");
const serviceWorker = read("public/service-worker.js");
const css = read("public/style.css");
const sharedPicker = read("public/js/product-select-search.js");
const releaseStore = read("android/app/src/main/java/dev/robvg9/battlecruiser/WebReleaseStore.java");
const mainActivity = read("android/app/src/main/java/dev/robvg9/battlecruiser/MainActivity.java");
const worker = read("android/app/src/main/java/dev/robvg9/battlecruiser/WebUpdateWorker.java");
const migration = read("supabase/migrations/20261219222833_bc_registrar_venta_local_almacen.sql");

test("Bajas submits the accumulated draft list without validating the cleared picker", () => {
  assert.match(jornada, /<form novalidate data-bc7-adjust-form=/);
  const start = jornada.indexOf("function attachProductSuggestions(form)");
  assert.notEqual(start, -1);
  const end = jornada.indexOf("\n  function ", start + 20);
  const pickerHelper = jornada.slice(start, end === -1 ? start + 1800 : end);
  assert.match(pickerHelper, /data-bc7-reinvestment-product/);
  assert.doesNotMatch(pickerHelper, /data-bc7-ajust-product/);
  assert.match(jornada, /function adjustmentDraftLines\(form\)/);
  assert.match(jornada, /async function submitAdjustment\(form\)/);
  assert.match(jornada, /adjustmentLinesForSubmit\(form,storageType\)/);
});

test("Bajas uses the shared searchable selector once and still keeps accumulated lines", () => {
  assert.match(jornada, /data-bc7-ajust-product/);
  assert.match(jornada, /addAdjustmentProduct\(form\)/);
  assert.match(jornada, /removeAdjustmentProduct\(button\)/);
  assert.match(jornada, /updateAdjustmentLineQuantity\(input\)/);
  assert.match(jornada, /Enviar solicitud a revisión/);
});

test("Bajas product names are searched by the shared picker, without a duplicate Jornada search input", () => {
  const dom = new (require("jsdom").JSDOM)(
    '<form><label>Producto<select required data-bc7-ajust-product>' +
      '<option value="">Selecciona un producto</option>' +
      '<option value="p0">Mantecado Gil</option>' +
      '<option value="p1">Mantecado Iskener</option>' +
      '<option value="p2">Mantecados estrella</option>' +
      '<option value="p3">Agua</option>' +
    '</select></label></form>',
    { pretendToBeVisual: true }
  );
  const { window } = dom;
  window.BCModalManager = {
    create(modal, options) {
      return {
        open() { modal.hidden = false; options.onOpen(); },
        close() { modal.hidden = true; options.onClose(); },
        isOpen() { return !modal.hidden; }
      };
    }
  };
  new window.Function("window", "document", "Event", "MutationObserver", sharedPicker)(
    window, window.document, window.Event, window.MutationObserver
  );
  const select = window.document.querySelector("[data-bc7-ajust-product]");
  const trigger = select.parentElement.querySelector(".bc-product-picker-trigger");
  assert.ok(trigger, "the shared picker replaces the native selector with its single trigger");
  trigger.click();
  const search = window.document.querySelector("#bc-product-picker-search");
  search.value = "mantecado";
  search.dispatchEvent(new window.Event("input", { bubbles: true }));
  const results = Array.from(window.document.querySelectorAll("[data-bc-product-value]"));
  assert.equal(results.length, 3);
  results.find(button => button.dataset.bcProductValue === "p1").click();
  assert.equal(select.value, "p1");
  assert.equal(window.document.querySelectorAll("#bc-product-picker-modal").length, 1);
  assert.doesNotMatch(jornada.slice(jornada.indexOf("function attachProductSuggestions(form)"), jornada.indexOf("function prepareStepRecords(")), /data-bc7-ajust-product/);
  dom.window.close();
});

test("Almacén Casa exposes real actions on its selected warehouse panel", () => {
  assert.match(almacenes, /bcAlmacenCasaOperationsHtml\(a, id\)/);
  assert.match(almacenes, /Registrar consumo personal/);
  assert.match(almacenes, /Venta rápida local/);
  assert.match(almacenes, /bcAlmacenCasaSubmit\(form\)/);
  assert.match(almacenes, /stockVisualDelAlmacen\(warehouseId\)\.filter\([^\n]*Number\(row\.cantidad\) > 0/);
  assert.match(almacenes, /tienePermiso\("vales_salida", "crear"\)/);
  assert.match(almacenes, /tienePermiso\("ventas", "crear"\)/);
});

test("Almacén Casa consumption is an idempotent server-side vale, not a client stock edit", () => {
  assert.match(almacenes, /ejecutarOperacion\("vale"/);
  assert.match(almacenes, /p_tipo: "consumo_personal"/);
  assert.match(almacenes, /p_idempotency_key: keyInput\.value/);
  assert.doesNotMatch(almacenes, /UPDATE\s+stock|\.from\(["']stock["']\)\.update/i);
  assert.match(migration, /'consumo_personal'::text/);
  assert.match(vales, /consumo_personal: "Consumo personal"/);
});

test("quick local sale uses a manual price and the secured transactional RPC", () => {
  assert.match(almacenes, /data-bc-alm-local-price/);
  assert.match(offline, /bc_registrar_venta_local_almacen/);
  assert.match(almacenes, /p_precio_unitario: price/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.bc_registrar_venta_local_almacen/);
  assert.match(migration, /SECURITY DEFINER/);
  assert.match(migration, /public\.tiene_permiso\('ventas', 'crear'\)/);
  assert.match(migration, /private\.reclamar_idempotencia/);
  assert.match(migration, /FOR UPDATE/);
  assert.match(migration, /ORDER BY l\.fecha_compra ASC/);
  assert.match(migration, /UPDATE public\.stock/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.bc_registrar_venta_local_almacen/);
});

test("Almacén Casa forms are styled and hidden/cancel states remain accessible", () => {
  assert.match(css, /\.bc-alm-local-form\[hidden\]\{display:none!important\}/);
  assert.match(css, /\.bc-alm-local-actions/);
  assert.match(css, /\.bc-alm-local-message/);
});

test("Android startup queues unique network-constrained update work", () => {
  assert.match(mainActivity, /WebUpdateWorker\.enqueue\(getApplicationContext\(\)\)/);
  assert.match(worker, /NetworkType\.CONNECTED/);
  assert.match(worker, /ExistingWorkPolicy\.KEEP/);
  assert.match(worker, /BackoffPolicy\.EXPONENTIAL/);
  assert.match(worker, /Result\.retry\(\)/);
  assert.match(worker, /stageLatest\(/);
});

test("OTA partial package is kept in filesDir and resumed with validated HTTP ranges", () => {
  assert.match(releaseStore, /new File\(root,"incoming"\)/);
  assert.match(releaseStore, /new FileOutputStream\(partial,offset>0\)/);
  assert.match(releaseStore, /setRequestProperty\("Range","bytes="/);
  assert.match(releaseStore, /Content-Range/);
  assert.match(releaseStore, /getFD\(\)\.sync\(\)/);
  assert.match(releaseStore, /sha\(packed\)\.equals\(hash\)/);
});

test("ready update asks permission, offers postponement, and checks unsaved forms before activation", () => {
  const menuStart = mainActivity.indexOf("private void showUpdateMenu()");
  const menuEnd = mainActivity.indexOf("private void confirmRollback()", menuStart);
  const manualMenu = mainActivity.slice(menuStart, menuEnd);
  assert.match(manualMenu, /setTitle\("Actualizaciones de BattleCruiser"\)/);
  assert.doesNotMatch(manualMenu, /version/);
  assert.ok(mainActivity.includes('.setTitle("Actualizacion "+version+" lista")'));
  assert.match(mainActivity, /Aplicar ahora/);
  assert.match(mainActivity, /En 10 segundos/);
  assert.match(mainActivity, /En 1 minuto/);
  assert.match(mainActivity, /__bcHasUnsavedUpdateForm/);
  assert.match(mainActivity, /document\.addEventListener\('submit',function\(e\)/);
  assert.match(mainActivity, /querySelectorAll\('form\[data-bc-native-update-saving=/);
  assert.doesNotMatch(mainActivity, /querySelectorAll\('\[data-bc-native-update-dirty\]'/);
  assert.match(mainActivity, /La actualizacion descargada permanecera guardada/);
  assert.match(mainActivity, /releases\.activateStaged\(\)/);
});

test("release version and cache keys are aligned at 9.5.273", () => {
  assert.match(app, /const VERSION="9\.5\.273"/);
  assert.match(index, /app\.js\?v=9\.5\.273/);
  assert.match(index, /style\.css\?v=9\.5\.273/);
  assert.match(index, /offline\.js\?v=9\.5\.273/);
  assert.match(index, /almacenes\.js\?v=20261220\.3/);
  assert.match(serviceWorker, /BC_SW_VERSION = "9\.5\.273"/);
  assert.match(serviceWorker, /app\.js\?v=9\.5\.273/);
  assert.match(serviceWorker, /style\.css\?v=9\.5\.273/);
  assert.match(serviceWorker, /offline\.js\?v=9\.5\.273/);
  assert.match(serviceWorker, /almacenes\.js\?v=20261220\.3/);
  assert.match(serviceWorker, /vales\.js\?v=20261219\.1/);
  assert.match(serviceWorker, /bc7-jornada-ui\.js\?v=8\.26/);
});


test("Jornada hides the redundant baja resend and opens each new record in a floating dialog", () => {
  const start = jornada.indexOf("function prepareStepRecords");
  const end = jornada.indexOf("async function keepStepAfterSave", start);
  const section = jornada.slice(start, end);
  assert.match(section, /bc7-record-form-modal/);
  assert.match(section, /modal\.hidden=false/);
  assert.doesNotMatch(section, /Actualizar lista/);
  assert.match(section, /composer\.hidden=true;composer\.open=false/);
  assert.doesNotMatch(section, /Enviar '\+key\+' registrados a Administración/);
});

test("Almacén Casa restores user-scoped confirmed stock and queues local sales offline", () => {
  assert.match(almacenes, /bc_almacen_stock_visual_v1/);
  assert.match(almacenes, /readLocalSnapshot/);
  assert.match(almacenes, /readConfirmedBasicStock/);
  assert.match(almacenes, /persistLocalSnapshot/);
  assert.match(almacenes, /idbSet\(localSnapshotKey/);
  assert.match(almacenes, /bcAlmacenCasaPendingQuantity/);
  assert.match(almacenes, /ejecutarOperacion\("venta_local_almacen"/);
  assert.match(offline, /venta_local_almacen: "bc_registrar_venta_local_almacen"/);
  assert.match(offline, /venta_local_almacen: \['stock', 'inventory', 'movements', 'sales'\]/);
});
