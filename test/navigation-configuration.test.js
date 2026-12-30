"use strict";
const { assertPwaReleaseAligned } = require("./helpers/pwa-release-contract");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { JSDOM } = require("jsdom");

const index = fs.readFileSync("public/index.html", "utf8");
const app = fs.readFileSync("public/app.js", "utf8");
const serviceWorker = fs.readFileSync("public/service-worker.js", "utf8");
const visual = fs.readFileSync("public/js/ui-visual-salon.js", "utf8");
const permissions = fs.readFileSync("public/js/permisos-navegacion.js", "utf8");
const regression = fs.readFileSync("public/js/hotfix-regresiones-20260902.js", "utf8");

const navigation = fs.readFileSync("public/js/navegacion.js", "utf8");
const sectionVisibility = fs.readFileSync("public/js/hotfix-secciones-visibles-20260903.js", "utf8");
const hideVales = fs.readFileSync("public/js/m12-fe5-hide-vales.js", "utf8");
const fixPermissionLoad = fs.readFileSync("public/js/fix-permisos-carga.js", "utf8");
const operationsHub = fs.readFileSync("public/js/ui-operaciones-hub.js", "utf8");
const pulido = fs.readFileSync("public/js/hotfix-pulido-20260903.js", "utf8");
const pulidoB = fs.readFileSync("public/js/hotfix-pulido-20260903b.js", "utf8");
const sectionScope = fs.readFileSync("public/js/section-scope-fix.js", "utf8");
const finalLoader = fs.readFileSync("public/js/hotfix-17-final-loader-20260903.js", "utf8");


test("RWHT navigation contract: 21 logical routes, 17 role-gated destinations, hidden-route aliases preserved", () => {
  const routeIds = [...index.matchAll(/<button\b[^>]*\bdata-tab="([^"]+)"/g)].map(match => match[1]);
  const panelIds = [...index.matchAll(/<section\b[^>]*\bid="tab-([^"]+)"/g)].map(match => match[1]);
  const expectedVisible = [
    "resumen", "mi-jornada", "jornada", "productos", "ventas", "almacenes", "pendientes", "reportes",
    "inventario", "movimientos", "precios", "comunicacion",
    "mando", "usuarios", "config", "conectividad", "preferencias",
  ];
  const expectedHidden = ["transferencias", "vales", "turnos", "ciclos"];

  assert.equal(routeIds.length, 21, "the source declares 21 logical navigation buttons including the dependienta home");
  assert.equal(new Set(routeIds).size, 21, "logical navigation IDs must be unique");
  assert.equal(panelIds.length, 21, "the source declares 21 logical tab panels");
  assert.deepEqual(
    [...new Set(panelIds)].sort(),
    [...new Set(routeIds)].sort(),
    "each declared route must have exactly one matching tab panel"
  );
  assert.deepEqual(
    routeIds.filter(id => !expectedHidden.includes(id)).sort(),
    expectedVisible.slice().sort(),
    "the role-gated route contract includes 17 destinations, with mi-jornada restricted to dependientas"
  );

  for (const id of expectedHidden) {
    assert.ok(routeIds.includes(id), "hidden/aliased logical route must remain explicit: " + id);
  }
  assert.match(permissions, /RUTAS_SIEMPRE_OCULTAS/);
  assert.match(permissions, /function puedeVerRuta\(tab\)/);
  assert.match(permissions, /jornada: "turnos"/);
  assert.doesNotMatch(sectionVisibility, /KEEP_HIDDEN/);
  assert.doesNotMatch(sectionVisibility, /setImportantStyle|normalizarPanelConfigActivo/);
  assert.match(index, /data-bc-permisos-cargados="1"/);
  assert.match(index, /:not\(\[data-bc-permisos-cargados="1"\]\)/);
  assert.match(navigation, /getAttribute\("data-bc-permiso"\) !== "1"/);
  assert.match(navigation, /addEventListener\("click",[\s\S]*?true\);/);
  assert.doesNotMatch(fixPermissionLoad, /permisoDegradado|__bcTienePermisoDegradacion/);
  assert.match(operationsHub, /can\(seccion, 'ver'\) && can\(seccion, 'crear'\)/);
  assert.match(operationsHub, /can\('gastos', 'ver'\) && can\('gastos', 'crear'\)/);
  assert.match(pulido, /function normalizarEtiquetaConfig/);
  assert.doesNotMatch(pulido, /data-tab=config\]\{display:flex!important|b\.style\.display='flex'|function configVisible/);
  assert.doesNotMatch(pulidoB, /t\.style\.display='flex'/);
  assert.match(sectionScope, /data-bc-permisos-cargados/);
  assert.match(sectionScope, /target\.getAttribute\('data-bc-permiso'\) === '1'/);
  assert.match(sectionVisibility, /LABELS = \{ config: "Administración", ciclos: "Turnos" \}/);
  assert.match(navigation, /if \(tab === "turnos" \|\| tab === "ciclos"\) \{[\s\S]*tab = "jornada";\s*\}/);
  assert.match(app, /m12-fe5-hide-vales\.js/);
  assert.match(hideVales, /removeChild\(panel\)/, "Vales panel is deliberately removed by the loaded module");
});


