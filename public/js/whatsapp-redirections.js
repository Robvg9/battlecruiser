(function () {
  "use strict";
  if (window.__BC_WHATSAPP_REDIRECTIONS__) return;
  window.__BC_WHATSAPP_REDIRECTIONS__ = true;

  const STORAGE_PREFIX = "bc-whatsapp-redirects-v1:";
  const ROUTES = [
    { key: "transferencia", title: "Transferencias", description: "Entradas y nuevas transferencias." },
    { key: "cambio_precio", title: "Cambios de precio", description: "Avisos y seguimientos de precios." },
    { key: "reporte_jornada", title: "Reportes de jornada", description: "Reportes completos del turno." },
    { key: "correcciones_inventario", title: "Correcciones de inventario", description: "Diferencias del inventario inicial." }
  ];
  let ownerId = "";
  let links = Object.create(null);
  let refreshPromise = null;
  let adminCard = null;
  let adminModal = null;
  let adminOpener = null;
  let shareOpener = null;
  let shareModal = null;
  let pendingGroupShare = null;

  function activeUser() {
    try {
      if (typeof _usuarioActual !== "undefined" && _usuarioActual) return _usuarioActual;
    } catch (_) {}
    return window.__bcUser || window.currentUser || null;
  }

  function currentOwner() {
    const user = activeUser();
    return String(user && (user.id || user.user_id) || "");
  }

  function validGroupInvite(value) {
    if (typeof value !== "string" || !value.trim() || value.length > 512) return false;
    try {
      const url = new URL(value.trim());
      return url.protocol === "https:" &&
        url.hostname.toLowerCase() === "chat.whatsapp.com" &&
        !url.username && !url.password && !url.hash &&
        /^\/[A-Za-z0-9_-]{8,128}\/?$/.test(url.pathname);
    } catch (_) {
      return false;
    }
  }

  function validContactLink(value) {
    if(typeof value!=="string"||!value.trim()||value.length>512)return false;
    try{
      const url=new URL(value.trim());
      if(url.protocol!=="https:"||url.hostname.toLowerCase()!=="wa.me"||
        (url.port&&url.port!=="443")||url.username||url.password||url.hash||
        !/^\/[1-9][0-9]{7,14}\/?$/.test(url.pathname))return false;
      const keys=Array.from(url.searchParams.keys());
      return keys.every(key=>key==="text")&&url.searchParams.getAll("text").length<=1&&
        (url.searchParams.get("text")||"").length<=4096;
    }catch(_){return false;}
  }

  function validWhatsAppDestination(value) {
    return validGroupInvite(value)||validContactLink(value);
  }

  function destinationType(value) {
    if(validGroupInvite(value))return "group";
    if(validContactLink(value))return "contact";
    return "";
  }

  function contactUrlWithMessage(value,text) {
    const url=new URL(value);
    url.searchParams.delete("text");
    url.searchParams.set("text",String(text||""));
    return url.toString();
  }

  function normalizeLinks(value) {
    const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    const result = Object.create(null);
    ROUTES.forEach(route => {
      const value = typeof source[route.key] === "string" ? source[route.key].trim() : "";
      result[route.key] = value && validWhatsAppDestination(value) ? value : "";
    });
    return result;
  }

  function storageKey(uid) {
    return STORAGE_PREFIX + uid;
  }

  function readCached(uid) {
    if (!uid) return null;
    try {
      const raw = localStorage.getItem(storageKey(uid));
      if (!raw) return null;
      return normalizeLinks(JSON.parse(raw));
    } catch (_) {
      return null;
    }
  }

  function writeCached(uid, value) {
    if (!uid) return;
    try { localStorage.setItem(storageKey(uid), JSON.stringify(value)); } catch (_) {}
  }

  function setLinks(uid, value) {
    if (!uid || uid !== currentOwner()) return;
    ownerId = uid;
    links = normalizeLinks(value);
    writeCached(uid, links);
    refreshShareLinks();
    renderAdminValues();
  }

  function clearMemory() {
    ownerId = "";
    links = Object.create(null);
    refreshShareLinks();
    renderAdminValues();
  }

  function apiClient() {
    if (window.client && typeof window.client.rpc === "function") return window.client;
    try {
      if (typeof client !== "undefined" && client && typeof client.rpc === "function") return client;
    } catch (_) {}
    return null;
  }

  async function refreshFromServer(force) {
    const uid = currentOwner();
    if (!uid) {
      clearMemory();
      return null;
    }
    if (ownerId !== uid) {
      ownerId = uid;
      links = readCached(uid) || Object.create(null);
      refreshShareLinks();
      renderAdminValues();
    }
    if (refreshPromise && !force) return refreshPromise;
    const api = apiClient();
    if (!api || typeof api.rpc !== "function" || !navigator.onLine) return links;
    const request = Promise.resolve(api.rpc("bc_whatsapp_redirects_get", {}))
      .then(result => {
        if (uid !== currentOwner()) return null;
        if (!result || result.error || !result.data || typeof result.data !== "object") {
          throw (result && result.error) || new Error("Respuesta de redirecciones no válida.");
        }
        setLinks(uid, result.data);
        return links;
      })
      .catch(error => {
        if (uid === currentOwner() && adminCard) {
          const status = adminCard.querySelector("[data-bc-wa-admin-status]");
          if (status && !status.textContent) {
            status.textContent = links && Object.keys(links).length
              ? "No se pudieron actualizar. Se conservan los enlaces guardados en este dispositivo."
              : "No se pudo cargar la configuración. Comprueba la conexión.";
          }
        }
        return links;
      })
      .finally(() => {
        if (refreshPromise === request) refreshPromise = null;
      });
    refreshPromise = request;
    return request;
  }

  function copyText(text) {
    const value = String(text || "");
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      return navigator.clipboard.writeText(value);
    }
    const area = document.createElement("textarea");
    area.value = value;
    area.readOnly = true;
    area.setAttribute("aria-hidden", "true");
    area.style.position = "fixed";
    area.style.opacity = "0";
    area.style.pointerEvents = "none";
    document.body.appendChild(area);
    area.select();
    let copied = false;
    try { copied = document.execCommand("copy"); } catch (_) {}
    area.remove();
    return copied ? Promise.resolve() : Promise.reject(new Error("clipboard unavailable"));
  }

  function statusFor(link) {
    if (!link) return null;
    const local = link.parentElement && link.parentElement.querySelector("[data-bc-whatsapp-status]");
    if (local) return local;
    const modal = link.closest("#bc-jpc-share-message");
    if (modal) return modal.querySelector("[role=status]");
    const report = link.closest(".bc7-checklist-modal");
    if (report) return report.querySelector("[data-bc7-report-status]");
    if (adminCard) return adminCard.querySelector("[data-bc-wa-admin-status]");
    const parent = link.parentElement;
    if (parent) {
      const created = document.createElement("small");
      created.dataset.bcWhatsappStatus = "1";
      created.setAttribute("role", "status");
      parent.appendChild(created);
      return created;
    }
    return null;
  }

  function setStatus(link, message) {
    const status = statusFor(link);
    if (status) status.textContent = message;
  }

  function routeFor(link) {
    if (link.dataset.bcWhatsappShare) return link.dataset.bcWhatsappShare;
    if (link.hasAttribute("data-share-wa")) return "cambio_precio";
    if (link.hasAttribute("data-bc7-report-whatsapp")) return "reporte_jornada";
    if (/correcciones.*whatsapp/i.test(link.textContent || "")) return "correcciones_inventario";
    if (link.classList.contains("mov-transfer-share-btn")) return "transferencia";
    return "";
  }

  function textFor(link, route) {
    if (link.dataset.bcWhatsappText) return link.dataset.bcWhatsappText;
    if (route === "cambio_precio") {
      return link.closest("#bc-jpc-share-message")?.querySelector("textarea")?.value || "";
    }
    if (route === "reporte_jornada") {
      return link.closest(".bc7-checklist-modal")?.querySelector("[data-bc7-report-text]")?.textContent || "";
    }
    if (route === "transferencia") {
      const preview = document.getElementById("mov-transfer-receipt-text");
      if (preview) return preview.textContent || "";
    }
    if (route === "correcciones_inventario") {
      try { return new URL(link.href, window.location.href).searchParams.get("text") || ""; } catch (_) {}
    }
    try { return new URL(link.href, window.location.href).searchParams.get("text") || ""; } catch (_) {}
    return "";
  }

  function postNativeWhatsApp(action,url,text) {
    const bridge=window.BcNativeWhatsApp;
    if(!bridge||typeof bridge.postMessage!=="function")return false;
    try{
      bridge.postMessage(JSON.stringify({action,url,text:String(text||"")}));
      return true;
    }catch(_){return false;}
  }

  function ensureShareModal() {
    if(shareModal&&shareModal.isConnected)return shareModal;
    shareModal=document.createElement("div");
    shareModal.id="bc-whatsapp-share-modal";
    shareModal.className="bc-wa-share-modal";
    shareModal.hidden=true;
    shareModal.innerHTML=
      '<section class="bc-wa-share-dialog" role="dialog" aria-modal="true" aria-labelledby="bc-wa-share-title" tabindex="-1">'+
        '<header><div><h3 id="bc-wa-share-title">Compartir en WhatsApp</h3><small data-bc-wa-share-route></small></div>'+
        '<button type="button" data-bc-wa-share-close aria-label="Cerrar">×</button></header>'+
        '<p class="bc-wa-share-instructions">Paso 1 · Copia el mensaje. Paso 2 · Abre el grupo y pégalo.</p>'+
        '<textarea readonly rows="7" data-bc-wa-share-text aria-label="Mensaje que se copiará"></textarea>'+
        '<p role="status" aria-live="polite" data-bc-wa-share-status></p>'+
        '<div class="bc-wa-share-actions"><button type="button" class="cc-accion" data-bc-wa-copy>1. Copiar mensaje</button>'+
        '<button type="button" class="cc-accion" data-bc-wa-open-group disabled>2. Abrir grupo</button></div>'+
      '</section>';
    document.body.appendChild(shareModal);
    const panel=shareModal.querySelector(".bc-wa-share-dialog");
    const close=()=>{shareModal.hidden=true;pendingGroupShare=null;if(shareOpener&&shareOpener.isConnected)shareOpener.focus();};
    shareModal.addEventListener("click",event=>{if(event.target===shareModal)close();});
    shareModal.querySelector("[data-bc-wa-share-close]").addEventListener("click",close);
    shareModal.querySelector("[data-bc-wa-copy]").addEventListener("click",async()=>{
      if(!pendingGroupShare)return;
      const area=shareModal.querySelector("[data-bc-wa-share-text]");
      const status=shareModal.querySelector("[data-bc-wa-share-status]");
      const open=shareModal.querySelector("[data-bc-wa-open-group]");
      try{
        await copyText(pendingGroupShare.text);
        status.textContent="Mensaje copiado. Ahora abre el grupo.";
        pendingGroupShare.copied=true;
        open.disabled=false;
      }catch(_){
        area.focus();area.select();
        status.textContent="No se pudo copiar automáticamente. Mantén seleccionado el texto y cópialo; después podrás abrir el grupo.";
        pendingGroupShare.copied=false;
        open.disabled=false;
      }
    });
    shareModal.querySelector("[data-bc-wa-open-group]").addEventListener("click",()=>{
      if(!pendingGroupShare)return;
      const item=pendingGroupShare;
      const status=shareModal.querySelector("[data-bc-wa-share-status]");
      if(postNativeWhatsApp("open-group",item.url,item.text)){
        status.textContent="Abriendo el grupo. Pega el mensaje en WhatsApp y pulsa Enviar.";
        setStatus(item.link,"Abriendo el grupo. El mensaje está copiado; pégalo y envíalo.");
        shareModal.hidden=true;pendingGroupShare=null;return;
      }
      try{
        window.location.assign(item.url);
        setStatus(item.link,"Abriendo el grupo. Pega el mensaje y pulsa Enviar.");
        shareModal.hidden=true;pendingGroupShare=null;
      }catch(_){
        status.textContent="No se pudo abrir WhatsApp. El mensaje sigue disponible para copiar.";
      }
    });
    return shareModal;
  }

  function openGroupShare(link,route,url,text) {
    const modal=ensureShareModal();
    shareOpener=link;
    pendingGroupShare={link,route,url,text:String(text||""),copied:false};
    modal.querySelector("[data-bc-wa-share-route]").textContent=ROUTES.find(item=>item.key===route)?.title||"Grupo WhatsApp";
    modal.querySelector("[data-bc-wa-share-text]").value=String(text||"");
    modal.querySelector("[data-bc-wa-share-status]").textContent="Completa los dos pasos para compartir el mensaje.";
    modal.querySelector("[data-bc-wa-copy]").disabled=false;
    modal.querySelector("[data-bc-wa-open-group]").disabled=true;
    modal.hidden=false;
    modal.querySelector(".bc-wa-share-dialog").focus();
    setStatus(link,"Revisa el mensaje y sigue los dos pasos de WhatsApp.");
  }

  function handleWhatsAppShare(event) {
    const link=event.target&&event.target.closest
      ?event.target.closest("a[data-bc-whatsapp-share],a[data-share-wa],a[data-bc7-report-whatsapp],a.mov-transfer-share-btn,a")
      :null;
    if(!link)return;
    const route=routeFor(link);
    if(!route||!ROUTES.some(item=>item.key===route))return;
    const text=textFor(link,route);
    const uid=currentOwner();
    const url=uid&&ownerId===uid?links[route]||"":"";
    event.preventDefault();event.stopImmediatePropagation();

    if(!url||!validWhatsAppDestination(url)){
      copyText(text).then(
        ()=>setStatus(link,"No hay un destino configurado. El mensaje se copió."),
        ()=>setStatus(link,"No hay destino configurado. Selecciona y copia el mensaje manualmente.")
      );
      return;
    }
    if(destinationType(url)==="group"){
      openGroupShare(link,route,url,text);
      return;
    }
    const chatUrl=contactUrlWithMessage(url,text);
    if(postNativeWhatsApp("open-contact",url,text)){
      setStatus(link,"Abriendo el contacto privado con el mensaje preparado. Revísalo y pulsa Enviar.");
      return;
    }
    setStatus(link,"Abriendo el contacto privado con el mensaje preparado…");
    try{window.location.assign(chatUrl);}catch(_){
      setStatus(link,"No se pudo abrir WhatsApp. El mensaje no se envió.");
    }
  }

  function refreshShareLinks() {
    const uid = currentOwner();
    const usable = uid && uid === ownerId;
    document.querySelectorAll("a[data-bc-whatsapp-share]").forEach(link => {
      const route = link.dataset.bcWhatsappShare;
      const url = usable && links[route] && validWhatsAppDestination(links[route]) ? links[route] : "";
      if (url) {
        link.href = url;
        link.removeAttribute("aria-disabled");
      } else {
        link.href = "#";
        link.setAttribute("aria-disabled", "true");
      }
    });
  }

  function canManage() {
    return typeof window.tienePermiso === "function" &&
      (window.tienePermiso("turnos", "editar_any") || window.tienePermiso("ciclos", "editar_any"));
  }

  function ensureStyles() {
    if(document.getElementById("bc-whatsapp-redirections-style"))return;
    const style=document.createElement("style");
    style.id="bc-whatsapp-redirections-style";
    style.textContent=[
      ".bc-admin-wa-redirections{padding:0!important;border:0!important;background:transparent!important;box-shadow:none!important}",
      ".bc-wa-open-trigger{display:flex;width:100%;min-height:46px;align-items:center;justify-content:space-between;gap:10px;padding:11px 13px;border:1px solid var(--gold-dim,rgba(201,162,77,.3));border-radius:10px;background:rgba(255,255,255,.025);color:var(--text,#eee);font:inherit;text-align:left;cursor:pointer}",
      ".bc-wa-open-trigger strong{font-size:13px;color:var(--gold-bright,#efd48a)}.bc-wa-open-trigger small{display:block;margin-top:2px;color:var(--mist,#aaa);font-size:10px}",
      ".bc-wa-open-trigger:focus-visible,.bc-wa-open-trigger:hover{border-color:var(--gold,#c9a24d);outline:none}",
      ".bc-wa-modal{position:fixed;inset:0;z-index:10060;display:flex;align-items:center;justify-content:center;padding:12px;background:rgba(0,0,0,.72);box-sizing:border-box}",
      ".bc-wa-modal[hidden],.bc-wa-share-modal[hidden]{display:none!important}",
      ".bc-wa-modal-panel{width:min(520px,100%);max-height:calc(100vh - 24px);max-height:calc(100dvh - 24px);overflow:auto;overscroll-behavior:contain;padding:15px;border:1px solid rgba(201,162,77,.3);border-radius:14px;background:#0f1f1a;color:var(--text,#eee);box-shadow:0 20px 60px rgba(0,0,0,.55)}",
      ".bc-wa-modal-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px}",
      ".bc-wa-modal-head h3{margin:0;font-family:Cormorant Garamond,serif;font-size:1.2rem;color:var(--gold-bright,#efd48a)}",
      ".bc-wa-modal-close{width:34px;height:34px;border:0;background:transparent;color:var(--text,#eee);font-size:24px;cursor:pointer}",
      ".bc-admin-wa-redirections .bc-wa-admin-field{display:grid;grid-template-columns:minmax(0,1fr);gap:7px;padding:10px 0;border-bottom:1px solid var(--line,rgba(255,255,255,.12))}",
      ".bc-admin-wa-redirections .bc-wa-admin-field label{display:block;min-width:0}",
      ".bc-admin-wa-redirections .bc-wa-admin-field label strong{display:block;font-size:12px;color:var(--text,#eee)}",
      ".bc-admin-wa-redirections .bc-wa-admin-field label small{display:block;margin-top:2px;color:var(--muted,#aaa);font-size:10px;line-height:1.3}",
      ".bc-admin-wa-redirections .bc-wa-admin-field input{box-sizing:border-box;width:100%;min-width:0;padding:10px 11px;border:1px solid var(--line,rgba(255,255,255,.18));border-radius:8px;background:var(--input-bg,#101815);color:var(--text,#eee);font:inherit;font-size:12px}",
      ".bc-admin-wa-redirections .bc-wa-test-link{justify-self:start;min-height:32px;padding:6px 9px;font-size:11px}",
      ".bc-admin-wa-redirections .bc-wa-admin-actions{display:flex;flex-wrap:wrap;align-items:center;gap:9px;margin-top:12px}",
      ".bc-admin-wa-redirections [data-bc-wa-admin-status]{font-size:11px;line-height:1.4;color:var(--muted,#aaa)}",
      ".bc-admin-wa-redirections .bc-wa-admin-footnote{font-size:10px;line-height:1.4;margin:9px 0 0}",
      ".bc-wa-share-modal{position:fixed;inset:0;z-index:10070;display:flex;align-items:center;justify-content:center;padding:12px;background:rgba(0,0,0,.74);box-sizing:border-box}",
      ".bc-wa-share-dialog{width:min(460px,100%);max-height:calc(100dvh - 24px);overflow:auto;padding:15px;border:1px solid rgba(201,162,77,.32);border-radius:14px;background:#0f1f1a;color:var(--text,#eee);box-shadow:0 20px 60px rgba(0,0,0,.55)}",
      ".bc-wa-share-dialog header{display:flex;align-items:center;justify-content:space-between;gap:12px}",
      ".bc-wa-share-dialog h3{margin:0;color:var(--gold-bright,#efd48a);font-size:17px}",
      ".bc-wa-share-dialog header small{display:block;margin-top:2px;color:var(--mist,#aaa);font-size:11px}",
      ".bc-wa-share-dialog [data-bc-wa-share-close]{border:0;background:transparent;color:var(--text,#eee);font-size:25px}",
      ".bc-wa-share-instructions{font-size:12px;line-height:1.4;color:var(--mist,#aaa)}",
      ".bc-wa-share-dialog textarea{width:100%;box-sizing:border-box;resize:vertical;padding:10px;border:1px solid rgba(201,162,77,.3);border-radius:8px;background:#091510;color:var(--text,#eee);font:12px/1.45 Inter,sans-serif}",
      ".bc-wa-share-dialog [role=status]{min-height:18px;font-size:11px;line-height:1.4;color:var(--mist,#aaa)}",
      ".bc-wa-share-actions{display:grid;grid-template-columns:1fr 1fr;gap:8px}.bc-wa-share-actions button{min-height:42px;margin:0}",
      ".bc-wa-share-actions button:disabled{opacity:.45;cursor:not-allowed}",
      "@media(max-width:520px){.bc-wa-modal-panel,.bc-wa-share-dialog{padding:12px}.bc-wa-share-actions{grid-template-columns:1fr}}"
    ].join("");
    document.head.appendChild(style);
  }

  function renderAdminValues() {
    if (!adminCard) return;
    ROUTES.forEach(route => {
      const input = adminCard.querySelector('[data-bc-wa-route="' + route.key + '"]');
      if (input && document.activeElement !== input) {
        input.value = ownerId === currentOwner() ? links[route.key] || "" : "";
      }
    });
  }

  function openAdminModal() {
    if(!adminModal)return;
    adminOpener=adminCard&&adminCard.querySelector("[data-bc-wa-open]");
    adminModal.hidden=false;
    adminModal.setAttribute("aria-hidden","false");
    const first=adminModal.querySelector("[data-bc-wa-route]");
    if(first)first.focus();
  }

  function closeAdminModal() {
    if(!adminModal)return;
    adminModal.hidden=true;
    adminModal.setAttribute("aria-hidden","true");
    if(adminOpener&&adminOpener.isConnected)adminOpener.focus();
  }

  function renderAdminCard() {
    ensureStyles();
    const grid=document.querySelector("#tab-config .bc-admin-grid");
    if(!grid)return;
    if(!canManage()){
      if(adminCard)adminCard.remove();
      adminCard=null;adminModal=null;return;
    }
    if(!adminCard||!adminCard.isConnected){
      adminCard=document.createElement("section");
      adminCard.className="bc-admin-card bc-admin-wa-redirections";
      adminCard.setAttribute("aria-label","Redirecciones de WhatsApp");
      adminCard.innerHTML=
        '<button type="button" class="bc-wa-open-trigger" data-bc-wa-open>'+
          '<span><strong>💬 Redirecciones</strong><small>Configurar grupos y contactos privados de WhatsApp</small></span><span aria-hidden="true">⌄</span></button>'+
        '<div class="bc-wa-modal" data-bc-wa-modal hidden aria-hidden="true">'+
          '<section class="bc-wa-modal-panel" role="dialog" aria-modal="true" aria-labelledby="bc-wa-modal-title" tabindex="-1">'+
            '<header class="bc-wa-modal-head"><h3 id="bc-wa-modal-title">Redirecciones de WhatsApp</h3>'+
              '<button type="button" class="bc-wa-modal-close" data-bc-wa-close aria-label="Cerrar">×</button></header>'+
            '<p class="muted">Pega una invitación de grupo o un contacto privado wa.me.</p>'+
            '<form data-bc-wa-admin-form>'+
              ROUTES.map(route=>
                '<div class="bc-wa-admin-field"><label for="bc-wa-route-'+route.key+'"><strong>'+route.title+'</strong><small>'+route.description+'</small></label>'+
                '<input id="bc-wa-route-'+route.key+'" type="url" inputmode="url" autocomplete="off" maxlength="512" placeholder="https://chat.whatsapp.com/… o https://wa.me/…" data-bc-wa-route="'+route.key+'">'+
                '<a class="cc-accion bc-wa-test-link" href="#" data-bc-whatsapp-share="'+route.key+'" data-bc-whatsapp-text="Prueba de redirección de BattleCruiser. No se envía automáticamente.">Probar destino</a></div>'
              ).join("")+
              '<div class="bc-wa-admin-actions"><button type="submit" class="cc-accion">Guardar redirecciones</button><span role="status" data-bc-wa-admin-status></span></div>'+
            '</form>'+
            '<p class="muted bc-wa-admin-footnote">Los grupos requieren copiar y luego pegar el mensaje. Los contactos privados abren el chat con el texto preparado. BattleCruiser nunca lo envía automáticamente.</p>'+
          '</section></div>';
      grid.appendChild(adminCard);
      adminModal=adminCard.querySelector("[data-bc-wa-modal]");
      adminCard.querySelector("[data-bc-wa-open]").addEventListener("click",openAdminModal);
      adminCard.querySelector("[data-bc-wa-close]").addEventListener("click",closeAdminModal);
      adminModal.addEventListener("click",event=>{if(event.target===adminModal)closeAdminModal();});
      adminCard.querySelector("[data-bc-wa-admin-form]").addEventListener("submit",saveAdminForm);
      adminCard.querySelectorAll("[data-bc-wa-route]").forEach(input=>{
        input.addEventListener("input",()=>input.setCustomValidity(""));
      });
    }
    renderAdminValues();
  }

  async function saveAdminForm(event) {
    event.preventDefault();
    if (!canManage()) return;
    const uid = currentOwner();
    const next = Object.create(null);
    let invalid = null;
    ROUTES.forEach(route => {
      const input = adminCard.querySelector('[data-bc-wa-route="' + route.key + '"]');
      const value = String(input && input.value || "").trim();
      if (value && !validWhatsAppDestination(value)) {
        input.setCustomValidity("Usa un grupo chat.whatsapp.com o un contacto privado https://wa.me/número.");
        input.reportValidity();
        invalid = input;
      }
      next[route.key] = value;
    });
    if (invalid) {
      adminCard.querySelector("[data-bc-wa-admin-status]").textContent = "Revisa los enlaces marcados.";
      return;
    }
    const api = apiClient();
    const status = adminCard.querySelector("[data-bc-wa-admin-status]");
    const button = adminCard.querySelector('button[type="submit"]');
    if (!api || !navigator.onLine) {
      status.textContent = "Necesitas conexión para guardar las redirecciones.";
      return;
    }
    button.disabled = true;
    status.textContent = "Guardando…";
    try {
      const result = await api.rpc("bc_whatsapp_redirects_set", { p_links: next });
      if (uid !== currentOwner()) return;
      if (!result || result.error || !result.data) throw (result && result.error) || new Error("Respuesta de guardado no válida.");
      setLinks(uid, result.data);
      status.textContent = "Redirecciones guardadas. Ya están disponibles para los demás dispositivos autorizados.";
    } catch (_) {
      status.textContent = "No se pudieron guardar. Comprueba tu conexión y tus permisos.";
    } finally {
      if (button.isConnected) button.disabled = false;
    }
  }

  function refreshCurrentUser() {
    const uid = currentOwner();
    if (!uid) {
      if (ownerId) clearMemory();
      return;
    }
    if (ownerId !== uid) {
      ownerId = uid;
      links = readCached(uid) || Object.create(null);
      refreshShareLinks();
      renderAdminValues();
      refreshFromServer(false);
    }
  }

  function mountWhenReady() {
    renderAdminCard();
    refreshCurrentUser();
    refreshFromServer(false);
  }

  document.addEventListener("click", handleWhatsAppShare, true);
  document.addEventListener("keydown",event=>{
    if(event.key==="Escape"){
      if(adminModal&&!adminModal.hidden)closeAdminModal();
      if(shareModal&&!shareModal.hidden){shareModal.hidden=true;pendingGroupShare=null;if(shareOpener&&shareOpener.isConnected)shareOpener.focus();}
    }
  });
  window.addEventListener("bc:auth-session-state", mountWhenReady);
  window.addEventListener("bc:background-modules-ready", mountWhenReady);
  window.addEventListener("online", () => refreshFromServer(true));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refreshFromServer(true);
  });

  const shell = document.getElementById("app-shell");
  if (shell && typeof MutationObserver === "function") {
    new MutationObserver(mountWhenReady).observe(shell, {
      attributes: true,
      attributeFilter: ["class", "data-bc-permisos-cargados"]
    });
  }
  const userLabel = document.getElementById("user-email");
  if (userLabel && typeof MutationObserver === "function") {
    new MutationObserver(mountWhenReady).observe(userLabel, {
      childList: true,
      characterData: true,
      subtree: true
    });
  }
  const configTab = document.querySelector('#tabs [data-tab="config"]');
  if (configTab) configTab.addEventListener("click", mountWhenReady);

  window.bcWhatsAppRedirectsRefresh = () => refreshFromServer(true);
  window.bcWhatsAppRedirectsSnapshot = () => Object.assign({}, links);
  window.bcWhatsAppRedirectsValidate = validWhatsAppDestination;
  window.bcWhatsAppRedirectsType = destinationType;

  mountWhenReady();
})();
