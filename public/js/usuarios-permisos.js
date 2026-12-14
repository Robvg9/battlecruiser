// ==== Battlecruiser · js/usuarios-permisos.js ====
// B3 — v9.2.93 M26.17: no vaciar permisos/perfil ante fallo de red.
// Conserva el último estado validado de la sesión activa.

var BC_CONTEXTO_TIMEOUT_MS = 12000;

function esIdentidadInternaOTemporal(valor) {
  if (!valor) return true;
  var s = String(valor).trim();
  if (!s) return true;
  if (/@internal\.battlecruiser\.local$/i.test(s)) return true;
  if (/^bc_[a-f0-9]+@/i.test(s)) return true;
  return false;
}

function mostrarEstadoIdentidadEnHeader(texto) {
  var el = document.getElementById("user-email");
  if (el) el.textContent = texto || "";
}

function bcConTimeout(promesa, ms, etiqueta) {
  return new Promise(function (resolve, reject) {
    var done = false;
    var t = setTimeout(function () {
      if (done) return;
      done = true;
      var err = new Error("timeout:" + (etiqueta || "rpc"));
      err.bcTimeout = true;
      reject(err);
    }, ms || BC_CONTEXTO_TIMEOUT_MS);
    Promise.resolve(promesa).then(
      function (v) {
        if (done) return;
        done = true;
        clearTimeout(t);
        resolve(v);
      },
      function (e) {
        if (done) return;
        done = true;
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

function asegurarBotonReintentarContexto() {
  var el = document.getElementById("user-email");
  if (!el) return;
  var wrap = el.parentElement;
  if (!wrap) return;
  var btn = document.getElementById("bc-reintentar-contexto");
  if (btn) {
    btn.classList.remove("hidden");
    btn.style.display = "";
    return btn;
  }
  btn = document.createElement("button");
  btn.id = "bc-reintentar-contexto";
  btn.type = "button";
  btn.className = "cc-accion";
  btn.textContent = "Reintentar";
  btn.style.marginLeft = "8px";
  btn.style.fontSize = "11px";
  btn.style.padding = "4px 10px";
  btn.addEventListener("click", function () {
    btn.disabled = true;
    btn.textContent = "…";
    if (typeof cargarContextoUsuario === "function") {
      cargarContextoUsuario().finally(function () {
        btn.disabled = false;
        btn.textContent = "Reintentar";
      });
    }
  });
  wrap.appendChild(btn);
  return btn;
}

function ocultarBotonReintentarContexto() {
  var btn = document.getElementById("bc-reintentar-contexto");
  if (btn) {
    btn.classList.add("hidden");
    btn.style.display = "none";
  }
}

function clonarPermisosEfectivos(src) {
  var out = {};
  if (!src || typeof src !== "object") return out;
  Object.keys(src).forEach(function (sec) {
    out[sec] = {};
    var row = src[sec];
    if (row && typeof row === "object") {
      Object.keys(row).forEach(function (act) {
        out[sec][act] = row[act] === true;
      });
    }
  });
  return out;
}

function clonarUsuarioActual(u) {
  if (!u) return null;
  return {
    id: u.id,
    nombre: u.nombre,
    activo: u.activo,
    role_id: u.role_id,
    rol: u.rol
  };
}

var _bcPermisosSnapshot = null;

function bcGuardarSnapshotPermisos() {
  if (typeof _permisosCargaExitosa === "undefined" || !_permisosCargaExitosa) return;
  if (!_permisosEfectivos || Object.keys(_permisosEfectivos).length === 0) return;
  _bcPermisosSnapshot = {
    userId: _usuarioActual && _usuarioActual.id ? _usuarioActual.id : null,
    usuario: clonarUsuarioActual(_usuarioActual),
    efectivos: clonarPermisosEfectivos(_permisosEfectivos),
    exitosa: true
  };
  if (typeof window.bcOfflineSaveContext === "function") {
    window.bcOfflineSaveContext(_bcPermisosSnapshot).catch(function (error) {
      console.warn("[BattleCruiser] El contexto se conserva en memoria, pero no pudo guardarse para offline:", error);
    });
  }
}

function bcRestaurarSnapshotPermisos(motivo) {
  var snap = _bcPermisosSnapshot;
  if (!snap || !snap.exitosa || !snap.efectivos) return false;
  if (_usuarioActual && snap.userId && _usuarioActual.id && String(_usuarioActual.id) !== String(snap.userId)) {
    return false;
  }
  _permisosEfectivos = clonarPermisosEfectivos(snap.efectivos);
  _permisosCargaExitosa = true;
  if (snap.usuario) {
    if (!_usuarioActual) {
      _usuarioActual = clonarUsuarioActual(snap.usuario);
    } else {
      if (!_usuarioActual.nombre && snap.usuario.nombre) _usuarioActual.nombre = snap.usuario.nombre;
      if (_usuarioActual.rol == null && snap.usuario.rol != null) _usuarioActual.rol = snap.usuario.rol;
      if (_usuarioActual.role_id == null && snap.usuario.role_id != null) _usuarioActual.role_id = snap.usuario.role_id;
      if (_usuarioActual.activo == null && snap.usuario.activo != null) _usuarioActual.activo = snap.usuario.activo;
    }
  }
  try { console.info("[BattleCruiser] M26.17 permisos conservados:", motivo); } catch (e) {}
  return true;
}

function bcErrorEsRedOTimeout(err, huboTimeoutFlag) {
  if (huboTimeoutFlag) return true;
  try {
    if (typeof estaRealmenteDesconectado === "function" && estaRealmenteDesconectado()) return true;
  } catch (e0) {}
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  if (err && err.bcTimeout) return true;
  try {
    if (typeof esErrorDeRed === "function" && err && esErrorDeRed(err)) return true;
  } catch (e1) {}
  var msg = String((err && (err.message || err.code || err.name)) || err || "").toLowerCase();
  return /timeout|failed to fetch|network|offline|err_internet|connection|load failed/.test(msg);
}

var bcContextGeneration = 0;
function bcContextNotice(loading) {
  var el = document.getElementById("bc-context-notice");
  if (!el) return;
  el.hidden = !!(_permisosCargaExitosa && _usuarioActual && _usuarioActual.rol);
  el.querySelector("span").textContent = loading ? "Preparando tus secciones…" : "No pudimos confirmar tu perfil. Comprueba la conexión e inténtalo de nuevo.";
  el.querySelector("button").hidden = loading;
  el.querySelector("button").onclick = function () { cargarContextoUsuario(); };
}
async function cargarContextoUsuario(sessionInicial) {
  if (_cargandoUsuario) return;
  _cargandoUsuario = true;
  var generation = ++bcContextGeneration;
  bcContextNotice(true);
  mostrarEstadoIdentidadEnHeader("Cargando usuario…");
  ocultarBotonReintentarContexto();
  var huboTimeout = false;
  var huboErrorRed = false;
  try {
    var authUser = null;
    if (sessionInicial && sessionInicial.user) {
      // Reuse the session supplied by onAuthStateChange; the caller runs after that callback returns.
      authUser = sessionInicial.user;
    } else {
      var sesionPack;
      try {
        sesionPack = await bcConTimeout(client.auth.getSession(), BC_CONTEXTO_TIMEOUT_MS, "getSession");
        if (generation !== bcContextGeneration) return;
      } catch (eSes) {
        if (generation !== bcContextGeneration) return;
        huboTimeout = !!(eSes && eSes.bcTimeout);
        huboErrorRed = true;
        console.warn("[BattleCruiser] getSession falló o timeout", eSes);
        mostrarEstadoIdentidadEnHeader(huboTimeout ? "Tiempo agotado — reintentá" : "Sin conexión — reintentá");
        asegurarBotonReintentarContexto();
        if (bcRestaurarSnapshotPermisos("getSession red/timeout")) {
          _permisosCargaFallidaRed = true;
          if (typeof aplicarPermisosAInterfaz === "function") aplicarPermisosAInterfaz();
          if (typeof mostrarInfoUsuarioEnHeader === "function") mostrarInfoUsuarioEnHeader();
        }
        return;
      }
      var sesion = sesionPack && sesionPack.data;
      if (!sesion || !sesion.session) {
        limpiarContextoUsuario();
        return;
      }
      authUser = sesion.session.user;
    }

    if (generation !== bcContextGeneration) return;
    if (_bcPermisosSnapshot && String(_bcPermisosSnapshot.userId) !== String(authUser.id)) _bcPermisosSnapshot = null;
    var acceptLocal = true;
    var localContext = Promise.resolve().then(function () {
      if (typeof window.bcOfflineLoadContext !== "function") return;
      return bcConTimeout(window.bcOfflineLoadContext(authUser.id), 1800, "perfil local");
    }).then(function (storedContext) {
      if (acceptLocal && generation === bcContextGeneration && storedContext && String(storedContext.userId) === String(authUser.id)) _bcPermisosSnapshot = storedContext;
    }).catch(function () {});
    if (sessionInicial && sessionInicial.bcOffline === true) {
      await localContext;
      if (generation !== bcContextGeneration) return;
      _usuarioActual = null;
      if (!bcRestaurarSnapshotPermisos("perfil local previamente validado")) {
        _permisosEfectivos = {};
        _permisosCargaExitosa = false;
        mostrarEstadoIdentidadEnHeader("Perfil offline no disponible — entra online");
        asegurarBotonReintentarContexto();
        if (typeof showLogin === "function") showLogin();
        return;
      }
      _permisosCargaFallidaRed = true;
      if (typeof aplicarPermisosAInterfaz === "function") aplicarPermisosAInterfaz();
      if (typeof mostrarInfoUsuarioEnHeader === "function") mostrarInfoUsuarioEnHeader();
      // Offline identity and cached permissions are ready: do not leave a network-era
      // global loader covering the usable local workspace.
      if (typeof resetLoadingOverlay === "function") resetLoadingOverlay();
      return;
    }
    var perfilRes = null;
    var permsRes = null;
    async function readContext(name, label) {
      try {
        // Start the network read now. A valid same-account snapshot may arrive
        // from IndexedDB just after this call, even on a cold process start.
        const request=Promise.resolve(client.rpc(name,{}));
        const localDeadline=localContext.then(function(){
          if (!_bcPermisosSnapshot || generation !== bcContextGeneration) return request;
          return bcConTimeout(request,1600,label);
        });
        var result = await bcConTimeout(Promise.race([request,localDeadline]),6500,label);
        if (!result.error || !bcErrorEsRedOTimeout(result.error, false)) return result;
      } catch (err) {
        if (!bcErrorEsRedOTimeout(err, err && err.bcTimeout)) return {error:err};
      }
      if (generation !== bcContextGeneration) return null;
      if (_bcPermisosSnapshot) return {error:{message:"Network timeout",bcTimeout:true}};
      try { return await bcConTimeout(client.rpc(name, {}), 3500, label + "2"); }
      catch (err) { return {error:err}; }
    }
    var pair = await Promise.all([
      readContext("perfil_usuario_actual", "perfil"),
      readContext("permisos_usuario_actual", "permisos")
    ]);
    if (generation !== bcContextGeneration) return;
    perfilRes = pair[0];
    permsRes = pair[1];
    huboTimeout = !!(perfilRes?.error?.bcTimeout || permsRes?.error?.bcTimeout);
    if (!perfilRes?.data || perfilRes.error || !permsRes?.data || permsRes.error) await localContext;
    acceptLocal = false;
    if (generation !== bcContextGeneration) return;

    var perfil = null;
    if (perfilRes && !perfilRes.error && perfilRes.data) {
      perfil = Array.isArray(perfilRes.data) ? perfilRes.data[0] : perfilRes.data;
    } else if (perfilRes && perfilRes.error && bcErrorEsRedOTimeout(perfilRes.error, huboTimeout)) {
      huboErrorRed = true;
    }

    if (perfil) {
      var nombrePerfil = perfil.nombre ? String(perfil.nombre).trim() : "";
      if (esIdentidadInternaOTemporal(nombrePerfil)) nombrePerfil = "";
      _usuarioActual = {
        id: perfil.id || authUser.id,
        nombre: nombrePerfil || null,
        activo: perfil.activo !== false,
        role_id: perfil.role_id || null,
        rol: perfil.rol || null,
      };
    } else if (_usuarioActual && _usuarioActual.id && String(_usuarioActual.id) === String(authUser.id)) {
      // Perfil no llegó (red): conservar el perfil ya validado de esta sesión.
    } else if (_bcPermisosSnapshot && _bcPermisosSnapshot.usuario &&
               String(_bcPermisosSnapshot.userId) === String(authUser.id)) {
      _usuarioActual = clonarUsuarioActual(_bcPermisosSnapshot.usuario);
    } else {
      _usuarioActual = {
        id: authUser.id,
        nombre: null,
        activo: true,
        role_id: null,
        rol: null,
      };
    }

    var permsOk = false;
    var permsErrorRed = false;
    if (permsRes) {
      if (permsRes.error) {
        if (bcErrorEsRedOTimeout(permsRes.error, huboTimeout)) {
          permsErrorRed = true;
          huboErrorRed = true;
          _permisosCargaFallidaRed = true;
        }
        console.warn("[BattleCruiser] permisos_usuario_actual error", permsRes.error);
      } else if (Array.isArray(permsRes.data)) {
        var perms = permsRes.data;
        var rebuilt = {};
        var usaCampoPermitido = perms.some(function (p) {
          return p && Object.prototype.hasOwnProperty.call(p, "permitido");
        });
        perms.forEach(function (p) {
          if (!p || !p.seccion || !p.accion) return;
          if (usaCampoPermitido) {
            if (p.permitido !== true && p.permitido !== 1 && p.permitido !== "true") return;
          }
          if (!rebuilt[p.seccion]) rebuilt[p.seccion] = {};
          rebuilt[p.seccion][p.accion] = true;
        });
        _permisosEfectivos = rebuilt;
        _permisosCargaExitosa = true;
        _permisosCargaFallidaRed = false;
        permsOk = true;
        bcGuardarSnapshotPermisos();
        try {
          console.info("[BattleCruiser] permisos efectivos",
            Object.keys(_permisosEfectivos),
            "filas RPC:", perms.length,
            "usaCampoPermitido:", usaCampoPermitido);
        } catch (e) {}
      }
    } else {
      permsErrorRed = true;
      huboErrorRed = true;
    }

    if (!permsOk) {
      var conservado = false;
      if (permsErrorRed || huboErrorRed || huboTimeout) {
        conservado = bcRestaurarSnapshotPermisos("permisos RPC red/timeout");
        _permisosCargaFallidaRed = true;
      }
      if (!conservado) {
        // Primera carga o error no-red sin snapshot: fail-closed (no inventar).
        if (!(_permisosCargaExitosa && _permisosEfectivos && Object.keys(_permisosEfectivos).length > 0)) {
          _permisosEfectivos = {};
          _permisosCargaExitosa = false;
        }
      }
    }

    if (typeof aplicarPermisosAInterfaz === "function") aplicarPermisosAInterfaz();
    if (typeof mostrarInfoUsuarioEnHeader === "function") mostrarInfoUsuarioEnHeader();

    if (!_permisosCargaExitosa || !_usuarioActual?.rol || huboTimeout || huboErrorRed) {
      asegurarBotonReintentarContexto();
    } else {
      ocultarBotonReintentarContexto();
    }
  } catch (e) {
    console.warn("[Battlecruiser] No se pudo cargar el contexto de usuario:", e);
    mostrarEstadoIdentidadEnHeader("Error al cargar — reintentá");
    asegurarBotonReintentarContexto();
    if (bcErrorEsRedOTimeout(e, false) && bcRestaurarSnapshotPermisos("excepción red")) {
      _permisosCargaFallidaRed = true;
      if (typeof aplicarPermisosAInterfaz === "function") aplicarPermisosAInterfaz();
    }
  } finally {
    if (generation !== bcContextGeneration) return;
    _cargandoUsuario = false;
    bcContextNotice(false);
    if (typeof mostrarInfoUsuarioEnHeader === "function") mostrarInfoUsuarioEnHeader();
    // Prewarm authorized operation catalogs after restoring either online or local identity.
    if (typeof window.dispatchEvent === 'function' && typeof Event === 'function') window.dispatchEvent(new Event('bc:operational-context-ready'));
  }
}
cargarContextoUsuario.__bcM263Timeout = true;
cargarContextoUsuario.__bcM2617 = true;

function limpiarContextoUsuario() {
  ++bcContextGeneration;
  _cargandoUsuario = false;
  var notice = document.getElementById("bc-context-notice");
  if (notice) notice.hidden = true;
  _usuarioActual = null;
  _permisosEfectivos = {};
  _permisosCargaExitosa = false;
  _permisosCargaFallidaRed = false;
  _bcPermisosSnapshot = null;
  _novedadesVistas = new Set();
  mostrarEstadoIdentidadEnHeader("");
  ocultarBotonReintentarContexto();
  try {
    _cache.productos = []; _cache.almacenes = []; _cache.stock = [];
    _cache.transferencias = []; _cache.vales = []; _cache.ventas = [];
  } catch (_) {}
  try {
    Object.keys(_estadoCacheClaves).forEach((k) => delete _estadoCacheClaves[k]);
  } catch (_) {}
  try { _operacionesPendientesCache = []; } catch (_) {}
  try { _turnoActual = null; } catch (_) {}
  try { _b7CacheAlertas = { turnosAbiertos: 0, cuadresPendientes: 0, cuadresDiferencia: 0, respPendientes: 0, incAbiertas: 0 }; } catch (_) {}
  try { _b8CacheAlertas = { soportePendiente: 0, convRecientes: 0 }; } catch (_) {}
  try { _comConvActual = null; _comConvActualTipo = null; } catch (_) {}
  const badge = document.getElementById("resumen-tab-badge");
  if (badge) { badge.classList.add("hidden"); badge.textContent = ""; }
  document.querySelectorAll(".tab-btn").forEach((b) => {
    b.classList.remove("active");
    b.classList.add("hidden", "tab-sin-permiso");
    b.setAttribute("data-bc-permiso", "0");
  });
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("visible"));
  var sinPerm = document.getElementById("bc-sin-permisos-panel");
  if (sinPerm) sinPerm.style.display = "none";
  if (typeof aplicarPermisosAInterfaz === "function") aplicarPermisosAInterfaz();
}

function tienePermiso(seccion, accion) {
  if (!_usuarioActual) return false;
  if (!_permisosCargaExitosa) return false;
  const sec = _permisosEfectivos[seccion];
  return !!(sec && sec[accion] === true);
}

function contextoB3Disponible() {
  return !!(_usuarioActual && (_usuarioActual.rol !== null || Object.keys(_permisosEfectivos).length > 0));
}

function puedeVerOperacionesLocal() {
  return (
    tienePermiso("gastos", "crear") ||
    tienePermiso("mermas", "crear") ||
    tienePermiso("bajas", "crear") ||
    tienePermiso("reinversiones", "crear") ||
    tienePermiso("responsabilidades", "crear") ||
    tienePermiso("incidencias", "crear")
  );
}

var TAB_A_SECCION = {
  productos: "productos",
  ventas: "ventas",
  almacenes: "almacenes",
  transferencias: "transferencias",
  usuarios: "usuarios",
  mando: "auditoria",
  reportes: "reportes",
  inventario: "reportes",
  movimientos: "reportes",
  turnos: "turnos",
  ciclos: "turnos",
  comunicacion: "comunicacion",
};

function aplicarPermisosAInterfaz() {
  if (window.__BC_PERMISOS_CANONICO__ && typeof window.aplicarPermisosAInterfaz === "function"
      && window.aplicarPermisosAInterfaz !== aplicarPermisosAInterfaz) {
    return window.aplicarPermisosAInterfaz();
  }
  document.querySelectorAll(".tab-btn[data-tab]").forEach((btn) => {
    const tab = btn.dataset.tab;
    if (!tab) return;
    if (tab === "config" || tab === "resumen" || tab === "pendientes" || tab === "vales") {
      btn.classList.add("hidden", "tab-sin-permiso");
      btn.setAttribute("data-bc-permiso", "0");
      btn.style.setProperty("display", "none", "important");
      btn.classList.remove("active");
      const panel = document.getElementById("tab-" + tab);
      if (panel) panel.classList.remove("visible");
      return;
    }
    if (tab === "turnos") {
      btn.classList.add("hidden", "tab-sin-permiso");
      btn.setAttribute("data-bc-permiso", "0");
      btn.style.setProperty("display", "none", "important");
      btn.classList.remove("active");
      const panel = document.getElementById("tab-" + tab);
      if (panel) panel.classList.remove("visible");
      return;
    }

    if (tab === "ciclos") {
      const ok = tienePermiso("turnos", "ver");
      if (ok) {
        btn.classList.remove("hidden", "tab-sin-permiso");
        btn.setAttribute("data-bc-permiso", "1");
        btn.style.removeProperty("display");
        btn.textContent = "Turnos";
      } else {
        btn.classList.add("hidden", "tab-sin-permiso");
        btn.setAttribute("data-bc-permiso", "0");
        btn.style.setProperty("display", "none", "important");
        btn.classList.remove("active");
        const panel = document.getElementById("tab-" + tab);
        if (panel) panel.classList.remove("visible");
      }
      return;
    }
    const seccion = TAB_A_SECCION[tab];
    const permitido = !!(seccion && tienePermiso(seccion, "ver"));
    if (permitido) {
      btn.classList.remove("hidden", "tab-sin-permiso");
      btn.setAttribute("data-bc-permiso", "1");
      btn.style.removeProperty("display");
    } else {
      btn.classList.add("hidden", "tab-sin-permiso");
      btn.setAttribute("data-bc-permiso", "0");
      btn.style.setProperty("display", "none", "important");
      btn.classList.remove("active");
      const panel = document.getElementById("tab-" + tab);
      if (panel) panel.classList.remove("visible");
    }
  });

  togglePorPermiso("form-producto", "productos", "crear");
  togglePorPermiso("form-compra", "stock", "crear");
  if (!tienePermiso("stock", "crear")) togglePorPermiso("form-compra", "productos", "crear");
  togglePorPermiso("form-venta-linea", "ventas", "crear");
  togglePorPermiso("form-almacen", "almacenes", "crear");
  togglePorPermiso("form-transferencia", "transferencias", "crear");
  const formVale = document.getElementById("form-vale");
  if (formVale) formVale.classList.add("hidden");
  togglePorPermiso("form-categoria", "categorias", "crear");
  togglePorPermiso("form-nuevo-usuario", "usuarios", "crear");
}

function togglePorPermiso(elId, seccion, accion) {
  const el = document.getElementById(elId);
  if (!el) return;
  el.classList.toggle("hidden", !tienePermiso(seccion, accion));
}

function mostrarInfoUsuarioEnHeader() {
  const el = document.getElementById("user-email");
  if (!el) return;
  if (!_usuarioActual) {
    el.textContent = "";
    return;
  }
  if (typeof _cargandoUsuario !== "undefined" && _cargandoUsuario) {
    el.textContent = "Cargando…";
    return;
  }

  // The name is the primary identity for every signed-in account, including the Owner.
  // The role remains available in the tooltip; "Admin" is only a fallback when no name exists.
  var rol = _usuarioActual.rol ? String(_usuarioActual.rol).trim() : "";
  var rolNormalizado = rol.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  var esRolAdmin = rolNormalizado === "dueno" || rolNormalizado === "admin" ||
    rolNormalizado === "administrador" || rolNormalizado === "owner";
  var nombre = _usuarioActual.nombre ? String(_usuarioActual.nombre).trim() : "";
  // Owner/Admin is explicitly labelled Admin; the full profile remains in the tooltip.
  if (esRolAdmin) {
    el.textContent = "Admin";
    el.title = "Usuario activo: " + (nombre && !esIdentidadInternaOTemporal(nombre) ? nombre + " · Admin" : "Admin");
    return;
  }
  if (nombre && !esIdentidadInternaOTemporal(nombre)) {
    // Dependienta profiles use their first given name (Sheyla, Adriana, etc.).
    var nombreCorto = nombre.split(/\s+/)[0];
    el.textContent = nombreCorto;
    el.title = "Usuario activo: " + nombre + (rol ? " · " + rol : "");
    return;
  }
  if (typeof _permisosCargaExitosa !== "undefined" && _permisosCargaExitosa) {
    el.textContent = rol || "Usuario";
    el.title = "Usuario activo";
    return;
  }
  if (typeof _permisosCargaFallidaRed !== "undefined" && _permisosCargaFallidaRed) {
    el.textContent = "Sin conexión";
    el.title = "Perfil sin conexión; se conserva el último contexto validado";
    return;
  }
  if (typeof _permisosCargaExitosa !== "undefined" && !_permisosCargaExitosa) {
    el.textContent = "Sin permisos";
    el.title = "No se pudieron cargar los permisos del usuario";
    return;
  }
  el.textContent = rol || "Usuario";
  el.title = "Usuario activo";
}

try {
  if (typeof window.__bcOnContextoLoaderReady === "function") {
    window.__bcOnContextoLoaderReady();
  }
} catch (eReady) {
  console.warn("[BattleCruiser] __bcOnContextoLoaderReady", eReady);
}
