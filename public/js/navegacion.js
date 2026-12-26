// ==== Battlecruiser · js/navegacion.js ====
// v9.5.66 — Android/PWA back navigation across tabs and transient UI.
// Bloqueo en fase capture: ningún otro listener recibe una ruta sin permiso efectivo.
document.addEventListener("click", function (event) {
  var denied = event.target && event.target.closest
    ? event.target.closest(".tab-btn[data-tab]")
    : null;
  if (!denied) return;
  var shell = document.getElementById("app-shell");
  var permisosCargados = shell && shell.getAttribute("data-bc-permisos-cargados") === "1";
  if (permisosCargados && denied.getAttribute("data-bc-permiso") === "1") return;
  event.preventDefault();
  event.stopPropagation();
  if (typeof event.stopImmediatePropagation === "function") event.stopImmediatePropagation();
}, true);
// Navegación por tabs y menú lateral. Visibilidad = autoridad de aplicarPermisosAInterfaz.
// v9.2.80 — M26.5-FE: almacenes carga stock; ventas sincroniza turno del usuario.

function irATab(tab) {
  if (!tab) return;
  if ((tab === "productos" || tab === "movimientos") && window.BCInventoryWorkspace &&
      window.BCInventoryWorkspace.canOpen(tab)) {
    window.BCInventoryWorkspace.openFromNavigation(tab);
    return;
  }
  if (tab === "turnos" || tab === "ciclos") {
    // Alias históricos: la navegación siempre aterriza en la jornada canónica BC7.
    tab = "jornada";
  }
  var btn = document.querySelector('.tab-btn[data-tab="' + tab + '"]');
  var shell = document.getElementById("app-shell");
  var permisosCargados = shell && shell.getAttribute("data-bc-permisos-cargados") === "1";
  if (!btn || !permisosCargados || btn.getAttribute("data-bc-permiso") !== "1" ||
      btn.classList.contains("hidden") || btn.classList.contains("tab-sin-permiso") ||
      btn.style.display === "none") {
    console.warn("[BattleCruiser] irATab: pestaña no autorizada:", tab);
    return;
  }
  btn.click();
}

