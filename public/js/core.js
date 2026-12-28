// ==== Battlecruiser · js/core.js ====
// Utilidades genéricas: safeInit, formato de fecha/dinero, helpers de UI de listas.
// (Módulo extraído de app.js — Misión de modularización. Mismo scope global, se carga como <script> clásico.)

// ---- Config del proyecto Supabase de BattleCruiser ----
const SUPABASE_URL = "https://papxnkkjtkxsitcsvcme.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_pczHaS1JDPGrEA31vdbOLg_1l2qFhbm";


const client = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// ============================================================
// PARCHE URGENTE: Bloquear consultas que hagan JOIN con categorias
// ============================================================
// Esto evita el error "column categorias_1.restringida_por_edad does not exist"
// que ocurre cuando algo en la BD intenta acceder a la columna eliminada.
// El usuario DEBE ejecutar el SQL en supabase/fix_restringida_por_edad.sql
// en su base de datos para solucionar el problema definitivamente.
if (typeof client !== 'undefined' && client) {
  const originalFrom = client.from.bind(client);
  client.from = function(table, options) {
    const result = originalFrom(table, options);
    
    // Si la consulta es a productos, evitar que haga JOIN con categorias
    if (table === 'productos') {
      const originalSelect = result.select.bind(result);
      result.select = function(columns, options) {
        // Convertir columns a string si es un objeto
        const cols = typeof columns === 'string' ? columns : JSON.stringify(columns);
        
        // Si la consulta intenta seleccionar categorias, modificarla
        if (cols && cols.includes && cols.includes('categorias')) {
          console.warn('[BattleCruiser] BLOQUEADO: Intento de consultar categorias en productos. Usando categoria_id en su lugar.');
          // Reemplazar categorias(nombre) con categoria_id
          const newCols = cols.replace(/categorias\([^)]*\)/g, 'categoria_id');
          return originalSelect(newCols, options);
        }
        return originalSelect(columns, options);
      };
    }
    
    return result;
  };
}

function installBCAuthRequestGuard(dbClient, target) {
  var status = "unknown";
  var revision = 0;

  function authError(resource, kind) {
    var error = new Error("Authenticated session required; request suppressed before network.");
    error.name = "BCAuthRequiredError";
    error.code = "BC_AUTH_REQUIRED";
    error.status = 401;
    error.bcAuthRequestBlocked = true;
    error.resource = String(resource || "").slice(0, 120);
    error.kind = kind;
    return error;
  }

  function blockedQuery(error) {
    var result = Promise.resolve({ data: null, error: error });
    var chain = {};
    if (typeof Proxy === "undefined") {
      ["select", "eq", "neq", "gt", "gte", "lt", "lte", "like", "ilike", "is", "in", "contains", "containedBy", "overlaps", "order", "limit", "range", "match", "not", "or", "filter", "single", "maybeSingle", "abortSignal", "setHeader"].forEach(function (method) {
        chain[method] = function () { return chain; };
      });
      chain.then = result.then.bind(result);
      chain.catch = result.catch.bind(result);
      chain.finally = result.finally.bind(result);
      chain.throwOnError = function () { return Promise.reject(error); };
      return chain;
    }
    var proxy = new Proxy(chain, {
      get: function (_target, property) {
        if (property === "then") return result.then.bind(result);
        if (property === "catch") return result.catch.bind(result);
        if (property === "finally") return result.finally.bind(result);
        if (property === "throwOnError") return function () { return Promise.reject(error); };
        if (property === Symbol.toStringTag) return "Promise";
        if (property === "toString") return function () { return "[Blocked Supabase query]"; };
        return function () { return proxy; };
      }
    });
    return proxy;
  }

  var originalRpc = typeof dbClient.rpc === "function" ? dbClient.rpc.bind(dbClient) : null;
  var originalFrom = typeof dbClient.from === "function" ? dbClient.from.bind(dbClient) : null;
  if (originalRpc) {
    dbClient.rpc = function (name) {
      if (status !== "authenticated") return Promise.resolve({ data: null, error: authError(name, "rpc") });
      return originalRpc.apply(dbClient, arguments);
    };
  }
  if (originalFrom) {
    dbClient.from = function (table) {
      if (status !== "authenticated") return blockedQuery(authError(table, "from"));
      return originalFrom.apply(dbClient, arguments);
    };
  }

  var subscription = null;
  var authEventObserved = false;
  function publishAuthState(event, session) {
    status = session && session.user && session.user.id ? "authenticated" : "anonymous";
    revision += 1;
    var detail = {
      authenticated: status === "authenticated",
      status: status,
      event: String(event || "UNKNOWN"),
      revision: revision
    };
    // Never re-enter Auth from its callback; notify runtime modules afterwards.
    target.setTimeout(function () {
      target.dispatchEvent(new target.CustomEvent("bc:auth-session-state", { detail: detail }));
    }, 0);
  }
  if (dbClient.auth && typeof dbClient.auth.onAuthStateChange === "function") {
    subscription = dbClient.auth.onAuthStateChange(function (event, session) {
      authEventObserved = true;
      publishAuthState(event, session);
    });
  }
  // INITIAL_SESSION is emitted by Supabase in browsers, but lightweight and
  // offline test clients may not implement the callback. getSession() is the
  // safe local source of the restored session and never calls protected RPCs.
  // Do not let its slower result overwrite a newer SIGNED_IN/SIGNED_OUT event.
  if (dbClient.auth && typeof dbClient.auth.getSession === "function") {
    Promise.resolve().then(function () { return dbClient.auth.getSession(); }).then(function (result) {
      if (authEventObserved) return;
      var session = result && result.data ? result.data.session : result && result.session;
      if (result && result.error) return;
      publishAuthState("INITIAL_SESSION", session || null);
    }).catch(function () {
      // Unknown remains fail-closed until Auth provides a trustworthy state.
    });
  }

  async function refreshFromSession() {
    if (!dbClient.auth || typeof dbClient.auth.getSession !== "function") {
      return { session: null, error: new Error("Supabase Auth no está disponible."), authenticated: false };
    }
    // Re-read the persisted session and synchronize the local request gate.
    // getSession() uses the SDK's normal refresh lifecycle when necessary;
    // do not force a new one-use refresh token for every failed RPC.
    var result = await dbClient.auth.getSession();
    if (result && result.error) {
      return { session: null, error: result.error, authenticated: false };
    }
    var session = result && result.data ? result.data.session : result && result.session;
    publishAuthState("SESSION_REVALIDATED", session || null);
    return { session: session || null, error: null, authenticated: status === "authenticated" };
  }

  return {
    refreshFromSession: refreshFromSession,
    isAuthenticated: function () { return status === "authenticated"; },
    getStatus: function () { return status; },
    getRevision: function () { return revision; },
    subscription: subscription
  };
}
window.__BC_AUTH_REQUEST_GUARD__ = installBCAuthRequestGuard(client, window);


