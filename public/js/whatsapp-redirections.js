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

  function normalizeLinks(value) {
    const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    const result = Object.create(null);
    ROUTES.forEach(route => {
      const value = typeof source[route.key] === "string" ? source[route.key].trim() : "";
      result[route.key] = value && validGroupInvite(value) ? value : "";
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

  function handleWhatsAppShare(event) {
    const link = event.target && event.target.closest
      ? event.target.closest("a[data-bc-whatsapp-share],a[data-share-wa],a[data-bc7-report-whatsapp],a.mov-transfer-share-btn,a")
      : null;
    if (!link) return;
    const route = routeFor(link);
    if (!route || !ROUTES.some(item => item.key === route)) return;

    const text = textFor(link, route);
    const uid = currentOwner();
    const url = uid && ownerId === uid ? links[route] : "";
    event.preventDefault();
    event.stopImmediatePropagation();

    if (!url || !validGroupInvite(url)) {
      copyText(text).then(
        () => setStatus(link, "No hay un grupo configurado para este envío. El mensaje se copió."),
        () => setStatus(link, "No hay un grupo configurado. Selecciona y copia el mensaje manualmente.")
      );
      return;
    }

    const nativeBridge = window.BcNativeWhatsApp;
    if (nativeBridge && typeof nativeBridge.postMessage === "function") {
      try {
        nativeBridge.postMessage(JSON.stringify({ action: "open-group", url, text }));
        setStatus(link, "Mensaje copiado. Abriendo el grupo en WhatsApp…");
      } catch (_) {
        setStatus(link, "No se pudo abrir WhatsApp. El mensaje sigue disponible para copiar.");
      }
      return;
    }

    const copied = copyText(text);
    setStatus(link, "Abriendo el grupo configurado en WhatsApp…");
    // Keep the external-link navigation inside the original user gesture so Android
    // browsers can hand the verified chat.whatsapp.com link to its installed app.
    try { window.location.assign(url); } catch (_) {}
    copied.then(
      () => setStatus(link, "Mensaje copiado. Pégalo en el grupo y envíalo."),
      () => setStatus(link, "Abriendo el grupo. Si el mensaje no se copió, utiliza «Copiar mensaje».")
    );
  }

  function refreshShareLinks() {
    const uid = currentOwner();
    const usable = uid && uid === ownerId;
    document.querySelectorAll("a[data-bc-whatsapp-share]").forEach(link => {
      const route = link.dataset.bcWhatsappShare;
      const url = usable && links[route] && validGroupInvite(links[route]) ? links[route] : "";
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
    if (document.getElementById("bc-whatsapp-redirections-style")) return;
    const style = document.createElement("style");
    style.id = "bc-whatsapp-redirections-style";
    style.textContent = [
      ".bc-admin-wa-redirections .bc-wa-admin-field{display:grid;grid-template-columns:minmax(0,1fr);gap:7px;padding:12px 0;border-bottom:1px solid var(--line,rgba(255,255,255,.12))}",
      ".bc-admin-wa-redirections .bc-wa-admin-field label{display:block;min-width:0}",
      ".bc-admin-wa-redirections .bc-wa-admin-field label strong{display:block;font-size:13px;color:var(--text,#eee)}",
      ".bc-admin-wa-redirections .bc-wa-admin-field label small{display:block;margin-top:3px;color:var(--muted,#aaa);font-size:11px;line-height:1.4}",
      ".bc-admin-wa-redirections .bc-wa-admin-field input{box-sizing:border-box;width:100%;min-width:0;padding:10px 11px;border:1px solid var(--line,rgba(255,255,255,.18));border-radius:8px;background:var(--input-bg,#101815);color:var(--text,#eee);font:inherit;font-size:13px}",
      ".bc-admin-wa-redirections .bc-wa-test-link{justify-self:start;min-height:34px;padding:7px 10px}",
      ".bc-admin-wa-redirections .bc-wa-admin-actions{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin-top:14px}",
      ".bc-admin-wa-redirections [data-bc-wa-admin-status]{font-size:12px;line-height:1.4;color:var(--muted,#aaa)}",
      ".bc-admin-wa-redirections .bc-wa-admin-footnote{font-size:11px;line-height:1.45;margin-top:10px}"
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

  function renderAdminCard() {
    ensureStyles();
    const grid = document.querySelector("#tab-config .bc-admin-grid");
    if (!grid) return;
    if (!canManage()) {
      if (adminCard) adminCard.remove();
      adminCard = null;
      return;
    }
    if (!adminCard || !adminCard.isConnected) {
      adminCard = document.createElement("section");
      adminCard.className = "cc-bloque bc-admin-card bc-admin-wa-redirections";
      adminCard.setAttribute("aria-label", "Redirecciones de WhatsApp");
      adminCard.innerHTML =
        '<div class="bc-admin-card-heading"><h3>💬 Redirecciones de WhatsApp</h3></div>' +
        '<p class="muted">Configura el grupo de destino de cada tipo de mensaje. Pega el enlace de invitación de WhatsApp.</p>' +
        '<form data-bc-wa-admin-form>' +
          ROUTES.map(route =>
            '<div class="bc-wa-admin-field"><label for="bc-wa-route-' + route.key + '"><strong>' + route.title + '</strong><small>' + route.description + '</small></label>' +
            '<input id="bc-wa-route-' + route.key + '" type="url" inputmode="url" autocomplete="off" maxlength="512" placeholder="https://chat.whatsapp.com/…" data-bc-wa-route="' + route.key + '">' +
            '<a class="cc-accion bc-wa-test-link" href="#" data-bc-whatsapp-share="' + route.key + '" data-bc-whatsapp-text="Prueba de redirección de BattleCruiser. No se envía automáticamente.">Probar grupo</a></div>'
          ).join("") +
          '<div class="bc-wa-admin-actions"><button type="submit" class="cc-accion">Guardar redirecciones</button><span role="status" data-bc-wa-admin-status></span></div>' +
        '</form>' +
        '<p class="muted bc-wa-admin-footnote">Probar grupo solo abre el destino y copia un mensaje de prueba; nunca lo envía automáticamente.</p>';
      grid.appendChild(adminCard);
      adminCard.querySelector("[data-bc-wa-admin-form]").addEventListener("submit", saveAdminForm);
      adminCard.querySelectorAll("[data-bc-wa-route]").forEach(input => {
        input.addEventListener("input", () => input.setCustomValidity(""));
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
      if (value && !validGroupInvite(value)) {
        input.setCustomValidity("Pega un enlace válido de invitación de chat.whatsapp.com.");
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
  window.bcWhatsAppRedirectsValidate = validGroupInvite;

  mountWhenReady();
})();
