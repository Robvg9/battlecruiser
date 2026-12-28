// BattleCruiser — read-only PR preview boundary.
// This file loads before Supabase JS so every SDK request passes through this guard.
(function () {
  "use strict";
  var PREVIEW_ORIGINS = new Set([
    "https://bc-pr-224-battlecruiser.robvg9.workers.dev",
    "https://ux-jornada-status-colors-transfer-modern-picker-battlecruiser.robvg9.workers.dev"
  ]);
  var PREVIEW_HOST_PATTERN = /^https:\/\/[a-z0-9][a-z0-9-]*-battlecruiser\.robvg9\.workers\.dev$/i;
  var SUPABASE_ORIGIN = "https://papxnkkjtkxsitcsvcme.supabase.co";
  var currentOrigin = String(window.location.origin || "");
  if (!PREVIEW_ORIGINS.has(currentOrigin) && !PREVIEW_HOST_PATTERN.test(currentOrigin)) return;

  window.__BC_PREVIEW_READ_ONLY__ = true;
  window.__BC_PREVIEW_SW_DISABLED__ = true;
  window.__BC_PREVIEW_GUARD_VERSION__ = "1.5";

  // Branch-preview URLs are reused between commits. A persistent PWA worker can
  // keep serving an older shell/assets on that same origin, so previews must not
  // retain or register a Service Worker. Unregister only this preview origin;
  // never clear Cache Storage, IndexedDB, LocalStorage or queued operations.
  function disablePreviewServiceWorker() {
    var serviceWorker = window.navigator && window.navigator.serviceWorker;
    if (!serviceWorker || typeof serviceWorker.getRegistrations !== "function") return;
    var currentUrl;
    try { currentUrl = new URL(window.location.href); } catch (_) { return; }
    var bypassParam = "__bc_preview_sw_bypass";
    var bypassReload = currentUrl.searchParams.get(bypassParam) === "1";

    Promise.resolve(serviceWorker.getRegistrations()).then(function (registrations) {
      var localRegistrations = (registrations || []).filter(function (registration) {
        try { return new URL(registration.scope).origin === currentOrigin; }
        catch (_) { return false; }
      });
      if (!localRegistrations.length) return;
      return Promise.all(localRegistrations.map(function (registration) {
        return Promise.resolve(registration.unregister()).then(function (unregistered) {
          return unregistered === true;
        }, function () { return false; });
      })).then(function (results) {
        var removed = results.some(function (unregistered) { return unregistered; });
        if (!removed) {
          console.warn("[BattleCruiser Preview] No se pudo retirar el Service Worker anterior; la vista previa puede estar controlada por una versión vieja.");
          return;
        }
        if (!bypassReload && serviceWorker.controller && typeof window.location.replace === "function") {
          currentUrl.searchParams.set(bypassParam, "1");
          window.location.replace(currentUrl.href);
        }
      });
    }).catch(function (error) {
      console.warn("[BattleCruiser Preview] No se pudo comprobar el Service Worker:", error && error.name ? error.name : "error");
    });
  }

  disablePreviewServiceWorker();

  // RPCs whose contracts are read-only. Every other PostgREST RPC is denied
  // in preview rather than risking a write to the single LIVE Supabase project.
  var SAFE_RPC_PREFIXES = [
    "obtener_", "listar_", "consultar_", "buscar_", "ver_",
    "perfil_", "permisos_", "turno_actual_", "bc5_mis_",
    "bc5_previsualizar_", "bc5_estado_",
    "bc7_obtener_", "bc7_estado_", "bc7_movimientos_",
    "bc7_productos_ajuste_", "bc7_liquidacion_", "bc7_ventas_",
    "bc7_finanzas_", "bc7_previsualizar_"
  ];
  var SAFE_RPC_EXACT = new Set([
    "turno_actual_usuario",
    "perfil_usuario_actual",
    "permisos_usuario_actual",
    "bc_actor_is_admin",
    "tiene_permiso",
    "bc5_mis_jornadas",
    "bc7_movimientos_sesion",
    // Read-only listing of completed transfers not yet attributed to a Jornada.
    // Its server-side auth and responsible/admin checks remain authoritative.
    "bc7_transferencias_pendientes_vinculo_jornada",
    // Read-only inventory projections and the last confirmed physical count.
    // The database functions enforce reportes/ver for the authenticated caller.
    "inventario_enriquecido",
    "inventario_mixto_enriquecido",
    "inventario_ultimo_cuadre_final",
    // Read-only price-change history; the function checks auth and reportes/ver.
    "bc_movimientos_historial_cambios_precio",
    // Read-only archive listing; the function checks auth, products/edit and admin.
    "bc_inventory_archived_products",
    // Read-only warehouse windows and movement history; both enforce report permission server-side.
    "bc_movimientos_resumen_ventanas",
    "movimientos_producto",
    "listar_receptores_transferencia",
    "obtener_transferencia_compartir",
    "listar_movimientos_caja",
    "listar_reinversiones",
    "bc7_obtener_revision_jornada_rectificada",
    "bc7_obtener_revision_jornada"
  ]);
  function isReadRpc(name) {
    return SAFE_RPC_EXACT.has(name) || SAFE_RPC_PREFIXES.some(function (prefix) {
      return name.indexOf(prefix) === 0;
    });
  }
  function denied(url, method) {
    return new Response(JSON.stringify({
      code: "BC_PREVIEW_READ_ONLY",
      message: "El preview está conectado a la base LIVE en modo de solo lectura. La operación no se aplicó."
    }), {
      status: 403,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-BattleCruiser-Preview": "read-only",
        "Vary": "Origin"
      }
    });
  }
  var nativeFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    var url;
    try {
      var source = typeof input === "string" ? input : input && input.url;
      url = new URL(source, window.location.href);
    } catch (_) {
      return nativeFetch(input, init);
    }
    if (url.origin !== SUPABASE_ORIGIN) return nativeFetch(input, init);
    var method = String((init && init.method) || (input && input.method) || "GET").toUpperCase();
    var path = url.pathname;
    // Supabase Auth and the two allowlisted login/recovery proxy calls are
    // required to authenticate the reviewer's own account. They do not mutate
    // BattleCruiser inventory, transfers, cash or operational records.
    if (path.indexOf("/auth/v1/") === 0) return nativeFetch(input, init);
    if (path === "/functions/v1/bc-username-login" ||
        path === "/functions/v1/bc-password-recovery-admin") return nativeFetch(input, init);

    if (path.indexOf("/functions/v1/") === 0) return Promise.resolve(denied(url, method));
    if (path.indexOf("/rest/v1/rpc/") === 0) {
      var rpcName = decodeURIComponent(path.slice("/rest/v1/rpc/".length));
      if (method === "POST" && isReadRpc(rpcName)) return nativeFetch(input, init);
      return Promise.resolve(denied(url, method));
    }
    if (path.indexOf("/rest/v1/") === 0) {
      if (method === "GET" || method === "HEAD") return nativeFetch(input, init);
      return Promise.resolve(denied(url, method));
    }
    if (path.indexOf("/storage/v1/") === 0) {
      if (method === "GET" || method === "HEAD") return nativeFetch(input, init);
      return Promise.resolve(denied(url, method));
    }
    return nativeFetch(input, init);
  };

  function showNotice() {
    var shell = document.getElementById("app-shell");
    if (!shell || document.getElementById("bc-preview-read-only")) return;
    var notice = document.createElement("aside");
    notice.id = "bc-preview-read-only";
    notice.setAttribute("role", "status");
    notice.style.cssText = "margin:10px 12px;padding:10px 13px;border:1px solid #c9a24d;border-radius:8px;background:#3a301b;color:#ffedc5;font:600 12px/1.45 Inter,system-ui,sans-serif;";
    notice.textContent = "PREVIEW · consulta de datos LIVE. Las peticiones de escritura contra Supabase están bloqueadas en este entorno.";
    shell.insertBefore(notice, shell.firstChild);
  }
  window.addEventListener("bc:ui-ready", showNotice);
  document.addEventListener("DOMContentLoaded", showNotice, { once: true });
  if (document.readyState !== "loading") showNotice();
})();
