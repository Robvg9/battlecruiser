/* BattleCruiser Service Worker — v9.5.273
 * App shell: network-first with a versioned offline cache fallback.
 * Core shell assets must be cached at install; same-origin JS/CSS/HTML
 * assets are refreshed on successful network reads for later offline use.
 */
var BC_SW_VERSION = "9.5.273";
var BC_SHELL = "battlecruiser-shell-" + BC_SW_VERSION;
var BC_STATIC = "battlecruiser-static-" + BC_SW_VERSION;
var PRECACHE_SHELL = ["./","./index.html","./app.js?v=9.5.273","./style.css?v=9.5.273","./bc7-jornada-inventory-mobile.css?v=20261225.2","./js/offline.js?v=9.5.273","./js/whatsapp-redirections.js?v=1.1","./js/centro-control.js?v=9.5.267-dashboard","./js/mando.js?v=9.5.139","./js/inventario-auditoria.js?v=1.2","./js/comunicacion.js?v=9.5.238-alerts","./js/navegacion.js?v=9.5.66","./js/bc-modal-manager.js?v=1.1","./js/mi-cuenta.js?v=1.3","./js/permisos-navegacion.js?v=67.13","./js/m27-7-almacenes-modal.js?v=27.7f","./js/hotfix-configuracion-20260902.js?v=20261229.1","./js/core.js?v=9.5.267-currency-compact","./js/inventario-detalle.js?v=75","./js/operaciones-financieras.js?v=20261227.1","./js/aprobaciones-admin.js?v=20261228.1","./js/jornada-owner-review.js?v=1.32","./js/ui-operaciones-hub.js?v=43.6","./js/almacenes.js?v=20261220.3","./js/m53-inventario-centro.js?v=53.21","./js/nucleo-operativo.js?v=9.5.69","./js/transferencias.js?v=20261225.2","./js/vales.js?v=20261219.1","./js/reportes.js?v=20261210.2","./js/historial-detalle.js?v=h1.2","./js/mision-d-stock-reposicion.js?v=D.11","./js/ui-usuarios-dashboard.js?v=46.3","./js/m42-reportes-dashboard.js?v=42.5","./js/movimiento-multiple.js?v=20261229.1","./js/auth.js?v=9.5.267-update-version-gate","./js/network-core.js?v=20261211.1","./js/ventas.js?v=20261105.2","./js/m68-ventas-pos-definitivo.js?v=9.5.249","./js/m55-productos-import.js?v=55.5","./js/productos.js?v=20261220.1","./js/presentaciones.js?v=20261221.1","./js/catalogos.js?v=20261106.1","./js/m26-ui-integridad.js?v=26.43","./js/m27-5-ventas-precio-politica.js?v=27.5b7","./js/m27-5-theme-dark-reset.js?v=27.5a3","./js/m27-6-ventas-presentaciones.js?v=27.6g","./js/m75-productos-ui-compacto.js?v=75.19","./js/venta-turno-ui.js?v=9.4.46","./js/m25-fe-sync-turno-ventas.js?v=25.1","./js/m27-6b-venta-payload-pres.js?v=27.6b3","./js/configuracion.js?v=20261209.1","./js/payroll-bridge.js?v=2.2","./js/payroll-economic.js?v=1.7","./js/bc7-jornada-ui.js?v=8.26","./js/bc7-visual-intelligent-planner.js?v=1.13","./js/bc7-periodo-apertura-ui.js?v=1.11","./js/operacion-humana.js?v=9.5.65","./js/hotfix-turno-forceclose-20260902.js?v=20261030.1","./js/configuracion-ajustes-migrados-20260903.js?v=9.4","./js/ui-revision-2026-08.js?v=9.2.23","./js/hotfix-secciones-visibles-20260903.js?v=20261030.1","./js/hotfix-pulido-20260903.js?v=20261105.5","./js/hotfix-17-2-productos-save-20260903.js?v=17.4","./js/hotfix-pulido-20260903b.js?v=20261105.2","./js/section-scope-fix.js?v=20261030.1","./js/m26-11-offline-shell-guard.js?v=20261030.1","./js/hotfix-17-final-loader-20260903.js?v=20261030.2","./js/hotfix-17-13-configuracion-admin-visible-20260903.js?v=20261030.3","./js/m74-pos-archive-retail.js?v=74.6","./js/turno-api.js?v=9.4.9","./js/turnos-maestro.js?v=9.4.9","./js/m29-turnos-organizacion.js?v=29.23","./js/m33-turnos-final.js?v=33.22","./js/bc7-legacy-history.js?v=1.0","./js/m22-sesiones-en-m21.js?v=25.6","./js/m49-turnos-layout-definitivo.js?v=49.7","./js/hotfix-regresiones-20260902.js?v=20261219.2","./js/hotfix-17-4-turnos-tarde-visible-20260903.js?v=17.5","./js/m56-turnos-secuencia-ui.js?v=56.8","./js/m57-turnos-sesion-ux-fix.js?v=57.6","./js/turno-cash-handover-ui.js?v=1.5","./js/m54-movimientos-client-bridge.js?v=54.1","./js/m51-movimientos-centro.js?v=51.13","./js/m52-movimientos-auth-retry.js?v=52.2","./js/compra-multiple.js?v=27.21","./js/compra-vale-style.js?v=61","./js/hotfix-16-5-movimientos-operaciones-flotantes-20260902.js?v=16.15","./js/m76-movimientos-operaciones.js?v=76.8","./js/m77-inventory-workspace.js?v=77.5","./js/product-select-search.js?v=2.8","./js/bajas-multiple.js?v=1.9","./js/bc-product-card-edit.js?v=1.1","./js/bc-owner-quick-actions.js?v=1.5","./js/jornada-price-changes.js?v=1.0.18","./js/turno-runtime-contract-fix.js?v=9.4.1","./js/cache-update-fix.js?v=1.2","./js/usuarios-permisos-rest.js?v=60.7","./js/fix-permisos-rol.js?v=60.2","./js/m12-fe5-hide-vales.js?v=60.1","./js/sync-race-fix.js?v=1.0","./js/online-offline-guard.js?v=1.2","./js/sesiones-operativas-ui.js?v=31.1","./js/ui-visual-salon.js?v=54.4","./js/roles-en-usuarios.js?v=33.7","./js/ui-layout-inteligente.js?v=33.1","./js/alta-usuario-sin-email.js?v=46.4","./js/m22-fe-patches-m21.js?v=22.1","./js/m23-fe-almacenes-turnos.js?v=23.1","./js/m23-1-fe-dinero-icono.js?v=23.2","./js/m24-asignaciones-operativas.js?v=24.4","./js/m24-2-asignar-sesion-ui.js?v=24.6","./js/m24-2-asignaciones-selects-repair.js?v=24.5","./js/m26-ventas-ux.js?v=26.5","./js/m26-6-stock-cart-patch.js?v=26.6","./js/m26-7-ventas-repair.js?v=26.7","./js/m26-8-ventas-cart-confirm.js?v=26.8","./js/m26-9-data-truth.js?v=26.9b5","./js/m26-10-categorias-ventas.js?v=26.10","./js/m26-12-comunicacion-whatsapp.js?v=26.12b","./js/m26-13-comunicacion-ux.js?v=26.13.1","./js/m26-15-comunicacion-layout.js?v=26.15d","./js/fix-permisos-carga.js?v=26.18","./js/sesion-navegacion-reset.js?v=26.11","./js/m27-3-fe-cierre-entrega.js?v=m27-3b11","./js/m27-4-restriccion-turnos-asignados.js?v=27.4","./js/mision-c-tipos-almacen.js?v=C.1","./js/mision-c-editar-tipo-almacen-modal.js?v=C.2b","./js/m-f8-trf-selects-preserve.js?v=F8.3","./js/m-f9-turnos-integrity.js?v=F9.1","./js/m-f12-f17-ui-layout.js?v=F12.1","./js/m28-usuarios-archivado.js?v=28.3","./js/m28-ajustes-archivados.js?v=28.2","./js/m31-turno-asignaciones.js?v=31.2","./js/m34-turnos-filter-final.js?v=34.3","./js/m35-turnos-asignaciones-fix.js?v=35.3","./js/m36-turnos-asignaciones-offline.js?v=36.2","./js/m38-productos-cards.js?v=38.2","./js/m43-productos-layout-fix.js?v=43.3","./js/m44-productos-vistas.js?v=44.6","./js/m45-reportes-ux-final.js?v=45.3","./js/m47-productos-vista-final.js?v=47.6","./js/m50-turno-step1-order.js?v=50.4","./js/p0a-local-reads.js?v=p0a.2","./js/hotfix-inventario-inmediato-20260902.js?v=20260902.1","./js/hotfix-integracion-final-20260902.js?v=20260902.1","./js/hotfix-14-regresiones-20260902.js?v=14.3","./js/bc14-ventas-stock.js?v=2.1","./js/hotfix-17-1-productos-import-flow-20260903.js?v=17.1.1","./js/hotfix-17-3-product-edit-modal-20260903.js?v=17.3","./js/hotfix-17-5-compra-modal-controls-20260903.js?v=17.7","./js/hotfix-17-6-presentaciones-visible-20260903.js?v=17.7","./js/hotfix-pulido-20260903c.js?v=20260903.4","./js/hotfix-pulido-20260903d.js?v=20261103.1","./js/m73-reportes-ux-modal.js?v=73.7","./js/password-recovery-admin.js?v=1.0","./js/loading-guard.js?v=1.0","./js/usuarios-permisos.js?v=9.5.238","./js/ciclos.js?v=1.0","./js/m18-ciclos-ux.js?v=18.3","./js/offline-auth.js?v=1.5","./js/preview-guard.js?v=1.5"];
// Precache shell, static boot scripts, core modules and Inventory workspace first.
// Secondary sections are cached after the first useful screen is interactive.
var PRECACHE_STARTUP_PATHS = new Set(["/","/index.html","/app.js","/style.css","/bc7-jornada-inventory-mobile.css","/js/turno-api.js","/js/turno-runtime-contract-fix.js","/js/turnos-maestro.js","/js/payroll-bridge.js","/js/payroll-economic.js","/js/bc7-jornada-ui.js","/js/bc7-visual-intelligent-planner.js","/js/bc7-periodo-apertura-ui.js","/js/cache-update-fix.js","/js/usuarios-permisos-rest.js","/js/permisos-navegacion.js","/js/fix-permisos-rol.js","/js/m12-fe5-hide-vales.js","/js/configuracion.js","/js/sync-race-fix.js","/js/online-offline-guard.js","/js/operaciones-financieras.js","/js/aprobaciones-admin.js","/js/jornada-owner-review.js","/js/m26-ui-integridad.js","/js/sesiones-operativas-ui.js","/js/ui-visual-salon.js","/js/roles-en-usuarios.js","/js/m27-7-almacenes-modal.js","/js/mision-c-tipos-almacen.js","/js/mision-c-editar-tipo-almacen-modal.js","/js/mision-d-stock-reposicion.js","/js/m-f8-trf-selects-preserve.js","/js/inventario-detalle.js","/js/movimiento-multiple.js","/js/m54-movimientos-client-bridge.js","/js/m51-movimientos-centro.js","/js/m52-movimientos-auth-retry.js","/js/hotfix-16-5-movimientos-operaciones-flotantes-20260902.js","/js/m53-inventario-centro.js","/js/m38-productos-cards.js","/js/m43-productos-layout-fix.js","/js/m44-productos-vistas.js","/js/m47-productos-vista-final.js","/js/m55-productos-import.js","/js/m75-productos-ui-compacto.js","/js/m76-movimientos-operaciones.js","/js/product-select-search.js","/js/bajas-multiple.js","/js/bc-product-card-edit.js","/js/hotfix-17-1-productos-import-flow-20260903.js","/js/hotfix-17-2-productos-save-20260903.js","/js/hotfix-17-3-product-edit-modal-20260903.js","/js/hotfix-17-6-presentaciones-visible-20260903.js","/js/m77-inventory-workspace.js","/js/preview-guard.js","/js/core.js","/js/auth.js","/js/offline.js","/js/whatsapp-redirections.js","/js/network-core.js","/js/loading-guard.js","/js/centro-control.js","/js/navegacion.js","/js/productos.js","/js/presentaciones.js","/js/almacenes.js","/js/transferencias.js","/js/vales.js","/js/ventas.js","/js/catalogos.js","/js/usuarios-permisos.js","/js/mando.js","/js/reportes.js","/js/historial-detalle.js","/js/nucleo-operativo.js","/js/operacion-humana.js","/js/ciclos.js","/js/m18-ciclos-ux.js","/js/venta-turno-ui.js","/js/comunicacion.js","/js/hotfix-configuracion-20260902.js","/js/bc-modal-manager.js","/js/mi-cuenta.js","/js/m27-5-theme-dark-reset.js","/js/offline-auth.js","/js/configuracion-ajustes-migrados-20260903.js","/js/hotfix-secciones-visibles-20260903.js"]);
var PRECACHE_STARTUP = PRECACHE_SHELL.filter(function(assetUrl) { return PRECACHE_STARTUP_PATHS.has(new URL(assetUrl, self.location.href).pathname); });
var PRECACHE_DEFERRED = PRECACHE_SHELL.filter(function(assetUrl) { return PRECACHE_STARTUP.indexOf(assetUrl) < 0; });

