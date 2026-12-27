// ==== Battlecruiser · js/auth.js ====
// Autenticación, sesión, actualizar app, ajustes de cuenta, SW, atajos.
// v9.2.80 — M26.4: boot sin flash de login; sesión pendiente hasta que exista cargarContextoUsuario.

const loginForm = document.getElementById("login-form");
const loginBtn = document.getElementById("login-btn");
const loginError = document.getElementById("login-error");
const appShell = document.getElementById("app-shell");
const userEmailEl = document.getElementById("user-email");
const logoutBtn = document.getElementById("logout-btn");
const lanternWrap = document.getElementById("lantern-wrap");

let _usuarioActualId = null;
let _novedadesVistas = new Set();
let _usuarioActual = null;
let _permisosEfectivos = {};
let _cargandoUsuario = false;
let _permisosCargaExitosa = false;
let _permisosCargaFallidaRed = false;
let _bcSesionActivaId = null;
/** Sesión descubierta antes de que usuarios-permisos.js defina cargarContextoUsuario. */
let _bcPendingSession = null;
let _bcContextLoadScheduled = false;
let _bcContextSessionHint = null;
let _bcAuthBootResolved = false;
// Keep the authenticated login form available to Android Autofill until commit finishes.
// This holds only a session reference, never the username or password.
let _bcNativeRememberGate = null;
function bcBeginNativeRememberGate(session, checkbox) {
  const bridge = window.BcNativeCredentialSave || window.BcNativeAutofill;
  if (!checkbox?.checked || !bridge || typeof bridge.postMessage !== "function" || !session?.user?.id) return null;
  const gate = { userId: session.user.id, session: null };
  _bcNativeRememberGate = gate;
  return gate;
}
function bcFinishNativeRememberGate(gate, committedSession) {
  if (!gate || _bcNativeRememberGate !== gate) return;
  _bcNativeRememberGate = null;
  if (committedSession?.user?.id === gate.userId) showApp(gate.session || committedSession);
}
// No descartar una sesión válida mientras termina de prepararse la interfaz.
let _bcAuthSessionDiscovered = false;
let _bcAuthLastGetSessionErrorKind = null;
let _bcAuthLastGetSessionErrorShape = null;
let _bcAuthLastGetSessionErrorFingerprint = null;
let _bcAuthLastGetSessionErrorTrace = null;
let _bcAuthGetSessionRetryAttempts = 0;
let _bcAuthGetSessionRetryPending = false;

// Diagnóstico de restauración sin leer, guardar ni imprimir tokens.
function bcAuthStoragePresence() {
  try {
    return window.localStorage.getItem("sb-papxnkkjtkxsitcsvcme-auth-token") === null
      ? "MISSING"
      : "PRESENT";
  } catch (_) {
    return "BLOCKED";
  }
}
function bcAuthErrorKind(error) {
  if (!error) return "NO_ERROR_OBJECT";
  // Supabase may wrap an unexpected initialization failure in AuthUnknownError.originalError.
  // Inspect nested causes only in memory; never display/log raw error details.
  var pending = [error];
  var visited = [];
  while (pending.length && visited.length < 8) {
    var current = pending.shift();
    if (current == null) continue;
    if (typeof current !== "object" && typeof current !== "string") continue;
    if (typeof current === "object") {
      if (visited.indexOf(current) !== -1) continue;
      visited.push(current);
    }
    var name = typeof current === "object" ? String(current.name || (current.constructor && current.constructor.name) || "").toLowerCase() : "";
    var code = typeof current === "object" ? String(current.code || "").toLowerCase() : "";
    var message = typeof current === "string" ? current.toLowerCase() : String(current.message || "").toLowerCase();
    var signature = name + " " + code + " " + message;
    if (/navigator.?locks?|lock/.test(signature) && /timeout|timed out|acquir|held/.test(signature)) return "LOCK_TIMEOUT";
    if (/refresh.?token|invalid_grant|session_not_found|refresh token/.test(signature)) return "REFRESH_TOKEN_ERROR";
    if (/localstorage|storage|serialize|deserialize|json parse|invalid json|quotaexceeded/.test(signature)) return "STORAGE_ERROR";
    if (/failed to fetch|fetcherror|network|offline|load failed|econn|http.?error|err_network/.test(signature)) return "NETWORK_ERROR";
    if (/jwt|unauthorized|authsessionmissing|session missing|invalid session/.test(signature)) return "AUTH_ERROR";
    if (typeof current === "object") {
      ["originalError", "cause", "error", "innerError", "context"].forEach(function (key) {
        try { if (current[key] != null && current[key] !== current) pending.push(current[key]); } catch (_) {}
      });
    }
  }
  return "OTHER_ERROR";
}
function bcAuthErrorShape(error) {
  var pending = [error];
  var visited = [];
  var shapes = [];
  while (pending.length && visited.length < 8 && shapes.length < 4) {
    var current = pending.shift();
    if (current == null) continue;
    if (typeof current === "object") {
      if (visited.indexOf(current) !== -1) continue;
      visited.push(current);
    }
    var type = "Unknown";
    try {
      if (typeof current === "string") type = "String";
      else if (typeof current === "object") type = String(current.name || (current.constructor && current.constructor.name) || "Object");
      else type = typeof current;
    } catch (_) {
      type = "Object";
    }
    type = type.replace(/[^A-Za-z0-9_$.-]/g, "").slice(0, 32) || "Object";
    if (shapes.indexOf(type) === -1) shapes.push(type);
    if (typeof current === "object") {
      ["originalError", "cause", "error", "innerError", "context"].forEach(function (key) {
        try { if (current[key] != null && current[key] !== current) pending.push(current[key]); } catch (_) {}
      });
    }
  }
  return shapes.length ? shapes.join(">") : "NO_ERROR_OBJECT";
}