test("Sistema agrupa Conectividad y Preferencias; Administración muestra Categorías y Roles y Permisos", () => {
  const normalizedIndex = index.replace(/\r\n/g, "\n");
  const groupStart = normalizedIndex.indexOf('<div class="bc-nav-group expanded" id="nav-config-group">');
  const groupStop = normalizedIndex.indexOf("</div>\n        </div>", groupStart);
  assert.ok(groupStart >= 0, "debe existir el grupo padre Sistema");
  assert.ok(groupStop > groupStart, "el grupo y las subsecciones deben estar anidados");
  const groupMarkup = normalizedIndex.slice(groupStart, groupStop);
  assert.match(groupMarkup, /id="nav-config-toggle"[^>]*aria-expanded="true"/);
  assert.match(groupMarkup, /id="nav-config-subtabs"/);
  assert.ok(groupMarkup.includes('bc-nav-group-label">Sistema</span>'));
  assert.match(groupMarkup, /data-tab="conectividad">Conectividad/);
  assert.match(groupMarkup, /data-tab="preferencias">Preferencias/);
  assert.match(index, /<button class="tab-btn" data-tab="config">Administración<\/button>/);
  const start = index.indexOf('<section id="tab-config"');
  const end = index.indexOf("</section>\\n    </main>", start);
  const admin = index.slice(start, end);
  assert.match(admin, /<h3>Categorías<\/h3>/);
  assert.match(admin, /id="bc-categories-open"/);
  assert.match(admin, /<h3>Roles y Permisos<\/h3>/);
  assert.match(admin, /class="bc-admin-role-runtime" hidden/);
  for (const id of ["form-nuevo-rol", "lista-roles", "msg-roles"]) {
    assert.match(admin, new RegExp('id="' + id + '"'));
  }
  assert.doesNotMatch(admin, /Presentaciones comerciales|Permisos inteligentes/);
  assert.doesNotMatch(groupMarkup, /data-tab="config"/);
});