safeInit("tabs", function () {
  var tabsEl = document.getElementById("tabs");
  if (!tabsEl) return;
  var ultimaTab = null;
  tabsEl.addEventListener("click", function (e) {
    var btn = e.target.closest(".tab-btn");
    if (!btn) return;
    if (btn.getAttribute("data-bc-permiso") !== "1" ||
        btn.classList.contains("hidden") || btn.classList.contains("tab-sin-permiso") ||
        btn.style.display === "none") {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      return;
    }
    var t = btn.dataset.tab;
    if ((t === "productos" || t === "movimientos") && window.BCInventoryWorkspace &&
        window.BCInventoryWorkspace.canOpen(t)) {
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
      window.BCInventoryWorkspace.openFromNavigation(t);
      return;
    }
    var mismoTab = (t === ultimaTab && btn.classList.contains("active"));

    document.querySelectorAll(".tab-btn").forEach(function (b) { b.classList.remove("active"); });
    document.querySelectorAll(".tab-panel").forEach(function (p) { p.classList.remove("visible"); });
    btn.classList.add("active");
    var panel = document.getElementById("tab-" + t);
    if (panel) panel.classList.add("visible");
    ultimaTab = t;

    if (mismoTab) {
      if (t !== "pendientes" && typeof cerrarDetalleOperacion === "function") cerrarDetalleOperacion();
      return;
    }

    if (t === "pendientes") {
      if (typeof refrescarPanelPendientes === "function") refrescarPanelPendientes();
    } else if (t === "resumen") {
      if (typeof refrescarCentroControl === "function") refrescarCentroControl();
    } else if (t === "productos") {
      if (typeof renderProductosLista === "function" && typeof _cache !== "undefined" && (_cache.productos || []).length) renderProductosLista();
      else if (typeof refrescarProductos === "function") refrescarProductos();
    } else if (t === "almacenes") {
      // M26.5-FE: almacenes + stock juntos (evita falso "sin productos")
      if (typeof refrescarAlmacenes === "function") {
        Promise.resolve(refrescarAlmacenes()).then(function () {
          if (typeof refrescarStockYSelects === "function") return refrescarStockYSelects();
        }).catch(function (err) {
          console.warn("[BattleCruiser] refresco almacenes/stock", err);
        });
      } else if (typeof refrescarStockYSelects === "function") {
        refrescarStockYSelects();
      }
    } else if (t === "ventas") {
      // M26.5-FE: turno del usuario actual → UI de venta coherente
      var afterTurno = function () {
        if (typeof actualizarPanelAlmacenVenta === "function") actualizarPanelAlmacenVenta();
        if (typeof refrescarVentas === "function") refrescarVentas();
      };
      if (typeof window.__BC_M25_refrescarTurno === "function") {
        Promise.resolve(window.__BC_M25_refrescarTurno()).then(afterTurno).catch(afterTurno);
      } else if (typeof refrescarTurnoActual === "function") {
        Promise.resolve(refrescarTurnoActual()).then(afterTurno).catch(afterTurno);
      } else {
        afterTurno();
      }
    } else if (t === "transferencias") {
      if (typeof refrescarTransferencias === "function") refrescarTransferencias();
    } else if (t === "reportes") {
      if (typeof refrescarReportes === "function") refrescarReportes();
    } else if (t === "inventario") {
      if (window.BCInventoryWorkspace && window.BCInventoryWorkspace.isMounted()) window.BCInventoryWorkspace.activateFromRoot();
      if (typeof refrescarInventario === "function") refrescarInventario();
    } else if (t === "movimientos") {
      if (typeof refrescarMovimientos === "function") refrescarMovimientos();
    } else if (t === "turnos") {
      if (typeof refrescarTurnos === "function") refrescarTurnos();
    } else if (t === "ciclos") {
      if (typeof refrescarCiclos === "function") refrescarCiclos();
    } else if (t === "operacion") {
      if (typeof refrescarOperacion === "function") refrescarOperacion();
    } else if (t === "comunicacion") {
      if (typeof refrescarComunicacion === "function") refrescarComunicacion();
    } else if (t === "mando") {
      if (typeof refrescarPanelAuditoria === "function") refrescarPanelAuditoria();
    } else if (t === "usuarios") {
      var infoEl = document.getElementById("usuario-actual-info");
      if (infoEl && typeof _usuarioActual !== "undefined" && _usuarioActual) {
        infoEl.textContent = "Sesión: " + (_usuarioActual.nombre || "") + (_usuarioActual.rol ? " · " + _usuarioActual.rol : "");
      }
      if (typeof refrescarUsuarios === "function") refrescarUsuarios();
    } else if (t === "conectividad") {
      if (typeof renderDiagnosticoConfig === "function") renderDiagnosticoConfig();
    } else if (t === "config") {
      if (typeof refrescarRolesAdmin === "function") refrescarRolesAdmin();
      if (typeof refrescarConfiguracion === "function") refrescarConfiguracion();
      ["categorias", "unidades"].forEach(function (tabla) {
        var refrescar = window["_refrescarCatalogo_" + tabla];
        if (typeof refrescar === "function") refrescar();
      });
    }
    if (t !== "pendientes" && typeof cerrarDetalleOperacion === "function") cerrarDetalleOperacion();
  });

  // Mirror in-app tab navigation in the browser history so Android Back returns
  // to the previous BattleCruiser view instead of leaving the installed PWA.
  (function instalarNavegacionAtrasPWA() {
    if (!window.history || window.__BC_BACK_NAV_INSTALLED__) return;
    window.__BC_BACK_NAV_INSTALLED__ = true;

    function canonicalTab(value) {
      return value;
    }
    function currentTab() {
      var active = document.querySelector(".tab-btn.active[data-tab]");
      return canonicalTab(active && active.getAttribute("data-tab"));
    }
    function writeTabState(tab, replace) {
      if (!tab) return;
      var state = Object.assign({}, window.history.state || {}, {
        bcBattleCruiser: true,
        tab: canonicalTab(tab)
      });
      delete state.bcBattleCruiserWorkspace;
      delete state.view;
      if (replace) window.history.replaceState(state, "", window.location.href);
      else window.history.pushState(state, "", window.location.href);
    }

    var initialTab = currentTab();
    var initialState = window.history.state;
    if (initialState && initialState.bcBattleCruiser === true) {
      writeTabState(initialTab, true);
    } else {
      writeTabState(initialTab, true);
      var rootState = Object.assign({}, window.history.state || {}, {
        bcBattleCruiser: true,
        bcBattleCruiserRoot: true,
        tab: canonicalTab(initialTab)
      });
      window.history.pushState(rootState, "", window.location.href);
    }

    var restoring = false;
    tabsEl.addEventListener("click", function (event) {
      var btn = event.target && event.target.closest
        ? event.target.closest(".tab-btn[data-tab]")
        : null;
      if (!btn || restoring) return;
      var tab = canonicalTab(btn.getAttribute("data-tab"));
      if (!tab) return;
      if ((tab === "productos" || tab === "movimientos") && window.BCInventoryWorkspace &&
          window.BCInventoryWorkspace.canOpen(tab)) {
        window.BCInventoryWorkspace.setView(tab, { history: true, refresh: true, forceRoot: true });
        return;
      }
      if (tab === currentTab()) return;
      writeTabState(tab, false);
    }, true);

    window.addEventListener("popstate", function (event) {
      var activeTab = currentTab();
      var manager = window.BCModalManager;
      if (manager && typeof manager.closeTopmost === "function" && manager.closeTopmost()) {
        writeTabState(activeTab, false);
        return;
      }
      var sidebar = document.getElementById("sidebar");
      if (sidebar && sidebar.classList.contains("open") &&
          typeof window._battlecruiserCerrarMenuLateral === "function") {
        window._battlecruiserCerrarMenuLateral();
        writeTabState(activeTab, false);
        return;
      }

      var state = event.state;
      if (state && state.bcBattleCruiserWorkspace === true && window.BCInventoryWorkspace &&
          window.BCInventoryWorkspace.isMounted()) {
        window.BCInventoryWorkspace.restoreFromHistory(state.view || "inventario");
        return;
      }
      var targetTab = state && state.bcBattleCruiser === true
        ? canonicalTab(state.tab)
        : null;
      if (targetTab === "inventario" && window.BCInventoryWorkspace &&
          window.BCInventoryWorkspace.isMounted() && !(state && state.bcBattleCruiserWorkspace)) {
        window.BCInventoryWorkspace.restoreFromHistory("inventario");
        return;
      }
      if (!targetTab || targetTab === activeTab) return;

      var target = document.querySelector('.tab-btn[data-tab="' + targetTab + '"]');
      if (!target || target.getAttribute("data-bc-permiso") !== "1" ||
          target.classList.contains("hidden") || target.classList.contains("tab-sin-permiso") ||
          target.style.display === "none") {
        writeTabState(activeTab, false);
        return;
      }
      restoring = true;
      try {
        target.click();
      } finally {
        restoring = false;
      }
    });
  })();
});