function bcAuthErrorFingerprint(error) {
  var pending = [error];
  var visited = [];
  while (pending.length && visited.length < 8) {
    var current = pending.shift();
    if (current == null) continue;
    if (typeof current === "object") {
      if (visited.indexOf(current) !== -1) continue;
      visited.push(current);
    }
    var name = "";
    var message = "";
    try {
      if (typeof current === "string") message = current;
      else if (typeof current === "object") {
        name = String(current.name || (current.constructor && current.constructor.name) || "").toLowerCase();
        message = String(current.message || "").toLowerCase();
      }
    } catch (_) {}
    if (/maximum call stack size exceeded|too much recursion/.test(message)) return "STACK_OVERFLOW";
    if (/invalid array length/.test(message)) return "INVALID_ARRAY_LENGTH";
    if (/invalid string length/.test(message)) return "INVALID_STRING_LENGTH";
    if (/out of memory/.test(message)) return "OUT_OF_MEMORY";
    if (/cyclic|circular/.test(message)) return "CIRCULAR_DATA";
    if (/quotaexceeded|localstorage|storage|serialize|deserialize|json parse|invalid json/.test(name + " " + message)) return "STORAGE_FAILURE";
    if (/lock/.test(name + " " + message) && /timeout|timed out|acquir|held/.test(name + " " + message)) return "LOCK_FAILURE";
    if (name === "rangeerror") return "RANGE_ERROR_UNCLASSIFIED";
    if (name === "typeerror") return "TYPE_ERROR_UNCLASSIFIED";
    if (typeof current === "object") {
      ["originalError", "cause", "error", "innerError", "context"].forEach(function (key) {
        try { if (current[key] != null && current[key] !== current) pending.push(current[key]); } catch (_) {}
      });
    }
  }
  return "UNCLASSIFIED";
}
function bcAuthSafeStack(error) {
  var pending = [error];
  var visited = [];
  while (pending.length && visited.length < 8) {
    var current = pending.shift();
    if (current == null) continue;
    if (typeof current === "object") {
      if (visited.indexOf(current) !== -1) continue;
      visited.push(current);
    }
    var stack = "";
    try { if (current && typeof current.stack === "string") stack = current.stack; } catch (_) {}
    if (stack) {
      var frames = [];
      stack.split(/\r?\n/).slice(0, 12).forEach(function (line) {
        var m = line.match(/^\s*at\s+([A-Za-z_$][A-Za-z0-9_$<>.]*)\s+\(https?:\/\/[^/\s)]+\/(?:[^/?\s):]+\/)*([^/?\s):]+\.js)(?:\?[^:\s)]*)?:(\d+):\d+\)/);
        if (m) {
          frames.push(m[1].slice(0, 40) + "@" + m[2].slice(0, 40) + ":" + m[3]);
          return;
        }
        m = line.match(/^\s*at\s+(?:([A-Za-z_$][A-Za-z0-9_$<>.]*)\s+\()?https?:\/\/[^/\s)]+\/(?:[^/?\s):]+\/)*([^/?\s):]+\.js)(?:\?[^:\s)]*)?:(\d+):\d+/);
        if (m) frames.push((m[1] ? m[1].slice(0, 40) + "@" : "") + m[2].slice(0, 40) + ":" + m[3]);
      });
      if (frames.length) return frames.slice(0, 3).join(">");
    }
    if (typeof current === "object") {
      ["originalError", "cause", "error", "innerError", "context"].forEach(function (key) {
        try { if (current[key] != null && current[key] !== current) pending.push(current[key]); } catch (_) {}
      });
    }
  }
  return "NO_SAFE_FRAMES";
}
function bcHandleGetSessionError(error) {
  var kind = bcAuthErrorKind(error);
  var shape = bcAuthErrorShape(error);
  var fingerprint = bcAuthErrorFingerprint(error);
  var trace = bcAuthSafeStack(error);
  var storage = bcAuthStoragePresence();
  _bcAuthLastGetSessionErrorKind = kind;
  _bcAuthLastGetSessionErrorShape = shape;
  _bcAuthLastGetSessionErrorFingerprint = fingerprint;
  _bcAuthLastGetSessionErrorTrace = trace;
  bcAuthDiagnostic("GETSESSION_ERROR", true, kind, shape, fingerprint, trace);
  if (_bcAuthBootResolved) return;
  if (storage !== "PRESENT") {
    bcResolverBootSinSesion();
    return;
  }
  // Keep boot pending briefly and retry the SDK read twice; do not clear stored auth state.
  console.warn("[BattleCruiser] getSession failed while a session key exists; bounded retry scheduled", {
    cause: kind,
    storage: "PRESENT",
    shape: shape,
    fingerprint: fingerprint,
    trace: trace,
    retries: _bcAuthGetSessionRetryAttempts
  });
  bcScheduleGetSessionRetry();
}
function bcScheduleGetSessionRetry() {
  if (_bcAuthBootResolved || _bcAuthSessionDiscovered || _bcAuthGetSessionRetryPending || _bcAuthGetSessionRetryAttempts >= 2) return;
  var attempt = ++_bcAuthGetSessionRetryAttempts;
  _bcAuthGetSessionRetryPending = true;
  window.setTimeout(function () {
    _bcAuthGetSessionRetryPending = false;
    if (_bcAuthBootResolved || _bcAuthSessionDiscovered) return;
    Promise.resolve().then(function () {
      return client.auth.getSession();
    }).then(function (res) {
      if (_bcAuthBootResolved || _bcAuthSessionDiscovered) return;
      var data = res && res.data;
      if (data && data.session) {
        if (_bcRecoveryMode) {
          bcRechazarRecuperacionDirecta();
          return;
        }
        bcAuthDiagnostic("SESSION_FOUND_AFTER_RETRY", false);
        bcResolverBootConSesion(data.session);
        return;
      }
      if (res && res.error) {
        bcHandleGetSessionError(res.error);
        return;
      }
      bcAuthDiagnostic("GETSESSION_RETRY_EMPTY", true, "NONE");
      if (_bcAuthGetSessionRetryAttempts < 2) bcScheduleGetSessionRetry();
    }).catch(function (error) {
      bcHandleGetSessionError(error);
    });
  }, attempt === 1 ? 650 : 1400);
}
function bcAuthDiagnostic(code, visible, cause, shape, fingerprint, trace) {
  var storage = bcAuthStoragePresence();
  var safeCause = cause || "NONE";
  var safeShape = shape || "NONE";
  var safeFingerprint = fingerprint || "NONE";
  var safeTrace = trace || "NONE";
  var diagnostic = { code: code, storage: storage, cause: safeCause, shape: safeShape, fingerprint: safeFingerprint, trace: safeTrace };
  window.__BC_AUTH_DIAGNOSTIC__ = diagnostic;
  window.dispatchEvent(new Event("bc:auth-diagnostic"));
  // Keep allowlisted diagnostics for support, but never render session internals on the login screen.
  console.warn("[BattleCruiser] auth diagnostic", diagnostic);
}
// Recovery links must open the password form directly; do not make the user hunt for Ajustes.
// Keep a query marker as fallback because Supabase may consume/remove the recovery hash during boot.
let _bcRecoveryMode = (function () {
  try {
    const query = new URLSearchParams(window.location.search || "");
    const hash = new URLSearchParams((window.location.hash || "").replace(/^#/, ""));
    return query.get("bc_recovery") === "1" || hash.get("type") === "recovery";
  } catch (_) {
    return false;
  }
})();
let _bcLegacyRecoveryRejected = false;
let _bcMandatoryPasswordChange = false;
let _bcMandatoryPasswordDismissed = false;
let _bcMandatoryPasswordOverlay = null;


function bcIntentarCargarContexto(session) {
  if (typeof cargarContextoUsuario !== "function") return false;
  if (_cargandoUsuario) return true;
  if (_usuarioActual && _permisosCargaExitosa) return true;
  if (session && session.user) _bcContextSessionHint = session;
  if (_bcContextLoadScheduled) return true;
  _bcContextLoadScheduled = true;
  // Supabase forbids re-entering its async Auth client from inside onAuthStateChange.
  // Defer context loading until that callback has fully returned.
  window.setTimeout(function () {
    _bcContextLoadScheduled = false;
    var readySession = _bcContextSessionHint;
    _bcContextSessionHint = null;
    if (readySession && (!_bcSesionActivaId ||
        String(readySession.user.id) !== String(_bcSesionActivaId))) return;
    if (typeof cargarContextoUsuario !== "function") {
      if (readySession) _bcPendingSession = readySession;
      return;
    }
    cargarContextoUsuario(readySession || null);
  }, 0);
  return true;
}

/** Llamado al final de usuarios-permisos.js cuando la función ya existe. */
window.__bcOnContextoLoaderReady = function () {
  if (_bcPendingSession || (_bcSesionActivaId && appShell && appShell.classList.contains("visible"))) {
    var pending = _bcPendingSession;
    _bcPendingSession = null;
    bcIntentarCargarContexto(pending || null);
  }
};

// Auth can execute before app.js creates its UI-ready promise. Never call fn synchronously
// while the gate is false: showApp() would re-enter itself until the stack overflows.
var _bcAuthUIReadyFallback = false;
function bcUIReadyThen(fn) {
  var startedAt = Date.now();
  var finished = false;
  function checkReady() {
    if (finished) return;
    if (window.__BC_UI_READY_RESOLVED__ === true) {
      finished = true;
      fn();
      return;
    }
    if (Date.now() - startedAt >= 12000) {
      _bcAuthUIReadyFallback = true;
      finished = true;
      console.warn("[BattleCruiser] UI-ready gate timed out; continuing with bounded fallback");
      fn();
      return;
    }
    window.setTimeout(checkReady, 25);
  }
  checkReady();
}

function showApp(session) {
  if (!session || !session.user || _bcLegacyRecoveryRejected || _bcRecoveryMode) return;
  _bcAuthSessionDiscovered = true;
  if (_bcNativeRememberGate) {
    if (session.user.id === _bcNativeRememberGate.userId) {
      _bcNativeRememberGate.session = session;
      return;
    }
    // A different account invalidates the previous login's deferred transition.
    _bcNativeRememberGate = null;
  }

  const metadata = session.user.app_metadata || {};
  if (metadata.bc_password_change_required === true && !_bcMandatoryPasswordDismissed) {
    _bcMandatoryPasswordChange = true;
    bcMostrarFormularioCambioObligatorio();
  } else if (metadata.bc_password_change_required !== true && !_bcMandatoryPasswordChange) {
    _bcMandatoryPasswordDismissed = false;
  }

  // Nunca expongas el shell estático/legacy antes de que la cadena UI actual
  // termine. Esto elimina el pantallazo de menús/vistas retirados durante boot.
  if (!window.__BC_UI_READY_RESOLVED__ && !_bcAuthUIReadyFallback) {
    _bcPendingSession = session;
    bcUIReadyThen(() => {
      if (_bcPendingSession === session || _bcPendingSession) {
        const pending = _bcPendingSession || session;
        _bcPendingSession = null;
        showApp(pending);
      }
    });
    return;
  }

  // Idempotencia: misma sesión y shell ya visible → solo asegurar contexto
  if (_bcSesionActivaId === session.user.id && appShell && appShell.classList.contains("visible")) {
    if (!_usuarioActual || !_permisosCargaExitosa) {
      if (!bcIntentarCargarContexto(session)) {
        _bcPendingSession = session;
      }
    }
    return;
  }
  _bcSesionActivaId = session.user.id;
  _bcAuthBootResolved = true;

  if (typeof resetearNavegacionParaNuevaSesion === "function") {
    resetearNavegacionParaNuevaSesion();
  } else {
    document.querySelectorAll(".tab-btn").forEach(function (b) { b.classList.remove("active"); });
    document.querySelectorAll(".tab-panel").forEach(function (p) { p.classList.remove("visible"); });
  }
  loginForm.classList.add("hidden");
  if (lanternWrap) lanternWrap.classList.add("hidden");
  appShell.classList.add("visible");
  if (userEmailEl) userEmailEl.textContent = "Cargando usuario…";
  _usuarioActualId = session.user.id;

  if (!bcIntentarCargarContexto(session)) {
    // usuarios-permisos.js aún no cargó (orden de scripts / red lenta tras Actualizar app)
    _bcPendingSession = session;
  }
}

function showLogin() {
  _bcNativeRememberGate = null;
  if (_bcMandatoryPasswordOverlay) bcCerrarFormularioCambioObligatorio();
  _bcMandatoryPasswordChange = false;
  _bcMandatoryPasswordDismissed = false;
  _bcSesionActivaId = null;
  _bcPendingSession = null;
  _bcAuthBootResolved = true;
  if (typeof resetearNavegacionParaNuevaSesion === "function") {
    resetearNavegacionParaNuevaSesion();
  } else {
    document.querySelectorAll(".tab-btn").forEach(function (b) { b.classList.remove("active"); });
    document.querySelectorAll(".tab-panel").forEach(function (p) { p.classList.remove("visible"); });
  }
  loginForm.classList.remove("hidden");
  if (lanternWrap) lanternWrap.classList.remove("hidden");
  appShell.classList.remove("visible");
  _usuarioActualId = null;
  if (userEmailEl) userEmailEl.textContent = "";
  if (typeof limpiarContextoUsuario === "function") limpiarContextoUsuario();
  const usuarioInput = document.getElementById("email");
  if (usuarioInput) usuarioInput.focus();
}

// M26.4: NO llamar showLogin() de inmediato → evita flash de login con sesión válida.
// Ocultar login visualmente hasta saber si hay sesión (el form puede verse un instante
// por CSS por defecto; lo minimizamos marcando estado de boot).
document.documentElement.classList.add("bc-auth-booting");
if (loginForm) loginForm.setAttribute("aria-busy", "true");

function bcResolverBootSinSesion() {
  document.documentElement.classList.remove("bc-auth-booting", "bc-boot-failed");
  var bootFailureNotice = document.getElementById("bc-boot-failed");
  if (bootFailureNotice) { bootFailureNotice.hidden = true; bootFailureNotice.classList.add("hidden"); }
  if (loginForm) loginForm.removeAttribute("aria-busy");
  showLogin();
  if (typeof window.bcOfflineRestoreLastUser === "function") window.bcOfflineRestoreLastUser().catch(function () {});
}

function bcResolverBootConSesion(session) {
  if (session && session.user) _bcAuthSessionDiscovered = true;
  const mostrar = () => {
    document.documentElement.classList.remove("bc-auth-booting", "bc-boot-failed");
    var bootFailureNotice = document.getElementById("bc-boot-failed");
    if (bootFailureNotice) { bootFailureNotice.hidden = true; bootFailureNotice.classList.add("hidden"); }
    if (loginForm) loginForm.removeAttribute("aria-busy");
    showApp(session);
  };
  bcUIReadyThen(mostrar);
}

// Legacy direct recovery links are intentionally rejected after the owner-approval workflow.
function bcRechazarRecuperacionDirecta() {
  if (_bcLegacyRecoveryRejected) return;
  _bcLegacyRecoveryRejected = true;
  _bcRecoveryMode = false;

  // Sign out outside the Auth callback to avoid re-entering Supabase while its lock is held.
  window.setTimeout(function () {
    Promise.resolve(client.auth.signOut()).then(function (result) {
      if (result && result.error) throw result.error;
      try {
        var cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete("bc_recovery");
        cleanUrl.hash = "";
        window.history.replaceState({}, document.title, cleanUrl.pathname + cleanUrl.search);
      } catch (_) {}
      _bcLegacyRecoveryRejected = false;
      showLogin();
      var message = document.getElementById("password-recovery-msg");
      if (message) {
        message.className = "msg error";
        message.textContent = "Los enlaces directos antiguos ya no permiten cambiar contraseñas. Escribe tu usuario y solicita la recuperación a Administración.";
      }
    }).catch(function () {
      showLogin();
      var message = document.getElementById("password-recovery-msg");
      if (message) {
        message.className = "msg error";
        message.textContent = "Este enlace directo está deshabilitado. Vuelve al login y solicita la recuperación a Administración.";
      }
    });
  }, 0);
}

function bcMostrarFormularioCambioObligatorio() {
  if (_bcMandatoryPasswordOverlay) return;
  let attempts = 0;

  const tryOpen = () => {
    const shell = document.getElementById("app-shell");
    const panel = document.getElementById("pass-panel");
    const form = document.getElementById("form-pass");
    if (!shell || !panel || !form || !shell.classList.contains("visible")) {
      if (attempts++ < 120) window.setTimeout(tryOpen, 250);
      return;
    }

    const overlay = document.createElement("div");
    overlay.id = "bc-password-change-gate";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "bc-password-change-title");
    overlay.style.cssText = "position:fixed;inset:0;z-index:1000000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(3,12,10,.96);";

    const intro = document.createElement("p");
    intro.id = "bc-password-change-intro";
    intro.textContent = "Administración estableció una contraseña temporal para tu cuenta. Debes crear tu contraseña personal antes de continuar.";
    intro.style.cssText = "margin:0 0 14px;line-height:1.5;color:var(--mist,#c6d0c9);";
    const heading = panel.querySelector("h3");
    if (heading) {
      heading.id = "bc-password-change-title";
      heading.textContent = "Crea tu contraseña personal";
    }
    const submit = form.querySelector("button[type='submit']");
    if (submit) submit.textContent = "Guardar mi contraseña";
    const passNew = document.getElementById("pass-new");
    const passConfirm = document.getElementById("pass-confirm");
    if (passNew) passNew.minLength = 10;
    if (passConfirm) passConfirm.minLength = 10;
    const cancel = document.getElementById("pass-cancel-btn");
    if (cancel) cancel.style.display = "none";
    const formMessage = document.getElementById("msg-pass");
    if (formMessage) {
      formMessage.className = "msg";
      formMessage.textContent = "El cambio es obligatorio y esta pantalla no se puede cerrar hasta completar la actualización.";
    }

    panel.classList.remove("hidden");
    panel.style.cssText = "display:block!important;visibility:visible!important;opacity:1!important;position:relative!important;box-sizing:border-box!important;width:min(480px,calc(100vw - 28px))!important;max-width:480px!important;max-height:calc(100vh - 32px)!important;overflow:auto!important;margin:0!important;padding:22px!important;border-radius:16px!important;background:var(--stone,#17231f)!important;box-shadow:0 24px 90px rgba(0,0,0,.5)!important;";
    panel.insertBefore(intro, form);
    overlay.appendChild(panel);
    document.body.appendChild(overlay);
    _bcMandatoryPasswordOverlay = overlay;
    _bcMandatoryPasswordOverlay.__panel = panel;
    _bcMandatoryPasswordOverlay.__intro = intro;
    _bcMandatoryPasswordOverlay.__cancel = cancel;
    _bcMandatoryPasswordOverlay.__escape = function (event) {
      if (_bcMandatoryPasswordChange && event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    document.addEventListener("keydown", _bcMandatoryPasswordOverlay.__escape, true);
    const input = document.getElementById("pass-new");
    if (input) input.focus({ preventScroll: true });
  };

  tryOpen();
}

function bcCerrarFormularioCambioObligatorio() {
  const overlay = _bcMandatoryPasswordOverlay;
  if (!overlay) return;
  document.removeEventListener("keydown", overlay.__escape, true);
  const panel = overlay.__panel || document.getElementById("pass-panel");
  const main = document.querySelector("#app-shell .main-content") || document.querySelector(".main-content");
  if (panel && main) {
    panel.style.cssText = "";
    panel.classList.add("hidden");
    const intro = overlay.__intro;
    if (intro && intro.parentNode) intro.parentNode.removeChild(intro);
    main.insertBefore(panel, main.firstChild);
    const cancel = overlay.__cancel;
    if (cancel) cancel.style.display = "";
    const heading = panel.querySelector("h3");
    if (heading) heading.textContent = "Cambiar contraseña";
    const submit = panel.querySelector("button[type='submit']");
    if (submit) submit.textContent = "Guardar contraseña";
    const passNew = document.getElementById("pass-new");
    const passConfirm = document.getElementById("pass-confirm");
    if (passNew) passNew.minLength = 6;
    if (passConfirm) passConfirm.minLength = 6;
  }
  overlay.remove();
  _bcMandatoryPasswordOverlay = null;
  _bcMandatoryPasswordChange = false;
  _bcMandatoryPasswordDismissed = true;
}

async function bcCompletarCambioObligatorio(nuevaPassword) {
  try {
    const sessionPack = await client.auth.getSession();
    const session = sessionPack && sessionPack.data && sessionPack.data.session;
    if (!session || !session.access_token) return false;

    const response = await fetch(bcPasswordRecoveryEndpoint(), {
      method: "POST",
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: "Bearer " + session.access_token,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ action: "complete", temporary_password: nuevaPassword }),
      cache: "no-store"
    });
    const result = await response.json().catch(function () { return {}; });
    if (!response.ok || result.completed !== true) return false;

    const refreshed = await client.auth.refreshSession();
    if (refreshed.error || !refreshed.data || !refreshed.data.session) return false;
    if (typeof cargarContextoUsuario !== "function") return false;

    var waitAttempts = 0;
    while (_cargandoUsuario && waitAttempts++ < 30) {
      await new Promise(function (resolve) { window.setTimeout(resolve, 100); });
    }
    if (_cargandoUsuario) return false;

    await cargarContextoUsuario(refreshed.data.session);
    if (!_permisosCargaExitosa || !Object.keys(_permisosEfectivos || {}).length) return false;
    return true;
  } catch (_) {
    return false;
  }
}

client.auth.getSession().then(function (res) {
  var data = res && res.data;
  if (data && data.session) {
    if (_bcRecoveryMode) {
      bcRechazarRecuperacionDirecta();
      return;
    }
    bcAuthDiagnostic("SESSION_FOUND", false);
    bcResolverBootConSesion(data.session);
  } else if (_bcRecoveryMode) {
    bcRechazarRecuperacionDirecta();
  } else if (!_bcAuthBootResolved) {
    if (res && res.error) {
      bcHandleGetSessionError(res.error);
    } else {
      bcAuthDiagnostic("GETSESSION_EMPTY", true);
      bcResolverBootSinSesion();
      window.setTimeout(bcTryRememberedLogin, 300);
    }
  }
}).catch(function (error) {
  bcHandleGetSessionError(error);
});

// Red de seguridad: si getSession cuelga, no dejar la UI en limbo
setTimeout(function () {
  if (!_bcAuthBootResolved && !_bcAuthSessionDiscovered && !_bcPendingSession) {
    bcAuthDiagnostic("BOOT_TIMEOUT", true, _bcAuthLastGetSessionErrorKind || "NONE", _bcAuthLastGetSessionErrorShape || "NONE", _bcAuthLastGetSessionErrorFingerprint || "NONE", _bcAuthLastGetSessionErrorTrace || "NONE");
    bcResolverBootSinSesion();
  } else if (!_bcAuthBootResolved) {
    console.warn("[BattleCruiser] arranque de sesión aún pendiente; no se fuerza login porque ya se detectó una sesión");
  }
}, 8000);

client.auth.onAuthStateChange(function (event, session) {
  // A recovery URL marker blocks the app even if Auth first emits SIGNED_IN.
  if (session && _bcRecoveryMode) {
    bcRechazarRecuperacionDirecta();
    return;
  }
  if (event === "SIGNED_OUT" && window.__BC_OFFLINE_AUTH__ === true &&
      window.__BC_OFFLINE_EXPLICIT_LOGOUT__ !== true) return;
  // Old direct password-recovery links are rejected; dependents must use owner approval.
  if (event === "PASSWORD_RECOVERY" && session) {
    _bcRecoveryMode = true;
    bcRechazarRecuperacionDirecta();
    return;
  }
  if (event === "SIGNED_IN" && session) _bcLegacyRecoveryRejected = false;
  // TOKEN_REFRESHED / INITIAL_SESSION con misma sesión: showApp es idempotente
  if (session) {
    if (event === "SIGNED_OUT") {
      bcAuthDiagnostic("AUTH_SIGNED_OUT_EVENT", true);
      showLogin();
      return;
    }
    showApp(session);
  } else if (event === "SIGNED_OUT") {
    bcAuthDiagnostic("AUTH_SIGNED_OUT_EVENT", true);
    showLogin();
  } else if (_bcAuthBootResolved && event !== "INITIAL_SESSION") {
    bcAuthDiagnostic("AUTH_EVENT_" + String(event || "UNKNOWN") + "_NO_SESSION", true);
    showLogin();
  }
});

const PREVIEW_HOST_PATTERN = /^https:\/\/[a-z0-9][a-z0-9-]*-battlecruiser\.robvg9\.workers\.dev$/i;

function bcUsesPreviewAuthProxy() {
  const origin = String(window.location.origin || "");
  // All branch and immutable commit preview hosts use their same-origin proxy.
  // The production host has no "-battlecruiser" prefix and remains direct.
  return [
    "https://bc-pr-224-battlecruiser.robvg9.workers.dev",
    "https://ux-jornada-status-colors-transfer-modern-picker-battlecruiser.robvg9.workers.dev",
    "https://feat-jornada-planner-calendar-history-ux-20261127-battlecruiser.robvg9.workers.dev"
  ].includes(origin) || PREVIEW_HOST_PATTERN.test(origin);
}

function bcUsernameLoginEndpoint() {
  return bcUsesPreviewAuthProxy()
    ? "/__bc_preview/functions/v1/bc-username-login"
    : SUPABASE_URL + "/functions/v1/bc-username-login";
}

function bcPasswordRecoveryEndpoint() {
  return bcUsesPreviewAuthProxy()
    ? "/__bc_preview/functions/v1/bc-password-recovery-admin"
    : SUPABASE_URL + "/functions/v1/bc-password-recovery-admin";
}

const BC_REMEMBERED_USERNAME_KEY = "bc-remembered-username-v1";
function bcInitRememberAccess(input, checkbox) {
  if (!input || !checkbox) return;
  try {
    const saved = window.localStorage.getItem(BC_REMEMBERED_USERNAME_KEY);
    checkbox.checked = Boolean(saved);
    if (saved && !input.value) input.value = saved;
  } catch (_) { checkbox.checked = false; }
  checkbox.addEventListener("change", function () {
    if (!checkbox.checked) {
      try { window.localStorage.removeItem(BC_REMEMBERED_USERNAME_KEY); } catch (_) {}
    }
  });
}
function bcRememberIdentifier(username, checkbox) {
  const remember = Boolean(checkbox && checkbox.checked);
  try {
    if (remember) window.localStorage.setItem(BC_REMEMBERED_USERNAME_KEY, username);
    else window.localStorage.removeItem(BC_REMEMBERED_USERNAME_KEY);
  } catch (_) {}
  return remember;
}
function bcRememberLoginAccess(username, password, checkbox, clearPassword) {
  // Never persist a password ourselves. Offer it only to the OS/browser credential manager.
  const remember = bcRememberIdentifier(username, checkbox);
  if (!remember || !username || !password) { clearPassword(); return; }
  try {
    if (window.BcNativeCredentialSave && typeof window.BcNativeCredentialSave.postMessage === "function") {
      // The user opted in and the server login has succeeded. The credential is
      // passed only to the same-origin native OS provider; never persisted here.
      const bridge = window.BcNativeCredentialSave;
      return new Promise(function (resolve) {
        let done = false;
        const finish = function () {
          if (done) return;
          done = true;
          bridge.onmessage = null;
          clearPassword();
          resolve();
        };
        try {
          bridge.onmessage = function (event) {
            if (event.data === "requested" || event.data === "rejected") finish();
          };
          window.setTimeout(finish, 1500);
          bridge.postMessage(JSON.stringify({action:"save-after-login",id:username,password:password}));
        } catch (_) { finish(); }
      });
    } else if (window.BcNativeAutofill && typeof window.BcNativeAutofill.postMessage === "function") {
      // Resolve only after Android acknowledges the commit, or a bounded fallback.
      // Never assume acknowledgment means the OS actually stored a credential.
      const bridge = window.BcNativeAutofill;
      return new Promise(function (resolve) {
        let cleared = false;
        const finish = function () {
          if (cleared) return;
          cleared = true;
          bridge.onmessage = null;
          clearPassword();
          resolve();
        };
        try {
          bridge.onmessage = function (event) {
            if (event.data === "finished") finish();
          };
          window.setTimeout(finish, 1500);
          bridge.postMessage("login-success");
        } catch (_) { finish(); }
      });
    } else if (typeof window.PasswordCredential === "function" && navigator.credentials &&
               typeof navigator.credentials.store === "function") {
      Promise.resolve(navigator.credentials.store(new window.PasswordCredential({
        id: username, password: password
      }))).catch(function () {});
    }
  } catch (_) { /* A disabled or unavailable credential manager must not break login. */ }
  clearPassword();
}


async function bcTryRememberedLogin(){
  try {
    const user=document.getElementById('email'), pass=document.getElementById('password');
    const saved=window.localStorage.getItem(BC_REMEMBERED_USERNAME_KEY);
    const ready=()=>saved && user.value===saved && !window.localStorage.getItem('bc-explicit-logout')
      && !_bcRecoveryMode && !_bcSesionActivaId && !_bcPendingSession && !loginBtn.disabled
      && loginForm.getClientRects().length && !loginForm.dataset.edited && !loginForm.dataset.submitted
      && document.getElementById('bc-remember-access').checked;
    if(!ready())return;
    function enter(){
      if(!ready()||!pass.value)return;
      loginForm.requestSubmit();
    }
    if(pass.value){if(pass.matches?.(':-webkit-autofill'))enter();return;}
    pass.addEventListener('input',()=>{if(pass.matches?.(':-webkit-autofill'))enter();});
    window.addEventListener('bc:saved-filled',enter,{once:true});
    if(window.BcNativeCredentialSave){
      window.BcNativeCredentialSave.postMessage('restore-remembered');
    }else if(navigator.credentials && window.PasswordCredential){
      const credential=await navigator.credentials.get({password:true,mediation:'silent'});
      if(ready() && !pass.value && credential?.id===saved && credential.password){
        pass.value=credential.password;
        enter();
      }
    }
  }catch(_){ /* Manual sign-in remains available. */ }
}
safeInit("login", () => {
  loginForm.addEventListener('beforeinput',event=>{if(event.isTrusted&&event.inputType==='insertText')loginForm.dataset.edited='1';});
  const usuarioInput = document.getElementById("email");
  const usuarioLabel = document.querySelector('label[for="email"]');
  const rememberAccess = document.getElementById("bc-remember-access");
  bcInitRememberAccess(usuarioInput, rememberAccess);
  // A genuine link tap is checked by the native WebView before opening the OS picker.
  // Older installed APKs and the browser do not expose a nonfunctional link.
  if (window.BcNativeCredentialSave && typeof window.BcNativeCredentialSave.postMessage === "function") {
    const anchor = document.getElementById("bc-native-update-login");
    if (anchor && !document.getElementById("bc-native-credentials-login")) {
      const link = document.createElement("a");
      link.id = "bc-native-credentials-login";
      link.className = "login-utility";
      link.href = "/__bc_native_credentials__";
      link.textContent = "Usar credenciales guardadas";
      anchor.before(link);
    }
  }
  if (window.BcNativeAutofill && !window.BcNativeCredentialSave) {
    const hint = document.querySelector(".bc-remember-help");
    if (hint) hint.textContent = "Para guardar contraseñas con el gestor seguro, actualiza también la APK firmada de BattleCruiser (sin desinstalar). El usuario se recuerda en este dispositivo.";
  }
  if (usuarioInput) {
    usuarioInput.type = "text";
    usuarioInput.autocomplete = "username";
    usuarioInput.placeholder = "Usuario o correo";
    usuarioInput.removeAttribute("inputmode");
  }
  if (usuarioLabel) usuarioLabel.textContent = "Usuario o correo";

  loginForm.addEventListener("submit", async (e) => {
    loginForm.dataset.submitted="1";
    e.preventDefault();
    loginError.textContent = "";
    loginBtn.disabled = true;
    showLoading();
    loginBtn.textContent = "Entrando...";

    const nombreUsuario = usuarioInput ? usuarioInput.value.trim() : "";
    const password = document.getElementById("password").value;
    let rememberGate = null;
    let committedSession = null;

    try {
      if (!nombreUsuario) {
        loginError.textContent = "Escribe tu usuario.";
        return;
      }

      if (!navigator.onLine && typeof window.bcOfflineLogin === "function" &&
          await window.bcOfflineLogin(nombreUsuario, password)) {
        bcRememberIdentifier(nombreUsuario, rememberAccess);
        return;
      }
      let respuestaLogin;
      try {
        const controller = typeof AbortController === "function" ? new AbortController() : null;
        const timeoutId = controller ? window.setTimeout(function () { controller.abort(); }, 8000) : null;
        try {
          respuestaLogin = await fetch(bcUsernameLoginEndpoint(), {
            method: "POST",
            headers: { apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json" },
            body: JSON.stringify({ username: nombreUsuario, password }),
            cache: "no-store",
            signal: controller ? controller.signal : undefined,
          });
        } finally { if (timeoutId) window.clearTimeout(timeoutId); }
      } catch (errorRed) {
        if (typeof window.bcOfflineLogin === "function" && await window.bcOfflineLogin(nombreUsuario, password)) {
        bcRememberIdentifier(nombreUsuario, rememberAccess);
        return;
      }
        loginError.textContent = "No se pudo conectar al servicio de acceso. Comprueba la red o usa el acceso local de este dispositivo si ya fue preparado.";
        return;
      }

      const resultadoLogin = await respuestaLogin.json().catch(() => null);
      if (respuestaLogin.status === 401) {
        loginError.textContent = "Usuario o contraseña incorrectos.";
        return;
      }
      if (respuestaLogin.status === 429) {
        loginError.textContent = "Demasiados intentos. Espera unos minutos y vuelve a probar.";
        return;
      }
      if (!respuestaLogin.ok || !resultadoLogin?.session?.access_token || !resultadoLogin?.session?.refresh_token) {
        if (respuestaLogin.status >= 500 && typeof window.bcOfflineLogin === "function" &&
            await window.bcOfflineLogin(nombreUsuario, password)) {
        bcRememberIdentifier(nombreUsuario, rememberAccess);
        return;
      }
        loginError.textContent = (!navigator.onLine || respuestaLogin.status >= 500)
          ? "El servicio de acceso no está disponible temporalmente. Intenta de nuevo en un momento."
          : "Usuario o contraseña incorrectos.";
        return;
      }

      // setSession emits SIGNED_IN before its promise settles. Hold the visual
      // transition so the native manager can still see the original form fields.
      rememberGate = bcBeginNativeRememberGate(resultadoLogin.session, rememberAccess);
      const { error: errorSesion } = await client.auth.setSession({
        access_token: resultadoLogin.session.access_token,
        refresh_token: resultadoLogin.session.refresh_token,
      });
      if (errorSesion) {
        loginError.textContent = "No se pudo establecer la sesión. Intenta nuevamente.";
        return;
      }
      committedSession = resultadoLogin.session;
      try{window.localStorage.removeItem("bc-explicit-logout");}catch(_){}
      const passwordField = document.getElementById("password");
      // Abort the save if a concurrent sign-out or account transition invalidated it.
      if (rememberGate && _bcNativeRememberGate !== rememberGate) {
        if (passwordField && passwordField.value === password) passwordField.value = "";
        return;
      }
      await bcRememberLoginAccess(nombreUsuario, password, rememberAccess, function () {
        if (passwordField && passwordField.value === password) passwordField.value = "";
      });
      window.__BC_OFFLINE_AUTH__ = false;
      window.__BC_OFFLINE_AUTH_USER_ID__ = null;
      bcFinishNativeRememberGate(rememberGate, committedSession);
      if (typeof window.bcOfflineRememberCredentials === "function" &&
          resultadoLogin.session.user && resultadoLogin.session.user.id) {
        try { await window.bcOfflineRememberCredentials(nombreUsuario, password, resultadoLogin.session.user.id); }
        catch (offlineSaveError) { console.warn("[BattleCruiser] No se pudo preparar el acceso offline en este dispositivo:", offlineSaveError); }
      }
    } catch (e) {
      loginError.textContent = "Sin conexión o la red está lenta ahora mismo. Intenta de nuevo en un momento.";
      console.error("[Battlecruiser] (login) excepción inesperada", e);
    } finally {
      bcFinishNativeRememberGate(rememberGate, committedSession);
      hideLoading();
      loginBtn.disabled = false;
      loginBtn.textContent = "Entrar";
    }
  });
});

// Recuperación dirigida a Administración: nunca se envía un enlace de cambio a la dependienta.
safeInit("password-recovery-request", () => {
  const recoveryBtn = document.getElementById("password-recovery-request-btn");
  const recoveryMsg = document.getElementById("password-recovery-msg");
  const usuarioInput = document.getElementById("email");
  if (!recoveryBtn || !recoveryMsg || !usuarioInput) return;

  recoveryBtn.addEventListener("click", async () => {
    const identifier = usuarioInput.value.trim();
    recoveryMsg.className = "msg";
    recoveryMsg.textContent = "";

    if (!identifier || identifier.length > 120) {
      recoveryMsg.className = "msg error";
      recoveryMsg.textContent = "Escribe tu nombre de usuario para solicitar la recuperación.";
      usuarioInput.focus();
      return;
    }

    recoveryBtn.disabled = true;
    recoveryBtn.textContent = "Enviando solicitud…";
    try {
      const response = await fetch(bcPasswordRecoveryEndpoint(), {
        method: "POST",
        headers: { apikey: SUPABASE_ANON_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ action: "request", identifier: identifier }),
        cache: "no-store",
      });
      if (response.status === 429) {
        recoveryMsg.className = "msg error";
        recoveryMsg.textContent = "Demasiadas solicitudes. Espera unos minutos y vuelve a probar.";
        return;
      }
      if (!response.ok) throw new Error("RECOVERY_REQUEST_FAILED");

      recoveryMsg.className = "msg";
      recoveryMsg.textContent = "Solicitud registrada. Se intentará enviar un aviso al correo maestro y la solicitud quedará en la cola de Administración. La contraseña solo podrá restablecerse después de su autorización.";
    } catch (error) {
      recoveryMsg.className = "msg error";
      recoveryMsg.textContent = "No se pudo registrar la solicitud ahora mismo. Comprueba la conexión e inténtalo de nuevo.";
      console.error("[BattleCruiser] password recovery request failed");
    } finally {
      recoveryBtn.disabled = false;
      recoveryBtn.textContent = "Enviar solicitud a Administración";
    }
  });
});

safeInit("logout", () => {
  logoutBtn.addEventListener("click", async () => {
    try{window.localStorage.setItem("bc-explicit-logout","1");}catch(_){}
    if (typeof resetearNavegacionParaNuevaSesion === "function") resetearNavegacionParaNuevaSesion();
    if (typeof limpiarContextoUsuario === "function") limpiarContextoUsuario();
    if (userEmailEl) userEmailEl.textContent = "";
    _bcSesionActivaId = null;
    _bcPendingSession = null;
    const passwordField = document.getElementById("password");
    if (passwordField) passwordField.value = "";
    await client.auth.signOut();
  });
});

safeInit("nuevo-usuario", () => {
  const form = document.getElementById("form-nuevo-usuario");
  const msgEl = document.getElementById("msg-nuevo-usuario");
  if (!form || !msgEl) return;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    msgEl.textContent = "";
    const nombre = document.getElementById("nuevo-usuario-nombre").value.trim();
    const email = document.getElementById("nuevo-usuario-email").value.trim();
    const password = document.getElementById("nuevo-usuario-password").value;

    if (!nombre) {
      msgEl.textContent = "El nombre es obligatorio.";
      return;
    }
    if (password.length < 6) {
      msgEl.textContent = "La contraseña debe tener al menos 6 caracteres.";
      return;
    }

    showLoading();
    try {
      const clienteTemporal = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      const { data, error } = await clienteTemporal.auth.signUp({ email, password });
      if (error) {
        msgEl.textContent = "Error al crear usuario: " + (error.message || "Error desconocido");
        console.error("[BattleCruiser] (nuevo-usuario)", error);
        return;
      }

      const nuevoId = data && data.user && data.user.id;
      if (!nuevoId) {
        msgEl.textContent = "El usuario se creó en autenticación, pero no se recibió su id. Contactá soporte técnico antes de reintentar.";
        console.error("[BattleCruiser] (nuevo-usuario) signUp sin data.user.id", data);
        return;
      }

      const { error: errorPerfil } = await client.rpc("crear_usuario_interno", { p_id: nuevoId, p_nombre: nombre });
      if (errorPerfil) {
        msgEl.textContent = "El usuario se creó en autenticación, pero falló al crear su perfil interno (" + (errorPerfil.message || "error desconocido") + "). Contactá soporte técnico antes de reintentar con el mismo correo.";
        console.error("[Battlecruiser] (nuevo-usuario) crear_usuario_interno", errorPerfil);
        return;
      }

      msgEl.textContent = "Usuario creado correctamente. Asignale un rol en la lista de usuarios. Si la confirmación de email está activada en el proyecto, deberá confirmar su correo antes de poder entrar.";
      form.reset();
      if (typeof refrescarUsuarios === "function") refrescarUsuarios();
    } catch (e) {
      msgEl.textContent = "Ocurrió un error inesperado al crear el usuario (" + (e && e.message ? e.message : "error desconocido") + "). No se pudo confirmar si quedó creado — revisá la lista antes de reintentar.";
      console.error("[BattleCruiser] (nuevo-usuario) excepción inesperada", e);
    } finally {
      hideLoading();
    }
  });
});