var PRECACHE_STATIC = ["./manifest.json", "./favicon.png", "./icons/icon-192x192.png", "./icons/icon-512x512.png", "./vendor/supabase.js?v=2.117.3"];
// The UMD Supabase client is a required runtime dependency, so cache this pinned public CDN asset for offline boot.
var BC_OFFLINE_EXTERNAL = [];

// A CDN can briefly serve the previous HTML under a new release cache key.
// Fail closed rather than activating a mixed-release offline shell.
async function validateReleaseResponse(request, response) {
  if (!response || !response.ok) return response;
  var url = new URL(request.url);
  var isDocument = url.pathname === "/" || url.pathname === "/index.html";
  var isApp = url.pathname === "/app.js";
  if (!isDocument && !isApp) return response;
  var body = await response.clone().text();
  var version = isApp ? (url.searchParams.get("v") || BC_SW_VERSION) : BC_SW_VERSION;
  var expected = isDocument ? 'src="app.js?v=' + version + '"' : 'const VERSION="' + version + '"';
  if (!body.includes(expected)) {
    var error = new Error("Release shell mismatch: " + url.pathname + " expected " + version);
    error.bcReleaseMismatch = true;
    throw error;
  }
  return response;
}

function esFalloTransitorioPrecache(error) {
  if (!error) return false;
  if (error.bcReleaseMismatch) return true;
  var status = Number(error.bcHttpStatus) || 0;
  if (status === 408 || status === 425 || status === 429 || status >= 500) return true;
  return error.name === "TypeError" || error.name === "AbortError" || error.name === "TimeoutError";
}
function precacheLocalAssets(cache, assetUrls, options) {
  options = options || {};
  var nextIndex = 0, concurrency = Math.max(1, Math.min(Number(options.concurrency) || 4, assetUrls.length || 1));
  function createRequest(assetUrl) {
    return new Request(new URL(assetUrl, self.location.href).toString(), {
      mode: "same-origin", credentials: "same-origin", cache: "no-store",
      headers: { "cache-control": "no-cache, no-store, max-age=0", "pragma": "no-cache" }
    });
  }
  function precacheOne(assetUrl) {
    function attempt(remaining, attemptNumber) {
      var request = createRequest(assetUrl);
      return fetch(request).then(function(response) {
        if (!response || !response.ok) {
          var error = new Error("Failed to precache required app asset: " + assetUrl + " (HTTP " + (response ? response.status : "no response") + ")");
          error.bcHttpStatus = response ? Number(response.status) || 0 : 0;
          throw error;
        }
        return validateReleaseResponse(request, response).then(function() {
          return cache.put(request, response.clone());
        });
      }).catch(function(error) {
        if (!esFalloTransitorioPrecache(error) || remaining <= 1) throw error;
        var delayMs = Math.min(2000, 250 * Math.pow(2, attemptNumber - 1));
        return new Promise(function(resolve) { setTimeout(resolve, delayMs); })
          .then(function() { return attempt(remaining - 1, attemptNumber + 1); });
      });
    }
    if (!options.skipCached) return attempt(4, 1);
    var request = createRequest(assetUrl);
    return cache.match(request).then(function(existing) {
      return existing ? undefined : attempt(4, 1);
    });
  }
  function runWorker() {
    function next() {
      var index = nextIndex++;
      if (index >= assetUrls.length) return Promise.resolve();
      return precacheOne(assetUrls[index]).then(next);
    }
    return next();
  }
  return Promise.all(Array.from({ length: Math.min(concurrency, assetUrls.length) }, runWorker));
}
self.addEventListener("install", function(event) {
  // Keep a new release waiting until the user explicitly finishes the current page.
  event.waitUntil(caches.open(BC_STATIC).then(function(cache) {
    // Do not silently swallow a failed shell precache: an incomplete install
    // must not replace a working Service Worker with an offline-broken one.
    return precacheLocalAssets(cache, PRECACHE_STARTUP.concat(PRECACHE_STATIC), { concurrency: 4 }).then(function() {
      return Promise.all(BC_OFFLINE_EXTERNAL.map(function(assetUrl) {
        var request = new Request(assetUrl, { mode: "cors", cache: "no-store" });
        return fetch(request).then(function(response) {
          if (!response || !response.ok) {
            throw new Error("Failed to precache required offline dependency: " + assetUrl);
          }
          return cache.put(request, response.clone());
        });
      }));
    });
  }));
});

