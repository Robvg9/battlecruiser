// ==== Battlecruiser · app.js ====
// v9.5.273 — fix mobile Preferences scrolling inside the app frame.
(function hotfixV9475(){
  const VERSION="9.5.273";
  window.__BC_VERSION__=VERSION;
  document.addEventListener("wheel",function(event){var input=event.target&&event.target.closest?event.target.closest("input[type=number]"):null;if(input)event.preventDefault();},{capture:true,passive:false});
  function aplicarVersion(){
    const input=document.getElementById("email");
    const label=document.querySelector('label[for="email"]');
    if(input){input.type="text";input.required=true;input.autocomplete="username";input.placeholder="Usuario o correo";input.removeAttribute("pattern");input.removeAttribute("inputmode");}
    if(label)label.textContent="Usuario o correo";
    document.querySelectorAll(".app-version-label,.app-footer-version").forEach(el=>el.textContent=`v${VERSION} — BattleCruiser`);
  }
  aplicarVersion();window.addEventListener("pageshow",aplicarVersion);
})();
(function instalarAvisoActualizacionPWA(){
  if (!("serviceWorker" in navigator)) return;
  var aviso = null;
  var comprobando = false;

  function esVersionMasNueva(candidate, current) {
    function parse(value) {
      if (typeof value !== "string") return null;
      var parts = value.trim().split(".");
      if (parts.length < 2 || parts.length > 4) return null;
      var numbers = parts.map(function(part) {
        if (!part) return NaN;
        for (var i = 0; i < part.length; i += 1) {
          if (part.charCodeAt(i) < 48 || part.charCodeAt(i) > 57) return NaN;
        }
        return Number(part);
      });
      return numbers.some(function(number) { return !Number.isFinite(number); }) ? null : numbers;
    }
    var next = parse(candidate), live = parse(current);
    if (!next || !live) return false;
    var length = Math.max(next.length, live.length);
    for (var i = 0; i < length; i += 1) {
      var a = next[i] || 0, b = live[i] || 0;
      if (a !== b) return a > b;
    }
    return false;
  }

  function leerVersionEsperando(worker) {
    return new Promise(function(resolve) {
      if (!worker || typeof MessageChannel === "undefined") { resolve(null); return; }
      var channel = new MessageChannel();
      var settled = false;
      var timer = setTimeout(function() { finish(null); }, 1800);
      function finish(value) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { channel.port1.close(); } catch (_) {}
        resolve(value);
      }
      channel.port1.onmessage = function(event) {
        var data = event && event.data;
        finish(data && data.type === "BC_SW_VERSION" ? String(data.version || "") : null);
      };
      try { worker.postMessage({ type: "BC_GET_VERSION" }, [channel.port2]); }
      catch (_) { finish(null); }
    });
  }

  async function mostrarAviso(registration) {
    if (!registration || !registration.waiting || !navigator.serviceWorker.controller || aviso || comprobando) return;
    comprobando = true;
    try {
      var waiting = registration.waiting;
      var waitingVersion = await leerVersionEsperando(waiting);
      var currentVersion = window.__BC_VERSION__;
      if (registration.waiting !== waiting || aviso) return;
      // Same release: adopt the Service Worker silently; no blocking prompt or reload.
      if (waitingVersion === currentVersion) {
        try { waiting.postMessage({ type: "SKIP_WAITING" }); } catch (_) {}
        return;
      }
      // Older or unknown releases are never presented as updates.
      if (!esVersionMasNueva(waitingVersion, currentVersion)) return;

      aviso = document.createElement("aside");
      aviso.className = "bc-pwa-update-notice";
      aviso.id = "bc-pwa-update-notice";
      aviso.setAttribute("role", "status");
      var message = document.createElement("span");
      message.textContent = "Hay una versión más reciente de BattleCruiser lista. Puedes aplicarla cuando termines lo que estás haciendo.";
      var button = document.createElement("button");
      button.type = "button";
      button.textContent = "Actualizar ahora";
      button.addEventListener("click", async function() {
        var latestWorker = registration.waiting;
        if (!latestWorker) {
          aviso && aviso.remove();
          aviso = null;
          return;
        }
        button.disabled = true;
        button.textContent = "Comprobando versión…";
        try {
          var latestVersion = await leerVersionEsperando(latestWorker);
          if (!esVersionMasNueva(latestVersion, window.__BC_VERSION__) || registration.waiting !== latestWorker) {
            aviso && aviso.remove();
            aviso = null;
            return;
          }
          button.textContent = "Preparando actualización…";
          await new Promise(function(resolve, reject) {
            var timer = setTimeout(function() {
              latestWorker.removeEventListener("statechange", onStateChange);
              reject(new Error("La nueva versión no terminó de activarse."));
            }, 15000);
            function onStateChange() {
              if (latestWorker.state === "activated") {
                clearTimeout(timer);
                latestWorker.removeEventListener("statechange", onStateChange);
                resolve();
              } else if (latestWorker.state === "redundant") {
                clearTimeout(timer);
                latestWorker.removeEventListener("statechange", onStateChange);
                reject(new Error("La actualización fue reemplazada."));
              }
            }
            latestWorker.addEventListener("statechange", onStateChange);
            if (latestWorker.state === "activated") {
              clearTimeout(timer);
              latestWorker.removeEventListener("statechange", onStateChange);
              resolve();
              return;
            }
            latestWorker.postMessage({ type: "SKIP_WAITING" });
          });
          window.location.reload();
        } catch (error) {
          console.warn("[BattleCruiser] No se pudo activar la actualización:", error);
          button.disabled = false;
          button.textContent = "Reintentar actualización";
        }
      });
      aviso.appendChild(message);
      aviso.appendChild(button);
      document.body.appendChild(aviso);
    } finally {
      comprobando = false;
    }
  }

  window.addEventListener("bc:pwa-update-ready", function(event) {
    mostrarAviso(event.detail && event.detail.registration);
  });
  navigator.serviceWorker.ready.then(mostrarAviso).catch(function() {});
})();
(function cargarModulosDinamicos(){
  // index.html owns synchronous boot scripts; this registry owns each remaining module exactly once.
  const modules=[
    ["turno-api.js","9.4.9"],["turno-runtime-contract-fix.js","9.4.1"],["turnos-maestro.js","9.4.9"],["payroll-bridge.js","2.2"],["payroll-economic.js","1.7"],["bc7-jornada-ui.js","8.26"],["bc7-visual-intelligent-planner.js","1.13"],["bc7-periodo-apertura-ui.js","1.11"],
    ["cache-update-fix.js","1.2"],["usuarios-permisos-rest.js","60.7"],["permisos-navegacion.js","67.13"],["fix-permisos-rol.js","60.2"],["m12-fe5-hide-vales.js","60.1"],
    ["configuracion.js","20261209.1"],["sync-race-fix.js","1.0"],["online-offline-guard.js","1.2"],["operaciones-financieras.js","20261227.1"],["aprobaciones-admin.js","20261228.1"],["jornada-owner-review.js","1.32"],
    ["m26-ui-integridad.js","26.43"],["sesiones-operativas-ui.js","31.1"],["ui-visual-salon.js","54.4"],["roles-en-usuarios.js","33.7"],
    ["ui-layout-inteligente.js","33.1"],["ui-usuarios-dashboard.js","46.3"],["ui-operaciones-hub.js","43.6"],
    ["alta-usuario-sin-email.js","46.4"],["m22-sesiones-en-m21.js","25.6"],["m22-fe-patches-m21.js","22.1"],
    ["m23-fe-almacenes-turnos.js","23.1"],["m23-1-fe-dinero-icono.js","23.2"],["m24-asignaciones-operativas.js","24.4"],
    ["m24-2-asignar-sesion-ui.js","24.6"],["m24-2-asignaciones-selects-repair.js","24.5"],["m25-fe-sync-turno-ventas.js","25.1"],
    ["m26-ventas-ux.js","26.5"],["m26-6-stock-cart-patch.js","26.6"],["m26-7-ventas-repair.js","26.7"],["m26-8-ventas-cart-confirm.js","26.8"],
    ["m26-9-data-truth.js","26.9b5"],["m26-10-categorias-ventas.js","26.10"],["m26-11-offline-shell-guard.js","20261030.1"],
    ["m26-12-comunicacion-whatsapp.js","26.12b"],["m26-13-comunicacion-ux.js","26.13.1"],["m26-15-comunicacion-layout.js","26.15d"],["fix-permisos-carga.js","26.18"],
    ["sesion-navegacion-reset.js","26.11"],["m27-3-fe-cierre-entrega.js","m27-3b11"],["m27-4-restriccion-turnos-asignados.js","27.4"],
    ["m27-5-ventas-precio-politica.js","27.5b7"],["m27-6-ventas-presentaciones.js","27.6g"],
    ["m27-6b-venta-payload-pres.js","27.6b3"],["mision-c-tipos-almacen.js","C.1"],["mision-c-editar-tipo-almacen-modal.js","C.2b"],["m27-7-almacenes-modal.js","27.7f"],
    ["mision-d-stock-reposicion.js","D.11"],["m-f8-trf-selects-preserve.js","F8.3"],["m-f9-turnos-integrity.js","F9.1"],["m-f12-f17-ui-layout.js","F12.1"],
    ["inventario-detalle.js","75"],["compra-multiple.js","27.21"],["m28-usuarios-archivado.js","28.3"],["m28-ajustes-archivados.js","28.2"],
    ["m29-turnos-organizacion.js","29.23"],["m31-turno-asignaciones.js","31.2"],["m33-turnos-final.js","33.22"],["bc7-legacy-history.js","1.0"],["turno-cash-handover-ui.js","1.5"],["hotfix-turno-forceclose-20260902.js","20261030.1"],["m34-turnos-filter-final.js","34.3"],
    ["m35-turnos-asignaciones-fix.js","35.3"],["m36-turnos-asignaciones-offline.js","36.2"],["m38-productos-cards.js","38.2"],["m42-reportes-dashboard.js","42.5"],
    ["m43-productos-layout-fix.js","43.3"],["m44-productos-vistas.js","44.6"],["m45-reportes-ux-final.js","45.3"],["m47-productos-vista-final.js","47.6"],
    ["m49-turnos-layout-definitivo.js","49.7"],["m50-turno-step1-order.js","50.4"],["m54-movimientos-client-bridge.js","54.1"],["m51-movimientos-centro.js","51.13"],["m52-movimientos-auth-retry.js","52.2"],["movimiento-multiple.js","20261229.1"],["inventario-auditoria.js","1.2"],["hotfix-16-5-movimientos-operaciones-flotantes-20260902.js","16.15"],
    ["m53-inventario-centro.js","53.21"],["m55-productos-import.js","55.5"],["p0a-local-reads.js","p0a.2"],["m56-turnos-secuencia-ui.js","56.8"],["m57-turnos-sesion-ux-fix.js","57.6"],
    ["m68-ventas-pos-definitivo.js","9.5.249"],["hotfix-regresiones-20260902.js","20261219.2"],
    ["hotfix-inventario-inmediato-20260902.js","20260902.1"],["hotfix-integracion-final-20260902.js","20260902.1"],
    ["hotfix-14-regresiones-20260902.js","14.3"],["bc14-ventas-stock.js","2.1"],
    ["hotfix-17-1-productos-import-flow-20260903.js","17.1.1"],["hotfix-17-2-productos-save-20260903.js","17.4"],["hotfix-17-3-product-edit-modal-20260903.js","17.3"],["hotfix-17-4-turnos-tarde-visible-20260903.js","17.5"],["hotfix-17-5-compra-modal-controls-20260903.js","17.7"],["hotfix-17-6-presentaciones-visible-20260903.js","17.7"],["hotfix-17-final-loader-20260903.js","20261030.2"],
    ["hotfix-pulido-20260903.js","20261105.5"],["hotfix-pulido-20260903b.js","20261105.2"],["hotfix-pulido-20260903c.js","20260903.4"],["hotfix-pulido-20260903d.js","20261103.1"],
    ["hotfix-secciones-visibles-20260903.js","20261030.1"],["section-scope-fix.js","20261030.1"],["m73-reportes-ux-modal.js","73.7"],["m74-pos-archive-retail.js","74.6"],["m75-productos-ui-compacto.js","75.19"],["m76-movimientos-operaciones.js","76.8"],["product-select-search.js","2.8"],["bajas-multiple.js","1.9"],["password-recovery-admin.js","1.0"],["bc-product-card-edit.js","1.1"],["bc-owner-quick-actions.js","1.5"],["jornada-price-changes.js","1.0.18"],["m77-inventory-workspace.js","77.5"]
  ];
  let resolveUIReady;
  window.__BC_UI_READY__=new Promise(resolve=>{resolveUIReady=resolve;});
  window.__BC_UI_READY_RESOLVED__=false;
  window.__BC_UI_READY_DEGRADED__=false;
  window.__BC_MODULE_LOAD_STATE__={status:"loading",total:modules.length,loaded:0,failed:0,timedOut:0,results:[]};

  // Index existing same-origin script paths once. The dynamic module registry is
  // the sole owner of later module inserts; it updates the index as it appends them.
  // If another script owner mutates document.scripts, a count change refreshes the
  // index once instead of rescanning the full HTMLCollection for every module.
  const moduleScriptsByPath = new Map();
  let indexedDocumentScriptCount = -1;
  let moduleScriptObserver = null;
  const scriptAttributeObserverOptions = {
    attributes: true,
    attributeFilter: ["src"]
  };
  const scriptHostObserverOptions = {
    childList: true,
    // Current script owners append modules directly to head/body. Avoid
    // observing routine subtree UI mutations while preserving script hosts.
    subtree: false
  };

  function moduleScriptPath(script) {
    const src = script && script.getAttribute("src");
    if (!src) return null;
    try {
      const url = new URL(src, document.baseURI);
      return url.origin === location.origin ? url.pathname : null;
    } catch (_) {
      return null;
    }
  }

  function containsModuleScript(node) {
    return Boolean(node && node.nodeType === 1 &&
      (node.tagName === "SCRIPT" || (node.querySelector && node.querySelector("script"))));
  }

  function moduleScriptMutationAffectsIndex(record, ignoredScript) {
    if (record.type === "attributes") {
      return Boolean(record.target && record.target.tagName === "SCRIPT" &&
        record.target !== ignoredScript);
    }
    const changedNodes = []
      .concat(Array.from(record.addedNodes || []))
      .concat(Array.from(record.removedNodes || []));
    return changedNodes.some(node => node !== ignoredScript && containsModuleScript(node));
  }

  function refreshModuleScriptIndex() {
    moduleScriptsByPath.clear();
    const scripts = document.scripts;
    for (let i = 0; i < scripts.length; i += 1) {
      const script = scripts[i];
      // Observe each script element directly: subtree:false on head/body would
      // otherwise miss src changes on their child script nodes.
      if (moduleScriptObserver) {
        moduleScriptObserver.observe(script, scriptAttributeObserverOptions);
      }
      const pathname = moduleScriptPath(script);
      if (pathname && !moduleScriptsByPath.has(pathname)) {
        moduleScriptsByPath.set(pathname, script);
      }
    }
    indexedDocumentScriptCount = scripts.length;
  }

  function registerModuleScript(script) {
    const pendingScriptMutations = moduleScriptObserver ? moduleScriptObserver.takeRecords() : [];
    const otherScriptMutation = pendingScriptMutations.some(record =>
      moduleScriptMutationAffectsIndex(record, script)
    );
    if (otherScriptMutation) {
      refreshModuleScriptIndex();
      return;
    }
    const pathname = moduleScriptPath(script);
    if (pathname && !moduleScriptsByPath.has(pathname)) {
      moduleScriptsByPath.set(pathname, script);
    }
    if (moduleScriptObserver) {
      moduleScriptObserver.observe(script, scriptAttributeObserverOptions);
    }
    indexedDocumentScriptCount = document.scripts.length;
  }

  // Track direct host insertions/removals and src changes on each indexed script.
  // takeRecords() lets a lookup synchronously reconcile a same-task mutation
  // before it can incorrectly inject a duplicate module.
  if (typeof MutationObserver === "function") {
    moduleScriptObserver = new MutationObserver(records => {
      if (records.some(record => moduleScriptMutationAffectsIndex(record, null))) {
        refreshModuleScriptIndex();
      }
    });
    if (document.head) moduleScriptObserver.observe(document.head, scriptHostObserverOptions);
    if (document.body) moduleScriptObserver.observe(document.body, scriptHostObserverOptions);
  }

  // Initialize only after the observer exists, so every pre-existing script gets
  // an individual src observer as well as a same-origin pathname index.
  refreshModuleScriptIndex();

  function findModuleScript(name) {
    const pendingScriptMutations = moduleScriptObserver ? moduleScriptObserver.takeRecords() : [];
    if (pendingScriptMutations.some(record => moduleScriptMutationAffectsIndex(record, null))) {
      refreshModuleScriptIndex();
    }
    const expectedPath = new URL("js/" + name, document.baseURI).pathname;
    const scripts = document.scripts;
    const indexed = moduleScriptsByPath.get(expectedPath);

    // Detect normal dynamic additions/removals without a full scan on each miss.
    // A disconnected node or a changed src/pathname also forces reconciliation;
    // MutationObserver notifications can be delivered between synchronous lookups.
    const indexedPath = indexed ? moduleScriptPath(indexed) : null;
    if (scripts.length !== indexedDocumentScriptCount ||
        (indexed && (!indexed.isConnected || indexedPath !== expectedPath))) {
      refreshModuleScriptIndex();
    }

    return moduleScriptsByPath.get(expectedPath) || null;
  }

  function cargarUno(name,version,timeoutMs){
    return new Promise(resolve=>{
      const existing=findModuleScript(name);
      if(existing){
        resolve({name,status:"already-present",url:existing.src||existing.getAttribute("src")||""});
        return;
      }
      const script=document.createElement("script");
      script.src="js/"+name+(version?"?v="+version:"");
      script.async=false;
      script.dataset.bcModuleName=name;
      script.dataset.bcModuleState="loading";
      let settled=false;
      let timer=null;
      const finish=status=>{
        if(settled)return;
        settled=true;
        if(timer!==null)clearTimeout(timer);
        script.dataset.bcModuleState=status;
        if(status==="failed"||status==="timed_out"){
          console.warn("[BattleCruiser] Módulo no cargó ("+status+"):",name);
        }
        resolve({name,status,url:script.src});
      };
      script.onload=()=>finish("loaded");
      script.onerror=()=>finish("failed");
      timer=setTimeout(()=>finish("timed_out"),Number(timeoutMs)||12000);
      document.body.appendChild(script);
      registerModuleScript(script);
    });
  }


  // The public shell owns the visible account/logout icon contract. Legacy modules
  // may decorate actions; restore the SVGs once every dynamic module has settled.
  function normalizarAccionHeader(id,label,svgMarkup){
    const button=document.getElementById(id);
    if(!button)return {present:false,svg:false};
    const valid=button.children.length===1&&button.children[0].tagName&&
      button.children[0].tagName.toLowerCase()==="svg"&&button.querySelector("svg path,svg circle")&&
      !(button.textContent||"").trim();
    if(!valid)button.innerHTML=svgMarkup;
    button.type="button";
    button.classList.add("bc-header-icon-button");
    button.setAttribute("aria-label",label);
    button.setAttribute("title",label);
    const svg=button.querySelector("svg");
    return {present:true,svg:!!svg,childCount:button.children.length,text:(button.textContent||"").trim()};
  }
  function normalizarAccionesHeader(){
    const state={
      account:normalizarAccionHeader("mi-cuenta-btn","Mi cuenta",
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.4"></circle><path d="M5 20c.6-3.4 3.2-5.4 7-5.4s6.4 2 7 5.4"></path></svg>'),
      logout:normalizarAccionHeader("logout-btn","Cerrar sesión",
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 4h6v16h-6"></path><path d="M3 12h11"></path><path d="m10 8 4 4-4 4"></path></svg>')
    };
    window.__BC_HEADER_ACTIONS_NORMALIZED__=state;
    return state;
  }

  const CORE_MODULE_COUNT=23;
  const INVENTORY_PRIORITY_MODULES = new Set([
    "m27-7-almacenes-modal.js","mision-c-tipos-almacen.js","mision-c-editar-tipo-almacen-modal.js",
    "mision-d-stock-reposicion.js","m-f8-trf-selects-preserve.js","inventario-detalle.js",
    "movimiento-multiple.js","m54-movimientos-client-bridge.js","m51-movimientos-centro.js",
    "m52-movimientos-auth-retry.js","hotfix-16-5-movimientos-operaciones-flotantes-20260902.js",
    "m53-inventario-centro.js","m38-productos-cards.js","m43-productos-layout-fix.js",
    "m44-productos-vistas.js","m47-productos-vista-final.js","m55-productos-import.js",
    "m75-productos-ui-compacto.js","m76-movimientos-operaciones.js","product-select-search.js",
    "bajas-multiple.js","bc-product-card-edit.js","hotfix-17-1-productos-import-flow-20260903.js",
    "hotfix-17-2-productos-save-20260903.js","hotfix-17-3-product-edit-modal-20260903.js",
    "hotfix-17-6-presentaciones-visible-20260903.js","m77-inventory-workspace.js"
  ]);
  let resolveInventoryModules;
  window.__BC_INVENTORY_MODULES_READY__=new Promise(resolve=>{resolveInventoryModules=resolve;});
  window.__BC_INVENTORY_MODULE_LOAD_STATE__={status:"loading",total:0,loaded:0,failed:0,timedOut:0,results:[]};
  let resolveBackgroundModules;
  window.__BC_BACKGROUND_MODULES_READY__=new Promise(resolve=>{resolveBackgroundModules=resolve;});
  function moduleSummary(coreResults,backgroundResults,backgroundPending){
    const core=Array.isArray(coreResults)?coreResults:[];
    const background=Array.isArray(backgroundResults)?backgroundResults:[];
    const all=core.concat(background);
    const countFailed=items=>items.filter(item=>item.status==="failed").length;
    const countTimedOut=items=>items.filter(item=>item.status==="timed_out").length;
    return {
      status:backgroundPending?"core_ready_background_loading":(countFailed(all)||countTimedOut(all)?"degraded":"ready"),
      total:modules.length,
      loaded:all.filter(item=>!["failed","timed_out"].includes(item.status)).length,
      failed:countFailed(all),timedOut:countTimedOut(all),
      core:{total:core.length,loaded:core.filter(item=>!["failed","timed_out"].includes(item.status)).length,failed:countFailed(core),timedOut:countTimedOut(core),results:core},
      background:{total:modules.length-core.length,loaded:background.filter(item=>!["failed","timed_out"].includes(item.status)).length,failed:countFailed(background),timedOut:countTimedOut(background),pending:backgroundPending,results:background}
    };
  }
  function terminarCargaComplementaria(safeCore,coreFailed,backgroundResults){
    const complete=moduleSummary(safeCore,backgroundResults,false);
    try { complete.headerActions=normalizarAccionesHeader(); }
    catch(error) {
      complete.headerActions={error:String(error&&error.message||error)};
      console.error("[BattleCruiser] No se pudieron normalizar los iconos tras la carga complementaria:",error);
      if(complete.status==="ready")complete.status="degraded";
    }
    window.__BC_MODULE_LOAD_STATE__=complete;
    window.__BC_UI_READY_DEGRADED__=coreFailed||complete.status==="degraded";
    window.dispatchEvent(new Event("bc:background-modules-ready"));
    resolveBackgroundModules(complete);
  }
  function terminarBootUI(coreResults){
    if(window.__BC_UI_READY_RESOLVED__)return;
    const safeCore=Array.isArray(coreResults)?coreResults:[];
    const coreFailed=safeCore.some(item=>item.status==="failed"||item.status==="timed_out");
    let summary=moduleSummary(safeCore,[],true);
    try { summary.headerActions=normalizarAccionesHeader(); }
    catch(error) {
      summary.headerActions={error:String(error&&error.message||error)};
      console.error("[BattleCruiser] No se pudieron normalizar los iconos del encabezado:",error);
    }
    window.__BC_MODULE_LOAD_STATE__=summary;
    window.__BC_UI_READY_DEGRADED__=coreFailed;
    window.__BC_UI_READY_RESOLVED__=true;
    resolveUIReady(summary);
    window.dispatchEvent(new Event("bc:ui-ready"));

    // Load Inventory/Products/Movements first. Secondary modules cannot delay M77 mounting.
    const backgroundEntries=modules.slice(CORE_MODULE_COUNT);
    const inventoryEntries=backgroundEntries.filter(([name])=>INVENTORY_PRIORITY_MODULES.has(name));
    const supportingEntries=backgroundEntries.filter(([name])=>!INVENTORY_PRIORITY_MODULES.has(name));
    window.__BC_INVENTORY_MODULE_LOAD_STATE__.total=inventoryEntries.length;
    const inventoryPromises=inventoryEntries.map(([name,version])=>cargarUno(name,version,8000));
    Promise.all(inventoryPromises).then(inventoryResults=>{
      const failed=inventoryResults.filter(item=>item.status==="failed").length;
      const timedOut=inventoryResults.filter(item=>item.status==="timed_out").length;
      const inventorySummary={status:failed||timedOut?"degraded":"ready",total:inventoryEntries.length,
        loaded:inventoryResults.filter(item=>!["failed","timed_out"].includes(item.status)).length,
        failed:failed,timedOut:timedOut,results:inventoryResults};
      window.__BC_INVENTORY_MODULE_LOAD_STATE__=inventorySummary;
      resolveInventoryModules(inventorySummary);
      window.dispatchEvent(new CustomEvent("bc:inventory-modules-ready",{detail:inventorySummary}));
      const supportingPromises=supportingEntries.map(([name,version])=>cargarUno(name,version));
      return Promise.all(supportingPromises).then(supportingResults=>inventoryResults.concat(supportingResults));
    }).then(backgroundResults=>terminarCargaComplementaria(safeCore,coreFailed,backgroundResults))
      .catch(error=>{
        const failed=[{name:"background-module-loader",status:"failed",reason:String(error&&error.message||error)}];
        if(!window.__BC_INVENTORY_MODULE_LOAD_STATE__ || window.__BC_INVENTORY_MODULE_LOAD_STATE__.status==="loading"){
          window.__BC_INVENTORY_MODULE_LOAD_STATE__={status:"degraded",total:INVENTORY_PRIORITY_MODULES.size,loaded:0,failed:1,timedOut:0,results:failed};
          resolveInventoryModules(window.__BC_INVENTORY_MODULE_LOAD_STATE__);
          window.dispatchEvent(new CustomEvent("bc:inventory-modules-ready",{detail:window.__BC_INVENTORY_MODULE_LOAD_STATE__}));
        }
        terminarCargaComplementaria(safeCore,coreFailed,failed);
      });
  }

  const coreEntries=modules.slice(0,CORE_MODULE_COUNT);
  const pendingCore=coreEntries.map(([name,version])=>cargarUno(name,version,8000));
  Promise.all(pendingCore).then(terminarBootUI).catch(error=>{
    console.error("[BattleCruiser] Falló la coordinación de módulos críticos:",error);
    terminarBootUI([{name:"core-module-loader",status:"failed",reason:String(error&&error.message||error)}]);
  });
})();

// Cache garbage collection is deliberately deferred until the UI is ready.
// The active worker retains prior release caches while multiple tabs are open.
(function liberarCachesObsoletasTrasBoot(){
  if (!("serviceWorker" in navigator)) return;
  Promise.all([window.__BC_UI_READY__,window.__BC_BACKGROUND_MODULES_READY__]).then(function() {
    return navigator.serviceWorker.ready;
  }).then(function(registration) {
    var worker = navigator.serviceWorker.controller || registration.active;
    if (worker) {
      worker.postMessage({ type: "PRUNE_OLD_RELEASES" });
      var precacheDeferredAssets = function () { worker.postMessage({ type: "PRECACHE_BACKGROUND_ASSETS" }); };
      if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(precacheDeferredAssets, { timeout: 7000 });
      else window.setTimeout(precacheDeferredAssets, 1500);
    }
  }).catch(function() {});
})();