// Wait for the exact installing worker to finish. update() only starts/checks
// the install; returning while it is downloading must not hide the update.
function compararVersionesPWA(candidate, current) {
  function parse(value) {
    if (typeof value !== "string") return null;
    var parts = value.trim().split(".");
    if (parts.length < 2 || parts.length > 4) return null;
    var numbers = parts.map(function(part) {
      if (!/^\d+$/.test(part)) return NaN;
      return Number(part);
    });
    return numbers.some(function(number) { return !Number.isFinite(number); }) ? null : numbers;
  }
  var next = parse(candidate), live = parse(current);
  if (!next || !live) return null;
  var length = Math.max(next.length, live.length);
  for (var i = 0; i < length; i += 1) {
    var a = next[i] || 0, b = live[i] || 0;
    if (a > b) return 1;
    if (a < b) return -1;
  }
  return 0;
}

function clasificarEstadoActualizacionPWA(documentVersion, publishedVersion, activeVersion, waitingVersion) {
  if (compararVersionesPWA(documentVersion, documentVersion) === null ||
      compararVersionesPWA(publishedVersion, publishedVersion) === null ||
      compararVersionesPWA(activeVersion, activeVersion) === null) return "unknown-version";
  var serverVsPage = compararVersionesPWA(publishedVersion, documentVersion);
  if (serverVsPage < 0) return "server-behind-page";
  if (serverVsPage > 0) {
    if (waitingVersion === publishedVersion) return "waiting-update";
    if (activeVersion === publishedVersion) return "reload-page";
    return "update-installation-failed";
  }
  if (waitingVersion && waitingVersion !== publishedVersion &&
      compararVersionesPWA(waitingVersion, publishedVersion) > 0) return "waiting-version-mismatch";
  if (activeVersion !== publishedVersion) {
    if (waitingVersion === publishedVersion) return "waiting-update";
    return "active-worker-mismatch";
  }
  return "current";
}