// A first installation has no previous application release to protect. Claiming
// that initial document is safe and required for offline navigation. During an
// update, an older release cache exists, so the new worker must NOT take over
// already-open documents; they stay on their current controller until reload.
self.addEventListener("activate", function(event) {
  event.waitUntil(caches.keys().then(function(keys) {
    var previousReleaseCacheExists = keys.some(function(key) {
      return key.indexOf("battlecruiser") === 0 && key !== BC_SHELL && key !== BC_STATIC;
    });
    if (!previousReleaseCacheExists) return self.clients.claim();
  }));
});


function isAppShellRequest(url) {
  var path = url.pathname || "";
  return path.endsWith(".js") ||
    path.endsWith(".css") ||
    path.endsWith(".html") ||
    path === "/" ||
    path.endsWith("/index.html") ||
    path.endsWith("/");
}

function isVersionedStaticAsset(url) {
  var path = url.pathname || "";
  return (path.endsWith(".js") || path.endsWith(".css")) &&
    url.searchParams.has("v");
}

function cacheSuccessfulResponse(request, response) {
  if (!response || !response.ok) return Promise.resolve(response);
  return caches.open(BC_STATIC).then(function(cache) {
    return cache.put(request, response.clone()).then(function() {
      return response;
    });
  }).catch(function() {
    // Caching is best-effort for a live network response; never break online
    // navigation because storage is temporarily unavailable.
    return response;
  });
}

