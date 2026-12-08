// ==== BattleCruiser · Compra múltiple — estilo tipo vale ====
(function () {
  'use strict';

  var HOST_READY_EVENT = 'bc:compra-multiple-host-ready';
  var STYLE_ID = 'bc-compra-vale-style-v61';
  var HEADER_CLASS = 'vale-lista-head';

  function aplicar() {
    var host = document.getElementById('compra-multiple-lineas');
    if (!host || !host.parentNode) return false;

    var panel = host.closest('.compra-multiple-panel');
    if (!panel) return false;

    if (!document.getElementById(STYLE_ID)) {
      var css = document.createElement('style');
      css.id = STYLE_ID;
      css.textContent = `.compra-multiple-panel .vale-lista-head{display:flex;justify-content:space-between;align-items:center;margin:14px 0 6px;padding:10px 12px;border:1px solid var(--gold-dim);background:var(--stone);border-radius:7px;font-family:'IBM Plex Mono',monospace;font-size:11px;letter-spacing:.04em}.compra-multiple-panel .vale-lista-head span{font-family:Inter,sans-serif;font-size:12px;color:var(--mist)}.compra-multiple-panel #compra-multiple-lineas{border:1px solid var(--gold-dim);border-radius:8px;overflow:hidden}.compra-multiple-panel #compra-multiple-lineas .lista-item{display:grid;grid-template-columns:1fr auto;gap:12px;align-items:center;margin:0!important;border:0;border-bottom:1px solid #c9a24d22;border-radius:0;padding:12px 13px;background:var(--void)}.compra-multiple-panel #compra-multiple-lineas .lista-item:last-child{border-bottom:0}.compra-multiple-panel #compra-multiple-lineas .lista-item button{white-space:nowrap}.compra-multiple-panel #compra-multiple-lineas .muted{font-size:11px}`;
      document.head.appendChild(css);
    }

    var headers = Array.prototype.slice.call(panel.querySelectorAll('.' + HEADER_CLASS));
    var header = headers.shift() || document.createElement('div');
    header.className = HEADER_CLASS;
    header.innerHTML = '<strong>DETALLE DE LA COMPRA</strong><span>Verifica todas las líneas antes de registrar</span>';

    headers.forEach(function (duplicate) {
      duplicate.remove();
    });

    if (header.parentNode !== host.parentNode || header.nextElementSibling !== host) {
      host.parentNode.insertBefore(header, host);
    }
    host.dataset.valeStyled = '1';
    return true;
  }

  // El host puede existir ya (helper cargado después) o anunciarse más tarde
  // desde compra-multiple.js. No hace falta observar el árbol: el CSS también
  // cubre los hijos que se agreguen después.
  if (!window.__BC_COMPRA_VALE_STYLE_LISTENER__) {
    window.__BC_COMPRA_VALE_STYLE_LISTENER__ = true;
    window.addEventListener(HOST_READY_EVENT, aplicar);
  }
  aplicar();
})();