function leerVersionDelWorker(worker, timeoutMs) {
  return new Promise(function(resolve) {
    if (!worker || typeof MessageChannel === "undefined") { resolve(null); return; }
    var channel = new MessageChannel();
    var settled = false;
    var timer = setTimeout(function() { finish(null); }, Number(timeoutMs) || 2500);
    function finish(value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { channel.port1.close(); } catch (_) {}
      try { channel.port2.close(); } catch (_) {}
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

async function leerVersionPublicada(scriptURL) {
  var probeURL = new URL(scriptURL, window.location.href);
  if (probeURL.origin !== window.location.origin) throw new Error("El Service Worker registrado pertenece a otro origen.");
  probeURL.search = "";
  probeURL.hash = "";
  probeURL.searchParams.set("bc_update_probe", String(Date.now()) + "-" + Math.random().toString(36).slice(2));
  var response = await fetch(probeURL.href, {
    method: "GET",
    cache: "no-store",
    credentials: "same-origin",
    headers: {
      "Cache-Control": "no-cache, no-store, max-age=0",
      "Pragma": "no-cache"
    }
  });
  if (!response || !response.ok) throw new Error("El servidor no permitió leer la versión publicada del Service Worker.");
  var source = await response.text();
  var match = source.match(/(?:var|let|const)\s+BC_SW_VERSION\s*=\s*["']([^"']+)["']/);
  if (!match) throw new Error("La respuesta del servidor no contiene una versión reconocible del Service Worker.");
  return match[1];
}

// Installation failures are errors; a missing waiting worker is never "up to date".
function esperarServiceWorkerListo(registration, timeoutMs) {
  return new Promise(function(resolve, reject) {
    var settled = false;
    var worker = registration.installing || null;
    var timer = setTimeout(function() {
      finish(new Error("La descarga del Service Worker superó el tiempo de espera."));
    }, Number(timeoutMs) || 45000);
    function finish(error, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (worker) worker.removeEventListener("statechange", inspect);
      if (registration.removeEventListener) registration.removeEventListener("updatefound", inspect);
      if (error) reject(error);
      else resolve(value || null);
    }
    function attach(candidate) {
      if (!candidate || candidate === worker) return;
      if (worker) worker.removeEventListener("statechange", inspect);
      worker = candidate;
      worker.addEventListener("statechange", inspect);
    }
    function inspect() {
      if (!worker && registration.installing) attach(registration.installing);
      if (!worker) return;
      if (worker.state === "installed" && registration.waiting === worker) finish(null, worker);
      else if (worker.state === "activated") finish(null, null);
      else if (worker.state === "redundant") finish(new Error("El navegador rechazó la instalación del nuevo Service Worker."));
    }
    registration.addEventListener("updatefound", inspect);
    if (worker) worker.addEventListener("statechange", inspect);
    inspect();
  });
}

async function actualizarApp(btn) {
  const original = btn?.textContent || "Comprobar actualizaciones";
  const status = function(message) { if (btn) btn.textContent = message; };
  if (btn) btn.disabled = true;
  try {
    if (!navigator.onLine) throw new Error("Sin conexión; se conserva la versión y todos los datos locales.");
    if (!("serviceWorker" in navigator)) throw new Error("Este navegador no permite actualizar el Service Worker.");
    var registration = await navigator.serviceWorker.getRegistration();
    if (!registration) {
      var initialURL = new URL("./service-worker.js", window.location.href);
      registration = await navigator.serviceWorker.register(initialURL.href, { updateViaCache: "none" });
    }
    if (!registration) throw new Error("No se encontró ni se pudo registrar el Service Worker.");

    var existingWorker = registration.active || registration.waiting || registration.installing;
    var scriptURL = existingWorker && existingWorker.scriptURL
      ? existingWorker.scriptURL
      : new URL("service-worker.js", registration.scope).href;
    status("Consultando la versión publicada…");
    var publishedVersion = await leerVersionPublicada(scriptURL);
    var documentVersion = String(window.__BC_VERSION__ || "");
    if (compararVersionesPWA(documentVersion, documentVersion) === null) {
      throw new Error("La versión de esta pantalla no está identificada; no se declarará actualizada.");
    }

    // A release-specific script URL prevents reuse of an obsolete cached SW script URL.
    var releaseURL = new URL(scriptURL, window.location.href);
    releaseURL.search = "";
    releaseURL.hash = "";
    releaseURL.searchParams.set("bc_release", publishedVersion);
    status("Preparando actualización " + publishedVersion + "…");
    registration = await navigator.serviceWorker.register(releaseURL.href, {
      scope: registration.scope,
      updateViaCache: "none"
    });

    if (registration.installing) {
      status("Descargando " + publishedVersion + "…");
      await esperarServiceWorkerListo(registration, 60000);
    } else {
      await registration.update();
      if (registration.installing) {
        status("Descargando " + publishedVersion + "…");
        await esperarServiceWorkerListo(registration, 60000);
      }
    }

    var waiting = registration.waiting;
    var waitingVersion = waiting ? await leerVersionDelWorker(waiting) : null;
    var activeVersion = registration.active ? await leerVersionDelWorker(registration.active) : null;
    var state = clasificarEstadoActualizacionPWA(documentVersion, publishedVersion, activeVersion, waitingVersion);

    if (state === "waiting-update") {
      if (typeof window.confirm === "function" &&
          !window.confirm("La versión " + publishedVersion + " está descargada. Aplicarla recargará BattleCruiser, sin borrar los datos locales. ¿Actualizar ahora?")) {
        status("Versión " + publishedVersion + " descargada; actualización pendiente.");
        return true;
      }
      status("Aplicando " + publishedVersion + "…");
      waiting.postMessage({ type: "SKIP_WAITING" });
      await new Promise(function(resolve, reject) {
        var timer = setTimeout(function() {
          if (waiting) waiting.removeEventListener("statechange", inspect);
          reject(new Error("La nueva versión no terminó de activarse."));
        }, 20000);
        function inspect() {
          if (waiting.state === "activated") {
            clearTimeout(timer);
            waiting.removeEventListener("statechange", inspect);
            resolve();
          } else if (waiting.state === "redundant") {
            clearTimeout(timer);
            waiting.removeEventListener("statechange", inspect);
            reject(new Error("La actualización fue reemplazada antes de activarse."));
          }
        }
        waiting.addEventListener("statechange", inspect);
        inspect();
      });
      window.location.reload();
      return true;
    }

    if (state === "reload-page") {
      if (typeof window.confirm === "function" &&
          !window.confirm("La versión " + publishedVersion + " ya está instalada. Recargar abrirá esa versión; los datos locales se conservan. ¿Recargar ahora?")) {
        status("Versión " + publishedVersion + " instalada; falta recargar la pantalla.");
        return true;
      }
      status("Abriendo " + publishedVersion + "…");
      window.location.reload();
      return true;
    }

    if (state === "current") {
      status("Actualizado · versión " + publishedVersion);
      return true;
    }
    if (state === "update-installation-failed") {
      throw new Error("El servidor publica " + publishedVersion + ", pero el navegador mantiene " +
        (activeVersion || "un Service Worker sin versión") + " y no instaló la actualización.");
    }
    if (state === "active-worker-mismatch") {
      throw new Error("La pantalla y el Service Worker no coinciden. Activo: " +
        (activeVersion || "desconocido") + "; servidor: " + publishedVersion + ".");
    }
    if (state === "waiting-version-mismatch") {
      throw new Error("El navegador descargó " + (waitingVersion || "una versión desconocida") +
        " en lugar de la versión publicada " + publishedVersion + ".");
    }
    if (state === "server-behind-page") {
      throw new Error("El servidor anuncia " + publishedVersion + ", inferior a la pantalla " + documentVersion + ".");
    }
    throw new Error("No se pudo verificar la versión activa. Activa: " +
      (activeVersion || "desconocida") + "; publicada: " + publishedVersion + ".");
  } catch (error) {
    console.warn("[BattleCruiser] Verificación/actualización PWA incompleta:", error);
    status("No se pudo actualizar · " + String(error && error.message || "error").slice(0, 110));
    return false;
  } finally {
    if (btn) {
      btn.disabled = false;
      setTimeout(function() {
        if (btn.isConnected) btn.textContent = original;
      }, 7000);
    }
  }
}

safeInit("actualizar-app-login", () => {
  const btn = document.getElementById("update-app-btn-login");
  if (btn) btn.addEventListener("click", () => actualizarApp(btn));
});

safeInit("actualizar-app", () => {
  const updateAppBtn = document.getElementById("bc-pwa-update-btn");
  if (updateAppBtn) updateAppBtn.addEventListener("click", () => actualizarApp(updateAppBtn));
});

const OJO_ABIERTO_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
const OJO_TACHADO_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 20c-7 0-11-7-11-7a20.6 20.6 0 0 1 5.06-5.94M9.9 4.24A10.94 10.94 0 0 1 12 4c7 0 11 7 11 7a20.6 20.6 0 0 1-2.16 3.19M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

safeInit("ojito-contraseña", () => {
  document.querySelectorAll(".pass-toggle").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetId = btn.dataset.target;
      const input = document.getElementById(targetId);
      if (!input) return;
      const mostrando = input.type === "text";
      const ahoraVisible = !mostrando;
      input.type = ahoraVisible ? "text" : "password";
      btn.setAttribute("aria-label", ahoraVisible ? "Ocultar contraseña" : "Mostrar contraseña");
      btn.classList.toggle("activo", ahoraVisible);
      btn.innerHTML = ahoraVisible ? OJO_TACHADO_SVG : OJO_ABIERTO_SVG;
    });
  });
});