function cachedFallback(request) {
  // Match the exact versioned request first. Never use ignoreSearch here:
  // doing so can return a different release's bytes for the same pathname.
  return caches.open(BC_STATIC).then(function(cache) {
    return cache.match(request).then(function(exact) {
      if (exact) return exact;

      var url;
      try {
        url = new URL(request.url);
      } catch (error) {
        return Response.error();
      }

      // Legacy unversioned URLs may use a fallback only when this release cache
      // contains exactly one candidate for that pathname. An explicit query
      // string is an immutable version request and must never fall back.
      if (url.search) return Response.error();

      return cache.keys().then(function(keys) {
        var candidates = keys.filter(function(key) {
          try {
            var candidate = new URL(key.url);
            return candidate.origin === url.origin && candidate.pathname === url.pathname;
          } catch (error) {
            return false;
          }
        });
        if (candidates.length !== 1) return Response.error();
        return cache.match(candidates[0]).then(function(candidate) {
          return candidate || Response.error();
        });
      });
    });
  });
}

self.addEventListener("fetch", function(event) {
  var request = event.request;
  if (request.method !== "GET") return;

  var url;
  try {
    url = new URL(request.url);
  } catch (error) {
    return;
  }
  if (url.origin !== self.location.origin) {
    var offlineExternal = BC_OFFLINE_EXTERNAL.some(function(assetUrl) {
      var expected = new URL(assetUrl);
      return url.origin === expected.origin && url.pathname === expected.pathname;
    });
    if (!offlineExternal) return;
    event.respondWith(caches.open(BC_STATIC).then(function(cache) {
      return cache.match(request);
    }).then(function(cached) {
      if (cached) return cached;
      // The install gate normally prepopulates this exact pinned asset. Online
      // fallback keeps recovery possible if browser storage was cleared.
      return fetch(request);
    }));
    return;
  }

  if (isAppShellRequest(url)) {
    if (request.mode === "navigate") {
      // Serve the fully verified current shell immediately. Refresh Edge in the
      // background so an intermittent network failure cannot block PWA startup.
      var navigationHeaders = new Headers(request.headers);
      navigationHeaders.set("cache-control", "no-cache, no-store, max-age=0");
      navigationHeaders.set("pragma", "no-cache");
      var freshNavigation = new Request(request.url, {
        method: "GET",
        headers: navigationHeaders,
        mode: "same-origin",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "follow"
      });
      var refreshNavigation = fetch(freshNavigation).then(function(response) {
        return validateReleaseResponse(request, response).then(function(validated) {
          return cacheSuccessfulResponse(request, validated);
        });
      }).catch(function() {
        return null;
      });
      if (typeof event.waitUntil === "function") {
        event.waitUntil(refreshNavigation.then(function() {}, function() {}));
      }
      event.respondWith(caches.open(BC_STATIC).then(function(cache) {
        return cache.match(request).then(function(cached) {
          if (cached) return cached;
          if (url.search) return null;
          return cache.match("./index.html");
        });
      }).then(function(cached) {
        if (cached) return cached;
        return refreshNavigation.then(function(response) {
          if (response && response.ok) return response;
          return cachedFallback(request);
        });
      }).catch(function() {
        return refreshNavigation.then(function(response) {
          if (response && response.ok) return response;
          return cachedFallback(request);
        });
      }));
      return;
    }
    if (isVersionedStaticAsset(url)) {
      // A versioned JS/CSS URL is immutable for this release cache. The new
      // release gets a fresh BC_STATIC bucket and precaches these exact URLs,
      // so warm navigations should not revalidate 100+ modules over the network.
      event.respondWith(caches.open(BC_STATIC).then(function(cache) {
        return cache.match(request);
      }).then(function(cached) {
        if (cached) return cached;
        return fetch(new Request(request, { cache: "no-store" })).then(function(response) {
          return validateReleaseResponse(request, response).then(function(validated) {
            return cacheSuccessfulResponse(request, validated);
          });
        }).catch(function() {
          return cachedFallback(request);
        });
      }).catch(function() {
        // If Cache Storage is unavailable, preserve online loading.
        return fetch(new Request(request, { cache: "no-store" })).then(function(response) { return validateReleaseResponse(request, response); });
      }));
      return;
    }

    var freshRequest;
    if (request.mode === "navigate") {
      // A navigation Request has mode "navigate" and cannot be cloned with a new
      // cache mode. Rebuild it as same-origin GET while preserving its Accept
      // headers/cookies, so an older browser HTTP-cached index.html cannot win.
      var navigationHeaders = new Headers(request.headers);
      navigationHeaders.set("cache-control", "no-cache, no-store, max-age=0");
      navigationHeaders.set("pragma", "no-cache");
      freshRequest = new Request(request.url, {
        method: "GET",
        headers: navigationHeaders,
        mode: "same-origin",
        credentials: "same-origin",
        cache: "no-store",
        redirect: "follow"
      });
    } else {
      freshRequest = new Request(request, { cache: "no-store" });
    }
    var freshShell=fetch(freshRequest).then(function(response) {
      return validateReleaseResponse(request, response).then(function(validated) {
        return cacheSuccessfulResponse(request, validated);
      });
    }).catch(function() {
      return cachedFallback(request);
    });
    if(request.mode==="navigate" && typeof event.waitUntil==="function"){
      event.waitUntil(freshShell.then(function(){},function(){}));
      var warmShell=new Promise(function(resolve){
        setTimeout(function(){
          caches.open(BC_STATIC).then(function(cache){return cache.match("./index.html");})
            .then(function(saved){if(saved&&saved.ok)resolve(saved);}).catch(function(){});
        },850);
      });
      event.respondWith(Promise.race([freshShell,warmShell]));
    }else event.respondWith(freshShell);
    return;
  }

  event.respondWith(caches.match(request).then(function(cached) {
    if (cached) return cached;
    return fetch(request).then(function(response) {
      return cacheSuccessfulResponse(request, response);
    });
  }));
});