safeInit("resumen-alertas-accion", function () {
  var panel = document.getElementById("tab-resumen");
  if (!panel) return;
  var manejar = function (target) {
    var accion = target.closest("[data-ir-tab]");
    if (!accion) return;
    irATab(accion.getAttribute("data-ir-tab"));
  };
  panel.addEventListener("click", function (e) { manejar(e.target); });
  panel.addEventListener("keydown", function (e) {
    if (e.key === "Enter" || e.key === " ") {
      manejar(e.target);
      if (e.target.closest("[data-ir-tab]")) e.preventDefault();
    }
  });
});

safeInit("resumen-movs-accion", function () {
  var movsEl = document.getElementById("resumen-movs-lista");
  if (!movsEl) return;
  var abrir = function (target) {
    var item = target.closest(".resumen-mov-item[data-mov-tab]");
    if (!item) return;
    var tab = item.getAttribute("data-mov-tab");
    var tipo = item.getAttribute("data-mov-tipo") || "";
    var id = item.getAttribute("data-mov-id") || "";

    // Transferencias y Vales están deliberadamente fuera del menú por política.
    // Desde el resumen, conserva el ID y abre el historial autorizado de Movimientos.
    if ((tab === "transferencias" || tab === "vales") && id) {
      window.__BC_M51_PENDING_SUMMARY_MOVE = { tipo: tipo, id: id };
      irATab("movimientos");
      return;
    }
    irATab(tab);
  };
  movsEl.addEventListener("click", function (e) { abrir(e.target); });
  movsEl.addEventListener("keydown", function (e) {
    if (e.key === "Enter" || e.key === " ") {
      if (e.target.closest(".resumen-mov-item[data-mov-tab]")) {
        e.preventDefault();
        abrir(e.target);
      }
    }
  });
});

safeInit("menu-lateral", function () {
  var sidebar = document.getElementById("sidebar");
  var backdrop = document.getElementById("sidebar-backdrop");
  var toggleBtn = document.getElementById("sidebar-toggle-btn");
  var closeBtn = document.getElementById("sidebar-close-btn");
  if (!sidebar || !backdrop || !toggleBtn || !closeBtn) return;
  function abrirMenu() {
    sidebar.classList.add("open");
    backdrop.classList.add("visible");
    toggleBtn.setAttribute("aria-expanded", "true");
  }
  function cerrarMenu() {
    sidebar.classList.remove("open");
    backdrop.classList.remove("visible");
    toggleBtn.setAttribute("aria-expanded", "false");
  }
  toggleBtn.addEventListener("click", function () {
    sidebar.classList.contains("open") ? cerrarMenu() : abrirMenu();
  });
  closeBtn.addEventListener("click", cerrarMenu);
  backdrop.addEventListener("click", cerrarMenu);
  sidebar.addEventListener("click", function (e) {
    if (e.target.closest(".tab-btn")) cerrarMenu();
  });
  window._battlecruiserCerrarMenuLateral = cerrarMenu;
});

window.addEventListener("DOMContentLoaded", function () {
  if (document.querySelector("script[data-bc-m18]")) return;
  var s = document.createElement("script");
  s.src = "js/ciclos-unificacion.js?v=18";
  s.dataset.bcM18 = "true";
  s.async = false;
  document.body.appendChild(s);
});