safeInit("menu-ajustes", () => {
  // The legacy header Ajustes dropdown was removed. Do not bind if an older shell
  // or a future controlled rollback omits either element.
  const ajustesBtn = document.getElementById("ajustes-btn");
  const ajustesMenu = document.getElementById("ajustes-menu");
  if (!ajustesBtn || !ajustesMenu) return;

  ajustesBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    ajustesMenu.classList.toggle("hidden");
  });
  document.addEventListener("click", (e) => {
    if (!ajustesMenu.classList.contains("hidden") && !ajustesMenu.contains(e.target) && e.target !== ajustesBtn) {
      ajustesMenu.classList.add("hidden");
    }
  });
});

safeInit("cambiar-contraseña", () => {
  const changePassBtn = document.getElementById("change-pass-btn");
  const passPanel = document.getElementById("pass-panel");
  const passCancelBtn = document.getElementById("pass-cancel-btn");
  const formPass = document.getElementById("form-pass");
  const ajustesMenu = document.getElementById("ajustes-menu");

  // Password change is now opened from Mi Cuenta, not the removed legacy header button.
  if (changePassBtn && passPanel) {
    changePassBtn.addEventListener("click", () => {
      passPanel.classList.toggle("hidden");
      if (ajustesMenu) ajustesMenu.classList.add("hidden");
    });
  }

  if (passCancelBtn && formPass && passPanel) {
    passCancelBtn.addEventListener("click", () => {
      formPass.reset();
      const message = document.getElementById("msg-pass");
      if (message) message.textContent = "";
      passPanel.classList.add("hidden");
    });
  }

  if (formPass) formPass.addEventListener("submit", async (e) => {
    e.preventDefault();
    const nueva = document.getElementById("pass-new").value;
    const confirmar = document.getElementById("pass-confirm").value;
    const submitBtn = formPass.querySelector("button[type='submit']");

    if (nueva !== confirmar) {
      setMsg("msg-pass", "Las contraseñas no coinciden.", false);
      return;
    }
    const minimo = _bcMandatoryPasswordChange ? 10 : 6;
    if (nueva.length < minimo) {
      setMsg("msg-pass", _bcMandatoryPasswordChange
        ? "Tu contraseña personal debe tener al menos 10 caracteres."
        : "La contraseña debe tener al menos 6 caracteres.", false);
      return;
    }

    const { data: sesionActual } = await client.auth.getSession();
    if (!sesionActual.session) {
      setMsg("msg-pass", "Se perdió la sesión — cerrá sesión y volvé a entrar antes de cambiar la contraseña.", false);
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = "Guardando...";

    const { data, error } = await client.auth.updateUser({ password: nueva });

    submitBtn.disabled = false;
    submitBtn.textContent = "Guardar contraseña";

    if (error) {
      console.error("[Battlecruiser] updateUser password error:", error);
      setMsg("msg-pass", "No se pudo cambiar: " + explicarError(error, "cambiar contraseña"), false);
      return;
    }
    console.log("[Battlecruiser] Contraseña actualizada para:", data.user && data.user.email);
    if (_bcMandatoryPasswordChange) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Verificando contraseña…";
      const finalized = await bcCompletarCambioObligatorio(nueva);
      if (!finalized) {
        submitBtn.disabled = false;
        submitBtn.textContent = "Guardar mi contraseña";
        setMsg("msg-pass", "La contraseña se actualizó, pero no pudimos verificarla todavía. Comprueba la conexión y vuelve a guardar; no cierres esta pantalla.", false);
        return;
      }
      bcCerrarFormularioCambioObligatorio();
      formPass.reset();
      setMsg("msg-pass", "Contraseña personal guardada. Ya puedes continuar.", true);
      return;
    }
    setMsg("msg-pass", "Contraseña actualizada. Ya podés usarla la próxima vez que entres.", true);
    if (_bcRecoveryMode) {
      _bcRecoveryMode = false;
      const heading = passPanel.querySelector("h3");
      if (heading) heading.textContent = "Contraseña actualizada";
      const resetBtn = formPass.querySelector("button[type='submit']");
      if (resetBtn) resetBtn.textContent = "Guardar contraseña";
      try { window.history.replaceState({}, document.title, window.location.pathname); } catch (_) {}
    }
    formPass.reset();
  });
});

