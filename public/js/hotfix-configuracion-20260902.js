// BattleCruiser — Android and desktop scroll fallback for long sections (v20261228.1)
(function () {
  "use strict";
  if (window.__BCConfigMove20260902) return;
  window.__BCConfigMove20260902 = true;

  function installStyles() {
    if (document.getElementById("bc-config-unified-css")) return;
    var style = document.createElement("style");
    style.id = "bc-config-unified-css";
    style.textContent =
      ".bc-config-scroll-region{min-height:0!important;overscroll-behavior-y:contain;touch-action:pan-y}" +
      "@media(max-width:759px){" +
      "html.bc-config-scroll-unlocked,body.bc-config-scroll-unlocked{height:auto!important;min-height:100%!important;max-height:none!important;overflow-x:hidden!important;overflow-y:auto!important;touch-action:pan-y}" +
      "body.bc-config-scroll-unlocked #app-shell.visible{height:auto!important;min-height:100vh!important;max-height:none!important;overflow:visible!important}" +
      "body.bc-config-scroll-unlocked #app-shell.visible>main.main-content{height:auto!important;min-height:0!important;max-height:none!important;overflow:visible!important}" +
      "body.bc-config-scroll-unlocked .tab-panel.bc-config-scroll-region{display:block!important;box-sizing:border-box;height:auto!important;min-height:0!important;max-height:calc(100vh - 240px)!important;max-height:calc(100dvh - 240px)!important;overflow-x:hidden!important;overflow-y:auto!important;overscroll-behavior-y:contain;-webkit-overflow-scrolling:touch;touch-action:pan-y;padding-bottom:max(20px,env(safe-area-inset-bottom))}" +
      "}" +
      "@media(min-width:760px){" +
      "#app-shell.visible>main.main-content{min-height:0!important;overflow-x:hidden!important;overflow-y:auto!important;overscroll-behavior-y:contain}" +
      "#app-shell.visible>main.main-content>.tab-panel.visible.bc-config-scroll-region{height:auto!important;min-height:0!important;max-height:none!important;overflow:visible!important}" +
      "}";
    document.head.appendChild(style);
  }

  function releaseScrollLock() {
    if (!document.body) return;
    // Clear stale drawer state so a previous cached UI cannot keep the page locked.
    document.body.classList.remove("bc-aj-open");
    var legacyPanel = document.getElementById("bc-aj-panel");
    if (legacyPanel && legacyPanel.parentNode) legacyPanel.parentNode.removeChild(legacyPanel);
    var legacyBackdrop = document.getElementById("bc-aj-backdrop");
    if (legacyBackdrop && legacyBackdrop.parentNode) legacyBackdrop.parentNode.removeChild(legacyBackdrop);
    var sections = ["config", "conectividad", "preferencias"].map(function (name) {
      return document.getElementById("tab-" + name);
    }).filter(Boolean);
    var active = sections.find(function (tab) { return tab.classList.contains("visible"); });
    var mobile = typeof window.matchMedia === "function" && window.matchMedia("(max-width: 759px)").matches;
    var enabled = !!active && mobile;
    document.body.classList.toggle("bc-config-scroll-unlocked", enabled);
    if (document.documentElement) document.documentElement.classList.toggle("bc-config-scroll-unlocked", enabled);
    sections.forEach(function (tab) {
      // Mark the active section at every viewport size. Mobile uses an inner
      // touch-scroll region; desktop scrolls the main content container.
      var activeSection = !!active && tab === active;
      tab.classList.toggle("bc-config-scroll-region", activeSection);
      if (activeSection && !tab.hasAttribute("tabindex")) tab.setAttribute("tabindex", "0");
      if (!activeSection && tab.getAttribute("tabindex") === "0") tab.removeAttribute("tabindex");
    });
  }

  installStyles();
  document.addEventListener("click", function (event) {
    var trigger = event.target && event.target.closest ? event.target.closest("[data-tab]") : null;
    if (trigger) window.setTimeout(releaseScrollLock, 0);
  }, true);
  window.addEventListener("pageshow", releaseScrollLock);
  window.addEventListener("resize", releaseScrollLock);
  window.addEventListener("orientationchange", releaseScrollLock);
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", releaseScrollLock, { once: true });
  else releaseScrollLock();
})();