test("Conectividad y Preferencias tienen iconos SVG, y el grupo tiene desplegable funcional", async () => {
  assert.match(visual, /conectividad:\s*SVG\.pulse/);
  assert.match(visual, /preferencias:\s*SVG\.sliders/);
  assert.match(visual, /function wireConfigGroup\(\)/);
  assert.match(visual, /bc-nav-group\.expanded \.bc-nav-group-items\{display:grid/);
  const dom = new JSDOM(index, { runScripts: "outside-only", url: "https://battlecruiser.test/" });
  const { window } = dom;
  window.eval(visual);
  await new Promise(resolve => window.setTimeout(resolve, 25));
  const toggle = window.document.getElementById("nav-config-toggle");
  const group = window.document.getElementById("nav-config-group");
  assert.ok(toggle && group);
  toggle.click();
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(group.classList.contains("expanded"), false);
  toggle.click();
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(group.classList.contains("expanded"), true);
  dom.window.close();
});

test("el panel de Administración se oculta cuando no es la pestaña seleccionada", () => {
  assert.match(regression, /#tab-config\.bc-reg-config-ready\.visible\{display:block!important\}/);
  assert.doesNotMatch(regression, /#tab-config\.bc-reg-config-ready\{display:block!important\}/);
  assert.match(index, /<section id="tab-config" class="tab-panel">/);
});

test("al abrirse el shell, todas las rutas y paneles permanecen cerrados hasta cargar permisos", async () => {
  const html = index.replace('<div class="app-shell" id="app-shell">', '<div class="app-shell visible" id="app-shell">');
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://battlecruiser.test/" });
  const { window } = dom;
  const { document } = window;
  window.console.warn = () => {};
  window._usuarioActual = null;
  window._permisosCargaExitosa = false;
  window._permisosEfectivos = {};
  window.eval(permissions);
  await new Promise(resolve => window.setTimeout(resolve, 20));
  assert.equal(document.getElementById("app-shell").getAttribute("data-bc-permisos-cargados"), "0");
  for (const button of document.querySelectorAll("#tabs .tab-btn[data-tab]")) {
    assert.equal(button.getAttribute("data-bc-permiso"), "0", "ruta abierta sin permisos: " + button.dataset.tab);
    assert.equal(button.classList.contains("hidden"), true, "ruta no oculta durante carga: " + button.dataset.tab);
  }
  for (const panel of document.querySelectorAll(".main-content > .tab-panel")) {
    assert.equal(panel.getAttribute("data-bc-permiso"), "0", "panel abierto sin permisos: " + panel.id);
    assert.equal(panel.classList.contains("visible"), false, "panel visible durante carga: " + panel.id);
  }
  assert.equal(document.getElementById("form-categoria").classList.contains("hidden"), true);
  assert.equal(document.getElementById("form-unidad"), null,
    "el CRUD separado de unidades fue retirado de Administración");
  assert.equal(document.getElementById("lista-unidades"), null);
  dom.window.close();
});

test("la Dependienta ve solo módulos concedidos y conserva las excepciones personales", async () => {
  const html = index.replace('<div class="app-shell" id="app-shell">', '<div class="app-shell visible" id="app-shell">');
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://battlecruiser.test/" });
  const { window } = dom;
  const { document } = window;
  window.console.warn = () => {};
  window._usuarioActual = { id: "dependienta-test", rol: "Dependienta" };
  window._permisosCargaExitosa = true;
  window._permisosEfectivos = {
    comunicacion: { ver: true, crear: true },
    gastos: { ver: true, crear: true },
    incidencias: { ver: true, crear: true },
    mermas: { ver: true, crear: true },
    turnos: { ver: true },
    ventas: { ver: true, crear: true }
  };
  window.eval(permissions);
  window.aplicarPermisosAInterfaz();

  const allowed = ["jornada", "precios", "pendientes", "comunicacion", "conectividad", "preferencias"];
  const denied = ["resumen", "productos", "ventas", "almacenes", "reportes", "inventario", "movimientos", "mando", "usuarios", "config", "transferencias", "turnos", "ciclos"];
  for (const name of allowed) {
    const btn = document.querySelector('#tabs .tab-btn[data-tab="' + name + '"]');
    assert.equal(btn.getAttribute("data-bc-permiso"), "1", "debe permitir " + name);
  }
  for (const name of denied) {
    const btn = document.querySelector('#tabs .tab-btn[data-tab="' + name + '"]');
    assert.equal(btn.getAttribute("data-bc-permiso"), "0", "no debe permitir " + name);
    const panel = document.getElementById("tab-" + name);
    assert.equal(panel.getAttribute("data-bc-permiso"), "0", "panel cerrado: " + name);
  }
  assert.equal(window.tienePermiso("auditoria", "ver"), false, "Pendientes no concede acceso a Auditoría");
  assert.equal(window.tienePermiso("ventas", "ver"), true, "la política POS no altera el permiso backend");
  assert.equal(window.__BC_ROUTE_CAN_VIEW__("ventas"), false, "la Dependienta no entra al POS legado");

  window.safeInit = function (name, init) { if (name === "tabs") init(); };
  window.eval(navigation);
  window.irATab("productos");
  assert.equal(document.querySelector('#tabs .tab-btn[data-tab="productos"]').classList.contains("active"), false,
    "irATab no debe abrir una ruta sin permiso aunque se invoque directamente");
  window.irATab("jornada");
  assert.equal(document.querySelector('#tabs .tab-btn[data-tab="jornada"]').classList.contains("active"), true,
    "irATab permite una ruta autorizada");
  assert.equal(document.getElementById("tab-jornada").classList.contains("visible"), true);
  dom.window.close();
});

test("Administración solo se abre con permiso de Categorías; roles y Presentaciones no habilitan la ruta", async () => {
  const html = index.replace('<div class="app-shell" id="app-shell">', '<div class="app-shell visible" id="app-shell">');
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://battlecruiser.test/" });
  const { window } = dom;
  const { document } = window;
  window._usuarioActual = { id: "catalog-role", rol: "Catalogador" };
  window._permisosCargaExitosa = true;
  window._permisosEfectivos = { presentaciones: { ver: true }, unidades: { ver: false }, usuarios: { ver: true } };
  window.eval(permissions);
  window.aplicarPermisosAInterfaz();
  assert.equal(document.querySelector('#tabs .tab-btn[data-tab="config"]').getAttribute("data-bc-permiso"), "0");
  assert.equal(document.querySelector('#tabs .tab-btn[data-tab="usuarios"]').getAttribute("data-bc-permiso"), "1",
    "el permiso de Usuarios sigue habilitando su propia ruta, no Administración");
  assert.equal(window.tienePermiso("presentaciones", "ver"), true);
  assert.equal(window.tienePermiso("usuarios", "ver"), true);
  dom.window.close();

  const noCatalogDom = new JSDOM(html, { runScripts: "outside-only", url: "https://battlecruiser.test/" });
  const noCatalogWindow = noCatalogDom.window;
  noCatalogWindow._usuarioActual = { id: "legacy-units-role", rol: "Catalogador" };
  noCatalogWindow._permisosCargaExitosa = true;
  noCatalogWindow._permisosEfectivos = { unidades: { ver: true } };
  noCatalogWindow.eval(permissions);
  noCatalogWindow.aplicarPermisosAInterfaz();
  assert.equal(noCatalogWindow.document.querySelector('#tabs .tab-btn[data-tab="config"]').getAttribute("data-bc-permiso"), "0",
    "unidades por sí solo no debe abrir Administración");
  noCatalogDom.window.close();

  const categoryDom = new JSDOM(html, { runScripts: "outside-only", url: "https://battlecruiser.test/" });
  const categoryWindow = categoryDom.window;
  categoryWindow._usuarioActual = { id: "category-role", rol: "Catalogador" };
  categoryWindow._permisosCargaExitosa = true;
  categoryWindow._permisosEfectivos = { categorias: { ver: true } };
  categoryWindow.eval(permissions);
  categoryWindow.aplicarPermisosAInterfaz();
  assert.equal(categoryWindow.document.querySelector('#tabs .tab-btn[data-tab="config"]').getAttribute("data-bc-permiso"), "1",
    "el permiso real de Categorías debe habilitar Administración");
  categoryDom.window.close();
});

test("ver y crear son permisos independientes; crear no abre la navegación", async () => {
  const html = index.replace('<div class="app-shell" id="app-shell">', '<div class="app-shell visible" id="app-shell">');
  const dom = new JSDOM(html, { runScripts: "outside-only", url: "https://battlecruiser.test/" });
  const { window } = dom;
  const { document } = window;
  window.console.warn = () => {};
  window._usuarioActual = { id: "role-test", rol: "Operador" };
  window._permisosCargaExitosa = true;
  window._permisosEfectivos = { productos: { crear: true }, reportes: { ver: true } };
  window.eval(permissions);
  window.aplicarPermisosAInterfaz();
  assert.equal(document.querySelector('#tabs .tab-btn[data-tab="productos"]').getAttribute("data-bc-permiso"), "0");
  assert.equal(document.querySelector('#tabs .tab-btn[data-tab="reportes"]').getAttribute("data-bc-permiso"), "1");
  assert.equal(window.tienePermiso("productos", "crear"), true);
  assert.equal(window.tienePermiso("productos", "ver"), false);
  assert.equal(window.tienePermiso("reportes", "crear"), false);
  assert.equal(window.tienePermiso("reportes", "ver"), true);
  dom.window.close();
});

test("app shell, application and Service Worker stay release-aligned and load refreshed navigation modules", () => {
  const { appVersion } = assertPwaReleaseAligned(assert,{app,serviceWorker,index});
  assert.ok(index.includes('href="style.css?v=' + appVersion + '"'));
  assert.match(app, /\["permisos-navegacion\.js","67\.13"\]/);
  assert.match(serviceWorker, /(?:\.\/)?js\/permisos-navegacion\.js\?v=67\.13/, "Service Worker debe precargar la misma versión de app.js");
  assert.ok(index.includes("js/navegacion.js?v=9.5.66"));
  assert.ok(serviceWorker.includes("js/navegacion.js?v=9.5.66"));
  assert.ok(app.includes('["m29-turnos-organizacion.js","29.23"]'));
  assert.ok(app.includes('["bc7-legacy-history.js","1.0"]'));
  assert.ok(serviceWorker.includes("js/m29-turnos-organizacion.js?v=29.23"));
  assert.ok(serviceWorker.includes("js/bc7-legacy-history.js?v=1.0"));
  assert.match(app, /\["bc7-jornada-ui\.js","8.26"\]/);
  assert.match(app, /\["ui-visual-salon\.js","54\.4"\]/);
  assert.ok(app.includes('["hotfix-regresiones-20260902.js","20261219.2"]'));
  assert.ok(serviceWorker.includes("./js/hotfix-regresiones-20260902.js?v=20261219.2"));
  assert.match(app, /\["hotfix-secciones-visibles-20260903\.js","20261030\.1"\]/);
});