if ("serviceWorker" in navigator && (location.protocol === "http:" || location.protocol === "https:")) {
  // Start registration as soon as Auth is parsed. Waiting for window.load lets optional
  // dynamic modules delay installation and leaves first-time PWA visits uncontrolled.
  var bcServiceWorkerRegistrationPromise = null;
  function bcRegisterServiceWorker() {
    if (bcServiceWorkerRegistrationPromise) return bcServiceWorkerRegistrationPromise;
    var bcReleaseMeta = document.querySelector('meta[name="bc-app-version"]');
    var bcReleaseVersion = bcReleaseMeta && bcReleaseMeta.content ? String(bcReleaseMeta.content) : "";
    var bcServiceWorkerURL = new URL("./service-worker.js", window.location.href);
    if (bcReleaseVersion) bcServiceWorkerURL.searchParams.set("bc_release", bcReleaseVersion);
    bcServiceWorkerRegistrationPromise = navigator.serviceWorker.register(bcServiceWorkerURL.href, { updateViaCache: "none" }).then(function(registration) {
      var watchedWorkers = new WeakSet();
      function announceWaiting() {
        if (!registration.waiting || !navigator.serviceWorker.controller) return;
        window.dispatchEvent(new CustomEvent("bc:pwa-update-ready", {
          detail: { registration: registration }
        }));
      }
      function watchInstalling(worker) {
        if (!worker || watchedWorkers.has(worker)) return;
        watchedWorkers.add(worker);
        worker.addEventListener("statechange", function() {
          if (worker.state === "installed") announceWaiting();
        });
        // register() may resolve after updatefound already fired. Inspect the
        // current worker immediately instead of listening only for future events.
        if (worker.state === "installed") announceWaiting();
      }
      registration.addEventListener("updatefound", function() {
        watchInstalling(registration.installing);
      });
      watchInstalling(registration.installing);
      announceWaiting();
      // A lightweight, non-blocking check prevents an HTTP-cached SW script hiding a release.
      registration.update().then(function() {
        watchInstalling(registration.installing);
        announceWaiting();
      }).catch(function() {});
      return registration;
    }).catch(function(error) {
      bcServiceWorkerRegistrationPromise = null;
      console.warn("[Battlecruiser] No se pudo comprobar la actualización PWA:", error);
      return null;
    });
    return bcServiceWorkerRegistrationPromise;
  }
  bcRegisterServiceWorker();
}

safeInit("escape-cierra-paneles", () => {
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const ajustesMenu = document.getElementById("ajustes-menu");
    const passPanel = document.getElementById("pass-panel");
    if (ajustesMenu && !ajustesMenu.classList.contains("hidden")) {
      ajustesMenu.classList.add("hidden");
    }
    if (passPanel && !passPanel.classList.contains("hidden")) {
      passPanel.classList.add("hidden");
    }
    if (typeof window._battlecruiserCerrarMenuLateral === "function") {
      window._battlecruiserCerrarMenuLateral();
    }
  });
});

safeInit("bloqueo-scroll-numeros", () => {
  document.querySelectorAll('input[type="number"]').forEach((input) => {
    input.addEventListener("wheel", () => input.blur(), { passive: true });
  });
});