self.addEventListener("message", function(event) {
  if (!event.data) return;
  if (event.data.type === "BC_GET_VERSION") {
    var port = event.ports && event.ports[0];
    if (port) port.postMessage({ type: "BC_SW_VERSION", version: BC_SW_VERSION });
    return;
  }
  if (event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
    return;
  }
  if (event.data.type === "PRECACHE_BACKGROUND_ASSETS" && event.waitUntil) {
    event.waitUntil(caches.open(BC_STATIC).then(function(cache) {
      return precacheLocalAssets(cache, PRECACHE_DEFERRED, { skipCached: true, concurrency: 4 });
    }).catch(function(error) {
      console.warn("[BattleCruiser] Deferred offline cache warm-up failed:", error);
    }));
    return;
  }
  if (event.data.type === "PRUNE_OLD_RELEASES" && event.waitUntil) {
    event.waitUntil(Promise.resolve().then(function() {
      // The active old worker must never delete assets prepared for its waiting update.
      if (self.registration && (self.registration.installing || self.registration.waiting)) return;
      return self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function(clients) {
        // Another open tab may still be running an older release.
        if (clients.length > 1) return;
        return caches.keys().then(function(keys) {
          return Promise.all(keys.filter(function(key) {
            return key.indexOf("battlecruiser") === 0 && key !== BC_SHELL && key !== BC_STATIC;
          }).map(function(key) {
            return caches.delete(key);
          }));
        });
      });
    }));
  }
});
