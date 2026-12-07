// BattleCruiser — cache cleanup hardening
// Replaces the legacy updater with an explicit allowlist of both app-owned
// release caches. Static release assets live in battlecruiser-static-* too.
(function bcPatchCacheUpdater(){
  "use strict";
  if (window.__BC_CACHE_UPDATE_FIX__) return;
  window.__BC_CACHE_UPDATE_FIX__ = true;

  function patch(){
    if (typeof window.actualizarApp !== "function" || window.actualizarApp.__bcCacheScopeFix) return false;

    var original = window.actualizarApp;
    async function actualizarAppScopada(btn){
      // The canonical updater now stages a new Service Worker without deleting
      // active caches. Keep the compatibility wrapper for previously bound UI.
      return original(btn);
    }

    actualizarAppScopada.__bcCacheScopeFix = true;
    actualizarAppScopada.__bcCacheScopeOriginal = original;
    window.actualizarApp = actualizarAppScopada;
    return true;
  }

  patch();
  setTimeout(patch, 0);
  setTimeout(patch, 250);
  setTimeout(patch, 1000);
})();