// Controller changes are coordinated by app.js after the user accepts an update.
// Never claim a new worker while this document may still be booting.
// index.html owns historial-detalle.js?v=h1.2. core.js only adds its stylesheet,
// avoiding a second evaluation with the legacy v56 script.
(function cargarEstilosHistoriales(){function cargar(){if(document.querySelector('link[data-battlecruiser-historiales-style="1"]'))return;const css=document.createElement('link');css.rel='stylesheet';css.href='style-historiales.css?v=56';css.dataset.battlecruiserHistorialesStyle='1';document.head.appendChild(css);}if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',cargar,{once:true});else cargar();})();
// The authoritative loader for these modules is public/app.js (single source of versions).
(function cargarModuloCompraValeStyle(){function cargar(){if(document.querySelector('script[data-battlecruiser-compra-vale-style="1"]'))return;const s=document.createElement('script');s.src='js/compra-vale-style.js?v=61';s.async=false;s.dataset.battlecruiserCompraValeStyle='1';document.body.appendChild(s);}if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',cargar,{once:true});else cargar();})();
(function cargarRuntimeGuards(){function cargar(){if(document.querySelector('script[data-battlecruiser-runtime-guards="1"]'))return;const s=document.createElement('script');s.src='js/runtime-guards.js?v=62';s.async=false;s.dataset.battlecruiserRuntimeGuards='1';document.body.appendChild(s);}if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',cargar,{once:true});else cargar();})();
// index.html loads js/loading-guard.js synchronously before app.js; do not append it again.
function safeInit(nombre,fn){try{fn();}catch(e){console.error("[Battlecruiser] No se pudo iniciar '"+nombre+"':",e);}}
function esperar(ms){return new Promise(r=>setTimeout(r,ms));}
function numberFmt(value,options){const v=Number(value);if(!Number.isFinite(v))return "0";const config=Object.assign({useGrouping:true,maximumFractionDigits:2},options||{});return new Intl.NumberFormat("es-ES",config).formatToParts(v).map(function(part){return part.type==="group"?"\u202f":part.value;}).join("");}
window.numberFmt=numberFmt;
function money(n){const v=Number(n);if(!Number.isFinite(v)||Math.abs(v)<0.005)return "0.00";return new Intl.NumberFormat("en-US",{minimumFractionDigits:2,maximumFractionDigits:2,useGrouping:true}).formatToParts(v).map(function(part){return part.type==="group"?"\u202f":part.value;}).join("");}
function compactCurrencyText(value){
  const DOLLAR=String.fromCharCode(36);
  return String(value??'').replace(/(^|[^\w$])(\$)?(-?\d[\d \u00a0\u202f,.]*)\s*CUP\b/gi,function(_match,prefix,_symbol,amount){return prefix+DOLLAR+amount.trim();});
}
window.compactCurrencyText=compactCurrencyText;
(function installCompactCurrencyDisplay(){
  if(window.__BC_COMPACT_CURRENCY_DISPLAY__)return;
  window.__BC_COMPACT_CURRENCY_DISPLAY__=true;
  function normalizeTextNode(node){
    if(!node||node.nodeType!==3)return;
    const original=node.nodeValue||'',normalized=compactCurrencyText(original);
    if(normalized!==original){node.nodeValue=normalized;return;}
    if(!/^\s*CUP\b/i.test(original))return;
    let cursor=node,previous=null;
    while(cursor&&!previous){
      previous=cursor.previousSibling;
      if(previous){
        while(previous&&previous.nodeType===3&&!(previous.nodeValue||'').trim())previous=previous.previousSibling;
        if(!previous)cursor=cursor.parentNode;
      }else cursor=cursor.parentNode;
    }
    if(previous&&previous.nodeType===1){previous=previous.lastChild;while(previous&&previous.nodeType===3&&!(previous.nodeValue||'').trim())previous=previous.previousSibling;}
    if(previous&&previous.nodeType===3){
      const raw=previous.nodeValue||'',match=raw.match(/(^|[^\w$])(\$)?(-?\d[\d \u00a0\u202f,.]*)\s*$/);
      if(match){previous.nodeValue=raw.slice(0,match.index)+match[1]+String.fromCharCode(36)+match[3].trim();node.nodeValue=original.replace(/^(\s*)CUP\b/i,'$1');}
    }
  }
  function walk(node){
    if(!node)return;if(node.nodeType===3){normalizeTextNode(node);return;}
    if(node.nodeType!==1&&node.nodeType!==9&&node.nodeType!==11)return;
    if(node.nodeType===1&&/^(SCRIPT|STYLE|TEXTAREA|INPUT)$/.test(node.tagName))return;
    for(let child=node.firstChild;child;){const next=child.nextSibling;walk(child);child=next;}
  }
  const root=document.documentElement;
  if(root){
    walk(root);
    if(typeof MutationObserver==='function'){
      const observer=new MutationObserver(records=>records.forEach(record=>{if(record.type==='characterData')normalizeTextNode(record.target);else record.addedNodes.forEach(walk);}));
      observer.observe(root,{subtree:true,childList:true,characterData:true});window.__BC_COMPACT_CURRENCY_OBSERVER__=observer;
    }
  }
  ['alert','confirm','prompt'].forEach(name=>{const original=window[name];if(typeof original!=='function')return;window[name]=function(message,...args){return original.call(window,compactCurrencyText(message),...args);};});
})();
function fechaCorta(fecha){return new Date(fecha).toLocaleDateString("es",{day:"2-digit",month:"2-digit",year:"numeric"});}
function fechaHora(fecha){return new Date(fecha).toLocaleString("es",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"});}
function fechaHoraCompleta(fecha){return new Date(fecha).toLocaleString("es",{day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"});}
function poblarSelectAlmacenes(sel,placeholder){if(!sel)return;const actual=sel.value;const almacenes=(_cache&&_cache.almacenes)?_cache.almacenes:[];sel.innerHTML='<option value="">'+(placeholder||'Todos los almacenes')+'</option>';almacenes.forEach(a=>{const o=document.createElement('option');o.value=a.id;o.textContent=a.nombre;sel.appendChild(o);});if(actual)sel.value=actual;}
function bcCurrentRefreshOwnerId(){try{if(typeof _usuarioActualId!=="undefined"&&_usuarioActualId)return String(_usuarioActualId);if(typeof _bcSesionActivaId!=="undefined"&&_bcSesionActivaId)return String(_bcSesionActivaId);}catch(_){}return String(window.__BC_OFFLINE_AUTH_USER_ID__||"");}
function setLoading(listId,texto){const el=document.getElementById(listId);if(!el)return;const owner=bcCurrentRefreshOwnerId();const children=Array.from(el.children||[]);const hasData=children.some(child=>!child.classList.contains("lista-estado")&&!child.classList.contains("bc-refresh-status"));const sameOwner=!!owner&&el.dataset&&el.dataset.bcRefreshOwner===owner;if(owner&&el.dataset)el.dataset.bcRefreshOwner=owner;if(hasData&&sameOwner){let status=Array.from(el.children).find(child=>child.classList.contains("bc-refresh-status"));if(!status){status=document.createElement("p");status.className="lista-estado bc-refresh-status";status.setAttribute("role","status");status.setAttribute("aria-live","polite");el.insertBefore(status,el.firstChild);}status.textContent="Actualizando…";return;}el.innerHTML='<p class="lista-estado" role="status" aria-live="polite">'+(texto||"Cargando…")+"</p>";}
function setEmpty(listId,texto){const el=document.getElementById(listId);if(el)el.innerHTML='<p class="lista-estado">'+texto+"</p>";}

// Transferencias: los elementos se crean dinámicamente, así que el click
// se delega desde su contenedor. El panel se pinta inmediatamente y luego
// mostrarDetalleTransferencia() puede enriquecerlo con las líneas del RPC.
safeInit("detalle-transferencia-click", function () {
  var lista = document.getElementById("lista-transferencias");
  if (!lista || lista.dataset.bcTrfDetalleClick === "1") return;
  lista.dataset.bcTrfDetalleClick = "1";
  var abrir = function (target) {
    var item = target && target.closest ? target.closest(".trf-item[data-trf-id]") : null;
    if (!item) return;
    var id = item.getAttribute("data-trf-id") || "";
    if (!id) return;
    var cont = document.getElementById("transferencia-detalle");
    var trf = (_cache.transferencias || []).find(function (t) { return String(t.id) === String(id); });
    if (cont && trf) {
      var fecha = trf.fecha ? fechaHoraCompleta(trf.fecha) : "—";
      var estado = trf.estado ? escHtml(trf.estado) : "Registrada";
      cont.innerHTML = '<div class="detalle-cabecera">'
        + '<span class="detalle-tipo">Transferencia #' + escHtml(idCorto(trf.id || id)) + '</span>'
        + '<button type="button" class="detalle-cerrar-btn trf-detalle-cerrar-btn" aria-label="Cerrar detalle">&times;</button>'
        + '</div>'
        + '<div class="detalle-cuerpo">'
        + '<div class="detalle-fila"><span class="detalle-etiqueta">Referencia</span><span class="detalle-valor">' + escHtml(trf.id || id) + '</span></div>'
        + '<div class="detalle-fila"><span class="detalle-etiqueta">Fecha y hora</span><span class="detalle-valor">' + escHtml(fecha) + '</span></div>'
        + '<div class="detalle-fila"><span class="detalle-etiqueta">Estado</span><span class="detalle-valor">' + estado + '</span></div>'
        + '<div class="detalle-fila"><span class="detalle-etiqueta">Almacén origen</span><span class="detalle-valor">' + escHtml(trf.origen ? trf.origen.nombre : "—") + '</span></div>'
        + '<div class="detalle-fila"><span class="detalle-etiqueta">Almacén destino</span><span class="detalle-valor">' + escHtml(trf.destino ? trf.destino.nombre : "—") + '</span></div>'
        + '</div>';
      cont.classList.remove("hidden");
      var cerrar = cont.querySelector(".trf-detalle-cerrar-btn");
      if (cerrar && typeof cerrarDetalleTransferencia === "function") cerrar.addEventListener("click", cerrarDetalleTransferencia);
    }
    if (typeof mostrarDetalleTransferencia === "function") {
      Promise.resolve(mostrarDetalleTransferencia(id)).catch(function (e) { console.warn("[Battlecruiser] detalle transferencia", e); });
    }
  };
  lista.addEventListener("click", function (e) { abrir(e.target); });
  lista.addEventListener("keydown", function (e) {
    if (e.key === "Enter" || e.key === " ") {
      abrir(e.target);
      if (e.target.closest && e.target.closest(".trf-item[data-trf-id]")) e.preventDefault();
    }
  });
});

// Vales de salida: las filas son botones accesibles, así que deben abrir el
// detalle tanto con ratón como con teclado (Enter/Espacio), igual que transferencias.
safeInit("detalle-vales-click", function () {
  var lista = document.getElementById("lista-vales");
  if (!lista || lista.dataset.bcValeDetalleClick === "1") return;
  lista.dataset.bcValeDetalleClick = "1";

  var abrir = function (target) {
    var item = target && target.closest ? target.closest(".vale-item[data-vale-id]") : null;
    if (!item) return;
    var id = item.getAttribute("data-vale-id") || "";
    if (!id || typeof mostrarDetalleVale !== "function") return;
    try {
      mostrarDetalleVale(id);
    } catch (e) {
      console.warn("[Battlecruiser] detalle vale", e);
    }
  };

  lista.addEventListener("click", function (e) {
    abrir(e.target);
  });
  lista.addEventListener("keydown", function (e) {
    if (e.key !== "Enter" && e.key !== " ") return;
    var item = e.target && e.target.closest ? e.target.closest(".vale-item[data-vale-id]") : null;
    if (!item) return;
    abrir(e.target);
    e.preventDefault();
  });
});
