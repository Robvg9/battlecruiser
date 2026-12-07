// BattleCruiser — M26.15d: layout y jerarquia visual de Comunicación
// FIX v9.3.18: elimina MutationObserver que mutaba class en el mismo nodo observado
// (riesgo de cascada con ui-visual-salon al insertar .com-chat-empty).
// Boot único + wrappers idempotentes. Nunca bloquea el arranque global.
// NO reescribe comunicacion.js. NO toca cola/Supabase. NO duplica envío.
(function () {
  "use strict";
  if (window.__bcM2615) return;
  window.__bcM2615 = true;

  var CSS_ID = "bc-m2615-css";
  var syncing = false;
  var bootDone = false;

  function injectCss() {
    if (document.getElementById(CSS_ID)) return;
    var s = document.createElement("style");
    s.id = CSS_ID;
    s.textContent = [
      "#tab-comunicacion .com-layout{",
      "  display:flex!important;flex-direction:row!important;align-items:stretch!important;",
      "  gap:12px!important;width:100%!important;max-width:100%!important;",
      "  min-height:0!important;max-height:none!important;",
      "  height:calc(100vh - 168px)!important;",
      "  overflow:hidden!important;box-sizing:border-box!important;",
      "}",
      "#tab-comunicacion .com-col-lista{",
      "  flex:0 0 34%!important;max-width:360px!important;min-width:220px!important;",
      "  min-height:0!important;height:100%!important;overflow:hidden!important;",
      "  display:flex!important;flex-direction:column!important;",
      "}",
      "#tab-comunicacion .bc-wa-shell,#tab-comunicacion .bc-wa-list{",
      "  min-height:0!important;flex:1 1 auto!important;overflow:auto!important;",
      "  max-height:none!important;",
      "}",
      "#tab-comunicacion .com-col-chat,",
      "#tab-comunicacion #com-col-chat{",
      "  flex:1 1 auto!important;min-width:0!important;min-height:0!important;",
      "  height:100%!important;max-height:100%!important;",
      "  display:flex!important;flex-direction:column!important;",
      "  overflow:hidden!important;position:relative!important;",
      "  box-sizing:border-box!important;",
      "}",
      /* Empty oculto solo con conversación abierta (clase set desde wrappers, no MO) */
      "#tab-comunicacion #com-col-chat.com-chat-abierto > .com-chat-empty{",
      "  display:none!important;visibility:hidden!important;pointer-events:none!important;",
      "}",
      "#tab-comunicacion .com-chat-header{",
      "  flex:0 0 auto!important;position:relative!important;z-index:2!important;",
      "}",
      "#tab-comunicacion .com-mensajes,",
      "#tab-comunicacion #com-mensajes{",
      "  flex:1 1 auto!important;min-height:0!important;max-height:none!important;",
      "  overflow-x:hidden!important;overflow-y:auto!important;",
      "  position:relative!important;z-index:2!important;",
      "  -webkit-overflow-scrolling:touch;",
      "}",
      "#tab-comunicacion #form-mensaje,",
      "#tab-comunicacion .com-input-bar{",
      "  display:flex!important;flex-direction:row!important;flex-wrap:nowrap!important;",
      "  align-items:center!important;gap:10px!important;",
      "  flex:0 0 auto!important;width:100%!important;max-width:100%!important;",
      "  min-width:0!important;box-sizing:border-box!important;",
      "  margin:0!important;padding:12px!important;",
      "  position:relative!important;z-index:3!important;",
      "  overflow:visible!important;",
      "  background:var(--void,#0e1614)!important;",
      "  border-top:1px solid rgba(201,162,77,.35)!important;",
      "}",
      "#tab-comunicacion #form-mensaje.hidden{display:none!important}",
      "#tab-comunicacion #mensaje-input{",
      "  flex:1 1 auto!important;width:auto!important;min-width:0!important;",
      "  max-width:none!important;box-sizing:border-box!important;",
      "  min-height:48px!important;height:48px!important;",
      "  padding:12px 14px!important;margin:0!important;",
      "  font-size:16px!important;line-height:1.35!important;",
      "  color:var(--text,#f2efe6)!important;",
      "  background:rgba(255,255,255,.06)!important;",
      "  border:1px solid rgba(201,162,77,.35)!important;",
      "  border-radius:12px!important;",
      "}",
      "#tab-comunicacion #form-mensaje button[type=submit],",
      "#tab-comunicacion .com-input-bar button[type=submit]{",
      "  width:auto!important;max-width:none!important;min-width:96px!important;",
      "  flex:0 0 auto!important;flex-shrink:0!important;",
      "  min-height:48px!important;height:48px!important;",
      "  margin:0!important;padding:0 18px!important;",
      "  border-radius:12px!important;white-space:nowrap!important;",
      "  box-sizing:border-box!important;",
      "}",
      "#tab-comunicacion #msg-mensaje{flex:0 0 auto;padding:0 12px 8px;z-index:3;position:relative}",
      "#tab-comunicacion #msg-mensaje:empty{display:none!important}",
      "#tab-comunicacion #com-cerrar-btn{",
      "  display:none!important;visibility:hidden!important;pointer-events:none!important;",
      "  width:0!important;height:0!important;overflow:hidden!important;",
      "}",
      "@media(max-width:768px){",
      "  #tab-comunicacion .com-layout{flex-direction:column!important;height:calc(100dvh - 132px)!important}",
      "  #tab-comunicacion .com-col-lista{flex:1 1 auto!important;max-width:none!important;min-width:0!important;height:auto!important}",
      "  #tab-comunicacion #com-col-chat{flex:1 1 auto!important;min-height:0!important}",
      "  #tab-comunicacion #com-col-chat.hidden{display:none!important}",
      "}"
    ].join("\n");
    s.textContent += [
      "#tab-comunicacion{--com-panel:rgba(20,31,28,.96);--com-line:rgba(201,162,77,.18);--com-soft:rgba(255,255,255,.035)}",
      "#tab-comunicacion>.pendientes-header{margin:0 0 6px;align-items:center}",
      "#tab-comunicacion>.pendientes-header h3{margin:0;font-size:clamp(22px,2.3vw,28px);letter-spacing:.01em}",
      "#tab-comunicacion>p.muted{display:block!important;margin:0 0 16px;color:var(--mist);font-size:13px;line-height:1.45}",
      "#tab-comunicacion .muted{display:revert!important}",
      "#tab-comunicacion .com-layout{height:clamp(420px,calc(100dvh - 250px),760px)!important;min-height:420px!important;gap:14px!important}",
      "#tab-comunicacion .com-col-lista,#tab-comunicacion #com-col-chat{border:1px solid var(--com-line)!important;border-radius:18px!important;background:var(--com-panel)!important;box-shadow:0 12px 32px rgba(0,0,0,.18)!important}",
      "#tab-comunicacion .com-col-lista{flex-basis:36%!important;max-width:390px!important;padding:12px!important}",
      "#tab-comunicacion .bc-wa-shell{gap:12px!important}",
      "#tab-comunicacion .bc-wa-search{min-height:44px;padding:0 13px;border-radius:13px;border-color:var(--com-line);background:var(--com-soft)}",
      "#tab-comunicacion .bc-wa-search>span{font-size:14px;opacity:.72}",
      "#tab-comunicacion .bc-wa-search{gap:8px!important;min-height:48px!important;padding:4px 10px!important}",
      "#tab-comunicacion .bc-wa-search input{min-width:0!important;height:40px!important;padding:0 8px!important;border:0!important;border-radius:10px!important;outline:none!important;background:transparent!important;box-shadow:none!important;font-size:15px!important}",
      "#tab-comunicacion .bc-wa-section{display:flex;align-items:center;gap:9px;padding:10px 3px 5px;color:var(--gold-dim);font-size:10px;letter-spacing:.12em}",
      "#tab-comunicacion .bc-wa-section:after{content:'';height:1px;flex:1;background:var(--com-line)}",
      "#tab-comunicacion .bc-wa-list{gap:5px;padding:0 2px 8px}",
      "#tab-comunicacion .bc-wa-item{min-height:68px;padding:10px 11px;border-radius:14px;border-color:transparent}",
      "#tab-comunicacion .bc-wa-item:hover,#tab-comunicacion .bc-wa-item:focus-visible{background:rgba(201,162,77,.075);border-color:var(--com-line)}",
      "#tab-comunicacion .bc-wa-item.active{background:rgba(201,162,77,.12);border-color:rgba(201,162,77,.32);box-shadow:inset 3px 0 0 var(--gold)}",
      "#tab-comunicacion .bc-wa-avatar{width:44px;height:44px;flex-basis:44px;font-family:Inter,system-ui,sans-serif;font-weight:650}",
      "#tab-comunicacion .bc-wa-name{font-size:14px;font-weight:650;letter-spacing:.005em}",
      "#tab-comunicacion .bc-wa-preview{font-size:12px;line-height:1.35;color:var(--mist);opacity:.9}",
      "#tab-comunicacion .bc-wa-meta{min-width:40px;align-items:flex-end;gap:6px}",
      "#tab-comunicacion .bc-wa-time{font-size:10px;white-space:nowrap}",
      "#tab-comunicacion .bc-wa-badge{min-width:19px;height:19px;font-size:10px;box-shadow:0 0 0 2px var(--com-panel)}",
      "#tab-comunicacion .bc-wa-empty{margin:8px 0;padding:28px 18px;border:1px dashed var(--com-line);border-radius:14px;line-height:1.55}",
      "#tab-comunicacion #com-col-chat{padding:0 16px 12px}",
      "#tab-comunicacion .com-chat-header{min-height:60px;padding:8px 2px 10px!important;border-bottom:1px solid var(--com-line);gap:12px!important}",
      "#tab-comunicacion .com-chat-header .com-volver-btn{min-height:38px;padding:7px 11px;border-radius:11px}",
      "#tab-comunicacion #com-chat-titulo{color:var(--text)!important;font-size:16px!important;font-weight:700!important;letter-spacing:.01em}",
      "#tab-comunicacion .com-mensajes{display:flex;flex-direction:column;align-items:stretch;gap:10px;padding:16px 4px;background:radial-gradient(ellipse at 50% 0%,rgba(201,162,77,.045),transparent 60%),rgba(0,0,0,.12)!important;border-radius:0 0 14px 14px!important}",
      "#tab-comunicacion .com-msg{align-self:flex-start;width:fit-content;max-width:min(82%,680px);padding:10px 13px 8px;border:1px solid rgba(255,255,255,.075);border-radius:15px 15px 15px 5px;background:rgba(255,255,255,.065);color:var(--text);box-shadow:0 3px 10px rgba(0,0,0,.12);overflow-wrap:anywhere}",
      "#tab-comunicacion .com-msg-propio{align-self:flex-end!important;border-color:rgba(201,162,77,.27)!important;border-radius:15px 15px 5px 15px!important;background:rgba(201,162,77,.13)!important}",
      "#tab-comunicacion .com-msg-autor{margin:0 0 4px;color:var(--gold);font-size:11px;font-weight:700;line-height:1.25}",
      "#tab-comunicacion .com-msg-contenido{font-size:14px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}",
      "#tab-comunicacion .com-msg-meta{display:block!important;margin-top:5px;text-align:right;color:var(--mist);font-size:10px;line-height:1.25;opacity:.8}",
      "#tab-comunicacion .com-msg-pendiente{border-style:dashed}",
      "#tab-comunicacion #com-mensajes>.lista-estado{align-self:center;margin:auto;color:var(--mist);text-align:center}",
      "#tab-comunicacion #form-mensaje{margin-top:10px!important;padding:8px!important;border:1px solid var(--com-line)!important;border-radius:15px!important;background:var(--com-panel)!important}",
      "#tab-comunicacion #mensaje-input{min-height:44px!important;height:44px!important;border-color:rgba(255,255,255,.1)!important;border-radius:11px!important}",
      "#tab-comunicacion #mensaje-input:focus{border-color:rgba(201,162,77,.58)!important}",
      "#tab-comunicacion #form-mensaje button[type=submit]{min-height:44px!important;height:44px!important;min-width:88px!important;border-radius:11px!important}",
      "#tab-comunicacion #msg-mensaje{padding:4px 8px 0;color:var(--mist);font-size:12px;line-height:1.4}",
      "#tab-comunicacion .com-chat-empty{background:radial-gradient(ellipse at center,rgba(201,162,77,.035),transparent 66%)}",
      "#tab-comunicacion .com-chat-empty .bc-compass{width:132px;height:132px;opacity:.18}",
      "#tab-comunicacion .com-chat-empty h3{font-size:24px}",
      "@media(max-width:768px){",
      "  #tab-comunicacion>p.muted{margin-bottom:12px}",
      "  #tab-comunicacion .com-layout{height:auto!important;min-height:0!important;max-height:none!important;overflow:visible!important;gap:0!important}",
      "  #tab-comunicacion .com-col-lista{flex:1 1 auto!important;max-width:none!important;min-width:0!important;height:auto!important;max-height:none!important;padding:10px!important}",
      "  #tab-comunicacion .bc-wa-shell{min-height:0!important}",
      "  #tab-comunicacion .bc-wa-list{max-height:none!important;overflow:visible!important}",
      "  #tab-comunicacion .bc-wa-item{min-height:66px}",
      "  #tab-comunicacion #com-col-chat{height:min(68dvh,640px)!important;min-height:360px!important;max-height:none!important;padding:0 10px 10px!important}",
      "  #tab-comunicacion #com-col-chat.hidden{display:none!important}",
      "  #tab-comunicacion .com-chat-header{min-height:54px}",
      "  #tab-comunicacion .com-mensajes{padding:12px 2px}",
      "  #tab-comunicacion .com-msg{max-width:90%;padding:9px 11px 7px}",
      "  #tab-comunicacion .com-msg-contenido{font-size:14px}",
      "  #tab-comunicacion #form-mensaje{gap:7px!important;padding:7px!important}",
      "  #tab-comunicacion #form-mensaje button[type=submit]{min-width:74px!important;padding:0 11px!important}",
      "}",
      "@media(max-width:380px){#tab-comunicacion .bc-wa-avatar{width:40px;height:40px;flex-basis:40px}#tab-comunicacion .bc-wa-item{gap:9px;padding:9px}#tab-comunicacion .bc-wa-preview{font-size:11.5px}}"
    ].join("\n");
    try {
      document.head.appendChild(s);
    } catch (e) {}
  }

  function chatAbierto() {
    var chat = document.getElementById("com-col-chat");
    if (!chat) return false;
    if (chat.classList.contains("com-chat-abierto")) return true;
    try {
      if (typeof _comConvActual !== "undefined" && _comConvActual) return true;
    } catch (e) {}
    if (window._comConvActual) return true;
    return false;
  }

  /** Sync sin MutationObserver. Reentrancy guard. Nunca lanza. */
  function syncEmptyAndComposer() {
    if (syncing) return;
    syncing = true;
    try {
      var chat = document.getElementById("com-col-chat");
      if (!chat) return;

      var abierta = chatAbierto();
      if (abierta) {
        if (!chat.classList.contains("com-chat-abierto")) {
          chat.classList.add("com-chat-abierto");
        }
      } else {
        if (chat.classList.contains("com-chat-abierto")) {
          chat.classList.remove("com-chat-abierto");
        }
      }

      var form = document.getElementById("form-mensaje");
      if (form) {
        form.classList.add("com-input-bar");
        if (abierta) {
          var puede = true;
          try {
            if (typeof tienePermiso === "function") {
              puede = !!tienePermiso("comunicacion", "crear");
            }
          } catch (e2) {}
          if (puede) form.classList.remove("hidden");
        }
      }

      var btn = document.getElementById("com-cerrar-btn");
      if (btn) {
        btn.classList.add("hidden");
        btn.setAttribute("aria-hidden", "true");
      }
    } catch (e) {
      /* degradación segura */
    } finally {
      syncing = false;
    }
  }

  function wrapAbrir() {
    if (typeof abrirConversacion !== "function") return false;
    if (abrirConversacion.__bcM2615) return true;
    var orig = abrirConversacion;
    var wrapped = function (conv_id, tipo) {
      try {
        var chat = document.getElementById("com-col-chat");
        if (chat) {
          chat.classList.remove("hidden");
          chat.classList.add("com-chat-abierto");
        }
        syncEmptyAndComposer();
      } catch (e0) {}

      var result;
      try {
        result = orig.apply(this, arguments);
      } catch (err) {
        try { syncEmptyAndComposer(); } catch (e1) {}
        throw err;
      }

      // No convertir en espera infinita: aceptar sync o async
      if (result && typeof result.then === "function") {
        return result.then(
          function (v) {
            try { syncEmptyAndComposer(); } catch (e2) {}
            return v;
          },
          function (err) {
            try { syncEmptyAndComposer(); } catch (e3) {}
            throw err;
          }
        );
      }
      try { syncEmptyAndComposer(); } catch (e4) {}
      return result;
    };
    wrapped.__bcM2615 = true;
    try {
      if (orig.__bcM2612) wrapped.__bcM2612 = true;
      if (orig.__bcM2613) wrapped.__bcM2613 = true;
    } catch (e) {}
    window.abrirConversacion = wrapped;
    try { abrirConversacion = wrapped; } catch (e5) {}
    return true;
  }

  function wrapVolver() {
    if (typeof volverListaConversaciones !== "function") return false;
    if (volverListaConversaciones.__bcM2615) return true;
    var orig = volverListaConversaciones;
    var wrapped = function () {
      var r = orig.apply(this, arguments);
      try {
        var chat = document.getElementById("com-col-chat");
        if (chat) chat.classList.remove("com-chat-abierto");
        syncEmptyAndComposer();
      } catch (e) {}
      return r;
    };
    wrapped.__bcM2615 = true;
    window.volverListaConversaciones = wrapped;
    try { volverListaConversaciones = wrapped; } catch (e) {}
    return true;
  }

  function tryWrap() {
    try {
      wrapAbrir();
      wrapVolver();
    } catch (e) {}
  }

  function boot() {
    if (bootDone) {
      tryWrap();
      return;
    }
    try {
      injectCss();
      tryWrap();
      syncEmptyAndComposer();
      bootDone = true;
    } catch (e) {
      /* nunca bloquear arranque */
    }
  }

  // Un solo arranque + un reintento tardío solo para envolver funciones aún no definidas.
  function schedule() {
    try {
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", function () {
          setTimeout(boot, 200);
          setTimeout(tryWrap, 1200);
        });
      } else {
        setTimeout(boot, 200);
        setTimeout(tryWrap, 1200);
      }
    } catch (e) {
      try { boot(); } catch (e2) {}
    }
  }

  schedule();
})();
