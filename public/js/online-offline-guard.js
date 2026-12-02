// ==== BattleCruiser · online/offline guard ====
// FASE 1: endurecimiento de conectividad SIN reescribir withCache/ejecutarOperacion
// (esas capas ahora tienen timeout en network-core.js / offline.js).
// Reutiliza IndexedDB, withCache(), ejecutarOperacion(), sincronizarCola() e indicador existentes.
(function () {
  "use strict";

  if (window.__bcOnlineOfflineGuardF1) return;
  window.__bcOnlineOfflineGuardF1 = true;

  // network-core.js owns the backend health probe and its retry hysteresis.
  // This guard only requests that shared probe on resume/connectivity changes.
  var UMBRAL_VISIBILIDAD_MS = 15000;
  var ultimoSondeo = 0;
  var sondeoEnCurso = false;

  function errorEsRed(error) {
    if (typeof esErrorTimeout === "function" && esErrorTimeout(error)) return true;
    if (typeof esErrorDeRed === "function") return esErrorDeRed(error);
    var msg = String((error && (error.message || error.code)) || error || "").toLowerCase();
    return !navigator.onLine || /failed to fetch|fetch failed|networkerror|network request failed|load failed|timeout|err_internet_disconnected|err_network|aborterror|network|network_timeout/.test(msg);
  }

  var esErrorDeRedOriginal = window.esErrorDeRed;
  window.esErrorDeRed = function (error) {
    if (typeof esErrorTimeout === "function" && esErrorTimeout(error)) return true;
    if (!navigator.onLine) return true;
    var msg = String((error && (error.message || error.code || error.name)) || error || "").toLowerCase();
    if (/aborterror|network|failed to fetch|fetch failed|load failed|timeout|err_internet_disconnected|err_network|dns|enotfound|econn|connection reset|connection refused|network_timeout/.test(msg)) return true;
    return esErrorDeRedOriginal ? esErrorDeRedOriginal(error) : errorEsRed(error);
  };

  async function comprobarBackendReal() {
    if (!navigator.onLine) {
      if (typeof marcarConectividadReal === "function") marcarConectividadReal("offline");
      return false;
    }
    if (sondeoEnCurso) return typeof _conectividadReal !== "undefined" && _conectividadReal === "online";
    sondeoEnCurso = true;
    try {
      if (typeof window.sondearBackend !== "function") {
        // Do not replace the authoritative state with a weaker Auth /user probe.
        return typeof _conectividadReal !== "undefined" && _conectividadReal === "online";
      }
      // Share the single health check that requires three consecutive failures
      // before declaring a backend outage. Transient Auth hiccups do not fight
      // the centralized connectivity state.
      return (await window.sondearBackend()) === true;
    } catch (e) {
      if (!navigator.onLine && typeof marcarConectividadReal === "function") {
        marcarConectividadReal("offline");
      }
      return false;
    } finally {
      sondeoEnCurso = false;
      ultimoSondeo = Date.now();
    }
  }

  function appShellAuthenticated() {
    var shell = document.getElementById("app-shell");
    return !!(shell && shell.classList.contains("visible"));
  }

  async function recuperarYComprobar() {
    // The login screen has no app session. Avoid polling Auth's /user endpoint
    // anonymously while the user is still entering credentials.
    if (!appShellAuthenticated()) return;
    if (!navigator.onLine) {
      if (typeof marcarConectividadReal === "function") marcarConectividadReal("offline");
      return;
    }
    // network-core.js emits bc:backend-reconnected on a confirmed recovery;
    // offline.js owns the single queue-drain path. Do not start an extra
    // synchronization pass on every status poll.
    await comprobarBackendReal();
  }

  window.addEventListener("offline", function () {
    if (typeof marcarConectividadReal === "function") marcarConectividadReal("offline");
  });

  window.addEventListener("online", function () {
    // Keep the last confirmed state until the shared health check succeeds.
    // Clearing it here creates a false checking/online/offline status flash.
    setTimeout(recuperarYComprobar, 250);
  });

  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible" && Date.now() - ultimoSondeo >= UMBRAL_VISIBILIDAD_MS) {
      recuperarYComprobar();
    }
  });

  // network-core.js already owns the 60-second health watchdog. Avoid a
  // second independent poller that can contradict its connectivity result.
  setTimeout(recuperarYComprobar, 800);
})();
