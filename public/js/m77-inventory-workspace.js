// BattleCruiser M77.5 — Inventario como espacio único; rutas auxiliares fuera del árbol observado.
// Cache contract synchronized: M53 53.20; PWA release remains 9.5.259.
(function () {
  'use strict';
  if (window.__BC_M77_INVENTORY_WORKSPACE__) return;
  window.__BC_M77_INVENTORY_WORKSPACE__ = true;

  var VERSION = '77.5';
  var ORDER = ['productos', 'inventario', 'movimientos'];
  var LABELS = { productos: 'Productos', inventario: 'Inventario', movimientos: 'Movimientos' };
  var state = { mounted: false, view: 'inventario', host: null, inventoryPane: null, nav: null, buttons: {}, productPanel: null, movementPanel: null, original: {}, legacyRouteStorage: null, legacyRouteLocations: {}, permissionObserver: null, navigationObserver: null, touchStart: null, suppressNextClick: false };

  function byId(id) { return document.getElementById(id); }
  function allowed(panel) {
    return !!(panel && panel.getAttribute('data-bc-permiso') === '1' &&
      !panel.hasAttribute('hidden') && !panel.classList.contains('hidden') &&
      !panel.classList.contains('tab-sin-permiso') && panel.style.display !== 'none');
  }
  function rootAllowed() { return allowed(byId('tab-inventario')); }
  function subAllowed(name) {
    if (name === 'inventario') return rootAllowed();
    return allowed(byId(name === 'productos' ? 'tab-productos' : 'tab-movimientos'));
  }
  function rememberLocation(node) {
    if (!node || state.original[node.id]) return;
    state.original[node.id] = { parent: node.parentNode, next: node.nextSibling };
  }
  function restoreLocation(node) {
    var loc = node && state.original[node.id];
    if (!node || !loc || !loc.parent) return;
    var next = loc.next && loc.next.parentNode === loc.parent ? loc.next : null;
    loc.parent.insertBefore(node, next);
  }
  function injectStyles() {
    if (byId('bc-m77-workspace-style')) return;
    var style = document.createElement('style');
    style.id = 'bc-m77-workspace-style';
    style.textContent = [
      '.sidebar-nav .tab-btn.bc-m77-internal-route{display:none!important;visibility:hidden!important;pointer-events:none!important;width:0!important;height:0!important;margin:0!important;padding:0!important}',
      '#tab-inventario.bc-m77-workspace{max-width:1100px!important;min-width:0}',
      '#tab-inventario .bc-m77-workspace-nav{position:sticky;top:-1px;z-index:30;display:grid;grid-template-columns:repeat(auto-fit,minmax(0,1fr));gap:5px;margin:0 0 12px;padding:7px;border:1px solid rgba(212,176,92,.17);border-radius:12px;background:rgba(8,20,17,.96);box-shadow:0 5px 18px rgba(0,0,0,.16);backdrop-filter:blur(10px)}',
      '#tab-inventario .bc-m77-workspace-tab{display:flex;align-items:center;justify-content:center;gap:6px;min-width:0;min-height:40px;padding:8px 7px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--mist);font:600 12px/1.15 Inter,system-ui,sans-serif;cursor:pointer;white-space:nowrap}',
      '#tab-inventario .bc-m77-workspace-tab[aria-selected="true"]{border-color:rgba(212,176,92,.52);background:linear-gradient(180deg,rgba(212,176,92,.2),rgba(212,176,92,.09));color:var(--gold-bright);box-shadow:inset 0 0 0 1px rgba(212,176,92,.08)}',
      '#tab-inventario .bc-m77-workspace-tab:focus-visible{outline:2px solid var(--gold-bright);outline-offset:2px}',
      '#tab-inventario .bc-m77-workspace-tab[hidden]{display:none!important}',
      '#tab-inventario .bc-m77-workspace-content{min-width:0;touch-action:pan-y}',
      '#tab-inventario .bc-m77-workspace-pane{display:none!important;min-width:0}',
      '#tab-inventario .bc-m77-workspace-pane.is-active{display:block!important}',
      '#tab-inventario #tab-productos.bc-m77-workspace-pane.visible,#tab-inventario #tab-movimientos.bc-m77-workspace-pane.visible{display:block!important}',
      '#tab-inventario #tab-productos.bc-m77-workspace-pane,#tab-inventario #tab-movimientos.bc-m77-workspace-pane{max-width:none!important;width:100%;margin:0;padding:0;border:0;background:transparent}',
      '#tab-inventario .bc-m53-hero{margin-bottom:8px!important;padding-bottom:8px!important}',
      '#tab-inventario .bc-m53-metrics{gap:5px!important;margin-bottom:6px!important}',
      '#tab-inventario .bc-m53-metric{padding:6px 8px!important}',
      '#tab-inventario .bc-m53-metric-value{font-size:1.02rem!important;margin-top:2px!important}',
      '#tab-inventario .bc-m53-alerts{gap:5px!important;margin-bottom:6px!important}',
      '#tab-inventario .bc-m53-alert{padding:5px 8px!important;font-size:.7rem!important;border-radius:8px!important}',
      '#tab-inventario #bc-inventory-archive-open{width:auto!important;min-height:30px!important;margin:0!important;padding:5px 9px!important;font-size:10.5px!important}',
      '@media(max-width:640px){#tab-inventario .bc-m77-workspace-nav{margin:0 0 9px;padding:5px;gap:4px}#tab-inventario .bc-m77-workspace-tab{min-height:38px;padding:7px 4px;font-size:11px}#tab-inventario .bc-m53-metrics{grid-template-columns:repeat(4,minmax(0,1fr))!important;gap:4px!important}#tab-inventario .bc-m53-metric{padding:6px 5px!important}#tab-inventario .bc-m53-metric-label{font-size:.55rem!important;letter-spacing:0!important}#tab-inventario .bc-m53-metric-value{font-size:.86rem!important;word-break:normal!important}}',
      '@media(max-width:360px){#tab-inventario .bc-m77-workspace-tab{font-size:10px;gap:3px}#tab-inventario .bc-m53-metric-label{font-size:.51rem!important}}'
    ].join('\n');
    document.head.appendChild(style);
  }
  function moveInventoryRouteToNaturalPosition() {
    var tabs = byId('tabs');
    var inventory = tabs && tabs.querySelector('.tab-btn[data-tab="inventario"]');
    var anchor = tabs && (tabs.querySelector('.tab-btn[data-tab="almacenes"]') || tabs.querySelector('.tab-btn[data-tab="ventas"]') || tabs.querySelector('.tab-btn[data-tab="reportes"]'));
    if (!tabs || !inventory || !anchor || !anchor.parentNode) return;
    // Keep Inventario beside Almacenes in the same navigation group.
    var parent = anchor.parentNode;
    var next = anchor.nextElementSibling;
    if (next !== inventory) parent.insertBefore(inventory, next);
  }
  function ensureLegacyRouteStorage() {
    var storage = byId('bc-m77-legacy-route-storage');
    if (!storage) {
      storage = document.createElement('div');
      storage.id = 'bc-m77-legacy-route-storage';
      storage.hidden = true;
      storage.setAttribute('aria-hidden', 'true');
      storage.style.setProperty('display', 'none', 'important');
      // Keep this outside #tabs so its mutation observer never watches its own
      // hidden bookkeeping container.
      (document.body || document.documentElement).appendChild(storage);
    }
    state.legacyRouteStorage = storage;
    return storage;
  }
  function hideLegacyRoutes() {
    var tabs = byId('tabs');
    if (!tabs) return;
    moveInventoryRouteToNaturalPosition();
    var storage = ensureLegacyRouteStorage();
    if (!storage) return;
    ['productos', 'movimientos'].forEach(function (name) {
      var button = tabs.querySelector('.tab-btn[data-tab="' + name + '"]') ||
        document.querySelector('#bc-m77-legacy-route-storage .tab-btn[data-tab="' + name + '"]');
      if (!button) return;
      if (!state.legacyRouteLocations[name]) {
        state.legacyRouteLocations[name] = { parent: button.parentNode, next: button.nextSibling };
      }
      // Move the legacy routes out of the visible flex column; display:none on the
      // button alone left empty visual slots in some sidebar layouts.
      if (button.parentNode !== storage) storage.appendChild(button);
      if (!button.classList.contains('bc-m77-internal-route')) button.classList.add('bc-m77-internal-route');
      if (button.getAttribute('aria-hidden') !== 'true') button.setAttribute('aria-hidden', 'true');
      if (button.tabIndex !== -1) button.tabIndex = -1;
      if (button.style.getPropertyValue('display') !== 'none' ||
          button.style.getPropertyPriority('display') !== 'important') {
        button.style.setProperty('display', 'none', 'important');
      }
    });
  }
  function restoreLegacyRoutes() {
    var tabs = byId('tabs');
    ['productos', 'movimientos'].forEach(function (name) {
      var button = document.querySelector('#bc-m77-legacy-route-storage .tab-btn[data-tab="' + name + '"]');
      if (!button && tabs) button = tabs.querySelector('.tab-btn[data-tab="' + name + '"]');
      if (!button) return;
      var location = state.legacyRouteLocations[name];
      if (location && location.parent && location.parent.isConnected) {
        var next = location.next && location.next.parentNode === location.parent ? location.next : null;
        location.parent.insertBefore(button, next);
      }
      button.classList.remove('bc-m77-internal-route');
      var panel = byId('tab-' + name);
      var permission = panel && panel.hasAttribute('data-bc-permiso')
        ? panel.getAttribute('data-bc-permiso')
        : button.getAttribute('data-bc-permiso');
      if (permission !== null && button.getAttribute('data-bc-permiso') !== permission) button.setAttribute('data-bc-permiso', permission);
      var permitted = permission === '1' &&
        !button.hasAttribute('hidden') && !button.classList.contains('hidden') &&
        !button.classList.contains('tab-sin-permiso');
      if (permitted) {
        button.style.removeProperty('display');
        button.removeAttribute('aria-hidden');
        if (button.tabIndex !== 0) button.tabIndex = 0;
      } else {
        button.setAttribute('aria-hidden', 'true');
        button.tabIndex = -1;
      }
    });
    if (state.legacyRouteStorage && state.legacyRouteStorage.parentNode) state.legacyRouteStorage.remove();
    state.legacyRouteStorage = null;
    state.legacyRouteLocations = {};
  }
  function showLegacyRoutes() { restoreLegacyRoutes(); }
  function watchSidebarNavigation() {
    var tabs = byId('tabs');
    if (!tabs || state.navigationObserver || typeof MutationObserver !== 'function') return;
    state.navigationObserver = new MutationObserver(function (records) {
      var relevant = records.some(function (record) {
        return record.type === 'childList' || record.attributeName === 'hidden' || record.attributeName === 'data-bc-permiso';
      });
      if (!relevant) return;
      if (state.mounted) hideLegacyRoutes(); else showLegacyRoutes();
    });
    state.navigationObserver.observe(tabs, {
      childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'data-bc-permiso']
    });
    if (state.mounted) hideLegacyRoutes();
  }
  function makeButton(name) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'bc-m77-workspace-tab';
    button.dataset.workspaceView = name;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', name === 'inventario' ? 'bc-m77-view-inventario' : (name === 'productos' ? 'tab-productos' : 'tab-movimientos'));
    button.setAttribute('aria-selected', 'false');
    button.textContent = LABELS[name];
    button.addEventListener('click', function () { setView(name, { history: true, refresh: true }); });
    return button;
  }
  function movePanel(panel, parent, className) {
    if (!panel) return;
    rememberLocation(panel);
    panel.classList.add('bc-m77-workspace-pane');
    panel.classList.remove('visible');
    panel.style.removeProperty('display');
    if (className) panel.classList.add(className);
    parent.appendChild(panel);
  }
  function mount() {
    var root = byId('tab-inventario');
    var products = byId('tab-productos');
    var movements = byId('tab-movimientos');
    if (!rootAllowed() || !root || !products || !movements) return false;
    if (state.mounted && root.contains(products) && root.contains(movements)) {
      updatePermissionState();
      return true;
    }

    rememberLocation(products);
    rememberLocation(movements);
    injectStyles();
    root.classList.add('bc-m77-workspace');

    var nav = document.createElement('div');
    nav.id = 'bc-m77-workspace-nav';
    nav.className = 'bc-m77-workspace-nav';
    nav.setAttribute('role', 'tablist');
    nav.setAttribute('aria-label', 'Secciones de inventario');
    ORDER.forEach(function (name) {
      var button = makeButton(name);
      state.buttons[name] = button;
      nav.appendChild(button);
    });

    var host = document.createElement('div');
    host.id = 'bc-m77-workspace-content';
    host.className = 'bc-m77-workspace-content';

    var inventoryPane = document.createElement('div');
    inventoryPane.id = 'bc-m77-view-inventario';
    inventoryPane.className = 'bc-m77-workspace-pane is-active';
    var existingChildren = Array.prototype.slice.call(root.children);
    existingChildren.forEach(function (child) {
      if (child === nav || child === host || child === products || child === movements) return;
      inventoryPane.appendChild(child);
    });
    host.appendChild(inventoryPane);
    movePanel(products, host);
    movePanel(movements, host);
    root.insertBefore(nav, root.firstChild);
    root.appendChild(host);

    state.host = host;
    state.nav = nav;
    state.inventoryPane = inventoryPane;
    state.productPanel = products;
    state.movementPanel = movements;
    state.mounted = true;
    hideLegacyRoutes();
    bindGestures();
    updatePermissionState();

    var activeButton = document.querySelector('#tabs .tab-btn.active[data-tab]');
    var initialView = activeButton && (activeButton.dataset.tab === 'productos' || activeButton.dataset.tab === 'movimientos')
      ? activeButton.dataset.tab : 'inventario';
    setView(initialView, { history: false, refresh: false, forceRoot: !!(activeButton && (activeButton.dataset.tab === 'productos' || activeButton.dataset.tab === 'movimientos')) });
    return true;
  }
  function unmount() {
    if (!state.mounted) return;
    var root = byId('tab-inventario');
    if (!root) return;
    var host = state.host;
    var inventoryPane = state.inventoryPane;
    if (inventoryPane) {
      Array.prototype.slice.call(inventoryPane.children).forEach(function (child) { root.insertBefore(child, state.nav || host); });
    }
    restoreLocation(state.productPanel);
    restoreLocation(state.movementPanel);
    if (state.nav) state.nav.remove();
    if (host) host.remove();
    [state.productPanel, state.movementPanel].forEach(function (panel) {
      if (!panel) return;
      panel.classList.remove('bc-m77-workspace-pane', 'is-active');
      panel.style.removeProperty('display');
      if (panel.getAttribute('data-bc-permiso') === '1') panel.classList.remove('hidden', 'tab-sin-permiso');
    });
    root.classList.remove('bc-m77-workspace');
    showLegacyRoutes();
    state.host = state.nav = state.inventoryPane = null;
    state.productPanel = state.movementPanel = null;
    state.buttons = {};
    state.mounted = false;
    state.view = 'inventario';
  }
  function forceRootActive() {
    var root = byId('tab-inventario');
    var button = document.querySelector('#tabs .tab-btn[data-tab="inventario"]');
    if (!root || !button || !rootAllowed()) return false;
    document.querySelectorAll('#tabs .tab-btn.active').forEach(function (item) { item.classList.remove('active'); });
    document.querySelectorAll('.main-content > .tab-panel.visible').forEach(function (item) { item.classList.remove('visible'); });
    button.classList.add('active');
    root.classList.add('visible');
    return true;
  }
  function updatePermissionState() {
    if (!state.mounted) return;
    ORDER.forEach(function (name) {
      var button = state.buttons[name];
      var panel = name === 'inventario' ? byId('tab-inventario') : byId(name === 'productos' ? 'tab-productos' : 'tab-movimientos');
      var can = allowed(panel);
      if (button) {
        button.hidden = !can;
        button.setAttribute('aria-hidden', can ? 'false' : 'true');
        button.disabled = !can;
      }
    });
    if (!subAllowed(state.view)) setView('inventario', { history: false, refresh: false });
  }
  function refreshView(name) {
    try {
      if (name === 'inventario') {
        if (typeof window.refrescarInventario === 'function') window.refrescarInventario();
      } else if (name === 'productos') {
        if (typeof window.renderProductosLista === 'function' && window._cache && Array.isArray(window._cache.productos) && window._cache.productos.length) window.renderProductosLista();
        else if (typeof window.refrescarProductos === 'function') window.refrescarProductos();
      } else if (name === 'movimientos') {
        if (typeof window.refrescarMovimientos === 'function') window.refrescarMovimientos();
      }
    } catch (error) {
      console.warn('[BattleCruiser] M77 no pudo actualizar la vista ' + name + ':', error);
    }
  }
  function writeWorkspaceHistory(name) {
    if (!window.history || !window.history.pushState) return;
    var data = Object.assign({}, window.history.state || {}, {
      bcBattleCruiser: true,
      tab: 'inventario',
      bcBattleCruiserWorkspace: true,
      view: name
    });
    try { window.history.pushState(data, '', window.location.href); } catch (_) {}
  }
  function setView(name, options) {
    options = options || {};
    if (!state.mounted && !mount()) return false;
    if (ORDER.indexOf(name) < 0) return false;
    if (!subAllowed(name)) return false;
    var changed = state.view !== name;
    if (options.forceRoot) forceRootActive();

    state.view = name;
    if (state.inventoryPane) state.inventoryPane.classList.toggle('is-active', name === 'inventario');
    if (state.productPanel) {
      state.productPanel.classList.toggle('visible', name === 'productos');
      state.productPanel.classList.toggle('is-active', name === 'productos');
    }
    if (state.movementPanel) {
      state.movementPanel.classList.toggle('visible', name === 'movimientos');
      state.movementPanel.classList.toggle('is-active', name === 'movimientos');
    }
    ORDER.forEach(function (key) {
      var button = state.buttons[key];
      if (!button) return;
      var active = key === name;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
      button.tabIndex = active ? 0 : -1;
    });
    if (options.history) writeWorkspaceHistory(name);
    if (options.refresh && changed) refreshView(name);
    if (name === 'inventario') {
      var list = byId('inv-buscar');
      if (list && document.activeElement === list) list.blur();
    }
    return true;
  }
  function activateFromRoot() {
    if (!state.mounted) mount();
    if (state.mounted) setView('inventario', { history: false, refresh: false });
  }
  function openFromNavigation(name) {
    if (!state.mounted && !mount()) return false;
    return setView(name, { history: false, refresh: true, forceRoot: true });
  }
  function bindGestures() {
    if (!state.host || state.host.dataset.bcSwipeBound === '1') return;
    state.host.dataset.bcSwipeBound = '1';
    state.host.addEventListener('touchstart', function (event) {
      if (!event.touches || event.touches.length !== 1) { state.touchStart = null; return; }
      var target = event.target;
      if (target && target.closest && target.closest('input,textarea,select,button,a,summary,[role="button"],[contenteditable="true"],.bc-m53-variant-details,.bc-m53-count-details')) {
        state.touchStart = null;
        return;
      }
      state.touchStart = { x: event.touches[0].clientX, y: event.touches[0].clientY };
    }, { passive: true });
    state.host.addEventListener('touchend', function (event) {
      if (!state.touchStart || !event.changedTouches || !event.changedTouches.length) return;
      var dx = event.changedTouches[0].clientX - state.touchStart.x;
      var dy = event.changedTouches[0].clientY - state.touchStart.y;
      state.touchStart = null;
      if (Math.abs(dx) < 64 || Math.abs(dx) < Math.abs(dy) * 1.25) return;
      var index = ORDER.indexOf(state.view);
      var next = dx > 0 ? index - 1 : index + 1;
      while (next >= 0 && next < ORDER.length && !subAllowed(ORDER[next])) next += dx > 0 ? -1 : 1;
      if (next >= 0 && next < ORDER.length) setView(ORDER[next], { history: true, refresh: true });
    }, { passive: true });
    state.host.addEventListener('keydown', function (event) {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      if (event.target && event.target.matches && event.target.matches('input,textarea,select,[contenteditable="true"]')) return;
      var index = ORDER.indexOf(state.view);
      var next = index + (event.key === 'ArrowRight' ? -1 : 1);
      while (next >= 0 && next < ORDER.length && !subAllowed(ORDER[next])) next += event.key === 'ArrowRight' ? -1 : 1;
      if (next >= 0 && next < ORDER.length) {
        event.preventDefault();
        setView(ORDER[next], { history: true, refresh: true });
      }
    });
  }
  function watchPermissions() {
    if (state.permissionObserver || typeof MutationObserver !== 'function') return;
    var root = byId('tab-inventario');
    var products = byId('tab-productos');
    var movements = byId('tab-movimientos');
    if (!root || !products || !movements) return;
    state.permissionObserver = new MutationObserver(function (records) {
      var relevant = records.some(function (record) {
        if (record.attributeName !== 'class') return true;
        var oldClasses = ' ' + String(record.oldValue || '').trim().replace(/\s+/g, ' ') + ' ';
        var newClasses = ' ' + String(record.target.className || '').trim().replace(/\s+/g, ' ') + ' ';
        return ['hidden', 'tab-sin-permiso', 'oculto'].some(function (name) {
          return (oldClasses.indexOf(' ' + name + ' ') >= 0) !== (newClasses.indexOf(' ' + name + ' ') >= 0);
        });
      });
      if (!relevant) return;
      if (!rootAllowed()) {
        if (state.mounted) unmount();
        return;
      }
      if (!state.mounted) mount();
      else updatePermissionState();
    });
    [root, products, movements].forEach(function (panel) {
      state.permissionObserver.observe(panel, { attributes: true, attributeOldValue: true, attributeFilter: ['data-bc-permiso', 'hidden', 'class'] });
    });
  }
  function disconnectObserversForPageHide() {
    if (state.navigationObserver) state.navigationObserver.disconnect();
    if (state.permissionObserver) state.permissionObserver.disconnect();
    state.navigationObserver = null;
    state.permissionObserver = null;
  }
  function boot() {
    injectStyles();
    mount();
    watchPermissions();
    watchSidebarNavigation();
    var tabs = byId('tabs');
    if (tabs && tabs.dataset.bcM77NavBound !== '1') {
      tabs.dataset.bcM77NavBound = '1';
      tabs.addEventListener('click', function (event) {
        var button = event.target && event.target.closest ? event.target.closest('.tab-btn[data-tab]') : null;
        if (!button || (button.dataset.tab !== 'productos' && button.dataset.tab !== 'movimientos') || !state.mounted) return;
        if (!subAllowed(button.dataset.tab)) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.stopImmediatePropagation) event.stopImmediatePropagation();
        setView(button.dataset.tab, { history: false, refresh: true, forceRoot: true });
      });
    }
    window.BCInventoryWorkspace = {
      version: VERSION,
      isMounted: function () { return !!state.mounted; },
      currentView: function () { return state.view; },
      canOpen: function (name) { return !!state.mounted && subAllowed(name); },
      setView: setView,
      openFromNavigation: openFromNavigation,
      activateFromRoot: activateFromRoot,
      restoreFromHistory: function (name) { return setView(name, { history: false, refresh: false, forceRoot: true }); },
      refreshPermissionState: updatePermissionState
    };
    document.documentElement.setAttribute('data-bc-m77-workspace', 'ready');
    window.dispatchEvent(new CustomEvent('bc:inventory-workspace-ready', { detail: { version: VERSION } }));
  }

  window.addEventListener('pagehide', disconnectObserversForPageHide);
  window.addEventListener('pageshow', function (event) {
    if (event && event.persisted) { watchPermissions(); watchSidebarNavigation(); }
  });

  var ready = window.__BC_INVENTORY_MODULES_READY__ || window.__BC_BACKGROUND_MODULES_READY__;
  if (ready && typeof ready.then === 'function') ready.then(boot).catch(function () { boot(); });
  else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
})();
