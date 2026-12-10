// ==== BattleCruiser · js/compra-multiple.js ====
// Compra de proveedores (≠ transferencia interna).
// Proveedor → stock del almacén destino. Backend: registrar_compra_multiple / registrar_compra.
(function(){
  'use strict';

  function esc(v){
    if (typeof escHtml === 'function') return escHtml(v == null ? '' : String(v));
    return String(v ?? '').replace(/[&<>"']/g, function(c){
      return ({'&':'&','<':'<','>':'>','"':'"',"'":'&#39;'}[c]);
    });
  }
  function productos(){
    var rows = (typeof _cache !== 'undefined' && Array.isArray(_cache.productos)) ? _cache.productos : [];
    return typeof productosOperativos === 'function' ? productosOperativos(rows) : rows.filter(function(p){ return !p.inventario_mixto || !!p.producto_padre_id; });
  }
  function productosCompra(){
    var rows = (typeof _cache !== 'undefined' && Array.isArray(_cache.productos)) ? _cache.productos : [];
    var active = productos();
    var archived = rows.filter(function(p){ return p.archivado_at && !p.inventario_mixto && !p.producto_padre_id; });
    return active.concat(archived.filter(function(p){ return !active.some(function(a){return String(a.id) === String(p.id);}); }));
  }
  function almacenes(){
    return (typeof _cache !== 'undefined' && Array.isArray(_cache.almacenes)) ? _cache.almacenes : [];
  }
  function msg(text, ok){
    var el = document.getElementById('compra-multiple-msg');
    if (!el) return;
    el.textContent = text || '';
    el.className = ok ? 'msg success' : 'msg error';
  }
  async function revisarMinimosPendientesCompra(almacenId, productosComprados){
    if (!almacenId || !Array.isArray(productosComprados) || !productosComprados.length) return null;
    try {
      var api = window.client || (typeof client !== 'undefined' ? client : null);
      if (!api || typeof api.from !== 'function') return null;
      var ids = productosComprados.map(function(item){ return item.producto_id; }).filter(Boolean);
      if (!ids.length) return null;
      var check = await api.from('stock').select('producto_id,minimo').eq('almacen_id', almacenId).in('producto_id', ids);
      if (!check || check.error) return null;
      var minimoPorProducto = new Map((check.data || []).map(function(row){
        return [String(row.producto_id), Number(row.minimo || 0)];
      }));
      return productosComprados.filter(function(item){
        return !(minimoPorProducto.get(String(item.producto_id)) > 0);
      }).map(function(item){ return item.nombre; });
    } catch (_) {
      return null;
    }
  }

  async function mostrarResultadoCompraRegistrada(almacenId, almacenNombre, productosComprados, refreshWarning){
    var pendientes = await revisarMinimosPendientesCompra(almacenId, productosComprados);
    var texto = '✓ Compra registrada. Stock actualizado.';
    if (pendientes && pendientes.length) {
      texto = '✓ Compra registrada. Ahora configura el stock mínimo en ' + almacenNombre + ' para: ' + pendientes.join(', ') + '.';
    } else if (pendientes === null) {
      texto += ' Los mínimos se configuran después desde Inventario → Mínimo pendiente.';
    }
    if (refreshWarning) texto += ' La compra quedó guardada; no se pudo confirmar la lectura inmediata del inventario: ' + refreshWarning;
    msg(texto, true);
  }
  function fmtNumCompra(v){ return typeof window.numberFmt === 'function' ? window.numberFmt(v) : String(v == null ? 0 : v); }
  function moneyLocal(v){
    return typeof money === 'function' ? money(v) : Number(v || 0).toFixed(2);
  }

  async function presentacionesDeProducto(productoId){
    if (!productoId) return [];
    try {
      if (typeof cargarAsociacionesProducto === 'function') {
        var d = await cargarAsociacionesProducto(productoId);
        return Array.isArray(d) ? d.filter(function(x){ return x.activo !== false && x.presentacion_id && Number(x.factor) > 0; }) : [];
      }
      var data = await withCache('asociaciones:' + productoId, function(){
        return client.from('producto_presentaciones')
          .select('id,presentacion_id,factor,activo,presentaciones(nombre)')
          .eq('producto_id', productoId).eq('activo', true).order('created_at');
      });
      return Array.isArray(data) ? data.filter(function(x){ return x.presentacion_id && Number(x.factor) > 0; }) : [];
    } catch (e) {
      console.warn('[BattleCruiser] presentaciones compra:', e);
      return [];
    }
  }

  function injectStyles(){
    if (document.getElementById('bc-compras-flow-style')) return;
    var s = document.createElement('style');
    s.id = 'bc-compras-flow-style';
    s.textContent = [
      '#bc165-overlay .bc165-modal{width:min(760px,100%);max-height:calc(100vh - 16px);max-height:calc(100dvh - 16px);overflow-y:auto;overscroll-behavior:contain;box-sizing:border-box;padding:12px}',
      '#bc165-overlay .bc165-head{position:sticky;top:-12px;z-index:5;margin:0 0 8px;padding:0 0 8px;background:var(--stone);border-bottom:1px solid var(--gold-dim)}',
      '#bc165-overlay .bc165-head h3{font-size:16px;line-height:1.2}',
      '#bc165-overlay #tab-compras{width:100%!important;max-width:none!important;margin:0!important;padding:0!important}',
      '#tab-compras .compra-multiple-panel,#tab-compras .seccion-principal{width:100%;max-width:none;margin:0!important;padding:0!important;min-width:0;box-sizing:border-box}',
      '#tab-compras .compra-cabecera{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,.85fr);gap:7px 8px;margin:0 0 8px}',
      '#tab-compras .compra-cabecera>div{min-width:0;margin:0}',
      '#tab-compras .compra-cabecera>div:nth-child(1){grid-column:1;grid-row:1}',
      '#tab-compras .compra-cabecera>div:nth-child(3){grid-column:2;grid-row:1}',
      '#tab-compras .compra-cabecera>div:nth-child(2){grid-column:1/-1;grid-row:2}',
      '#tab-compras .compra-cabecera label{display:block;margin:0 0 3px;font-size:11px;line-height:1.2}',
      '#tab-compras .compra-cabecera input,#tab-compras .compra-cabecera select{width:100%;min-width:0;min-height:36px;height:36px;margin:0;padding:7px 9px;font-size:13px;box-sizing:border-box}',
      '#tab-compras .compra-subtitulo{margin:8px 0 5px;font-size:14px;line-height:1.2}',
      '#tab-compras .compra-linea-editor{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,1fr) minmax(82px,.7fr) minmax(96px,.8fr) auto;gap:6px;align-items:center;margin:0 0 4px}',
      '#tab-compras .compra-linea-editor select,#tab-compras .compra-linea-editor input{width:100%;min-width:0;height:38px;min-height:38px;margin:0;padding:7px 8px;font-size:12px;box-sizing:border-box}',
      '#tab-compras #compra-multiple-add{height:38px;min-height:38px;margin:0;padding:7px 10px;white-space:nowrap;font-size:12px}',
      '#tab-compras #compra-multiple-pres-ayuda{margin:4px 0 6px;font-size:10.5px;line-height:1.25}',
      '#tab-compras #compra-multiple-lineas{margin:6px 0 0;padding:0;border:0}',
      '#tab-compras #compra-multiple-lineas .lista-estado{margin:5px 0;font-size:11px}',
      '#tab-compras #compra-multiple-lineas .lista-item{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:7px;align-items:center;margin:0!important;padding:7px 9px;border:1px solid var(--gold-dim);border-radius:7px;background:var(--void);font-size:12px}',
      '#tab-compras #compra-multiple-lineas .lista-item .muted{font-size:10.5px;line-height:1.25}',
      '#tab-compras #compra-multiple-lineas .lista-item button{min-height:30px;padding:5px 8px;font-size:11px}',
      '#tab-compras .compra-resumen-box{margin:7px 0 5px;padding:8px 10px;border:1px solid var(--gold-dim,#c9a24d33);border-radius:8px;background:var(--stone)}',
      '#tab-compras .compra-resumen-box .row{display:flex;justify-content:space-between;align-items:center;gap:8px;margin:0;font-size:12px;line-height:1.25}',
      '#tab-compras .compra-footer{position:sticky;bottom:-12px;z-index:4;display:grid;grid-template-columns:minmax(0,1.4fr) minmax(0,.6fr);gap:8px;margin:7px 0 0;padding:8px 0 0;background:var(--stone);border-top:1px solid var(--gold-dim)}',
      '#tab-compras .compra-footer button{width:100%;min-height:38px;margin:0;padding:8px 10px;font-size:12px}',
      '#tab-compras #compra-multiple-msg{margin:6px 0 0;font-size:11px;line-height:1.3}',
      '#tab-compras .compra-step-label{font-size:10px;font-weight:800;letter-spacing:.06em;color:var(--gold-bright);margin:6px 0}',
      '#tab-compras .compra-product-search{display:grid;gap:4px;font-size:11px;margin:6px 0}',
      '#tab-compras .compra-product-search input{min-height:38px;padding:8px 10px;border-radius:7px}',
      '#tab-compras .compra-product-picker{display:grid;gap:5px;max-height:min(44vh,390px);overflow:auto;overscroll-behavior:contain}',
      '#tab-compras .compra-product-choice{display:flex;align-items:center;gap:10px;min-height:44px;padding:7px 9px;border:1px solid var(--gold-dim);border-radius:7px;background:var(--void);cursor:pointer}',
      '#tab-compras .compra-product-choice input{width:18px;height:18px;accent-color:var(--gold)}',
      '#tab-compras .compra-product-choice span{display:grid;gap:2px}.compra-product-choice strong{font-size:12px}.compra-product-choice small{font-size:10px;color:var(--mist)}',
      '#tab-compras .compra-step-actions{display:flex;justify-content:space-between;gap:8px;margin-top:9px}',
      '#tab-compras .compra-step-actions button{min-height:38px;padding:8px 12px}',
      '#tab-compras .compra-detail-list{display:grid;gap:8px;margin:8px 0}',
      '#tab-compras .compra-detail-row{display:grid;gap:8px;padding:10px;border:1px solid var(--gold-dim);border-radius:8px;background:var(--void)}',
      '#tab-compras .compra-detail-heading{display:flex;justify-content:space-between;gap:8px}.compra-detail-heading strong{font-size:13px}.compra-detail-heading small{font-size:10px;color:var(--mist)}',
      '#tab-compras .compra-detail-fields{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px}',
      '#tab-compras .compra-detail-fields label{display:grid;gap:4px;min-width:0;font-size:10px;color:var(--mist)}',
      '#tab-compras .compra-detail-fields input,#tab-compras .compra-detail-fields select{width:100%;min-width:0;height:38px;padding:7px 8px;font-size:12px;box-sizing:border-box}',
      '#tab-compras .compra-detail-help{font-size:10px;color:var(--mist)}',
      '#tab-compras .compra-step[hidden]{display:none!important}',
      '@media(max-width:560px){#tab-compras .compra-detail-fields{grid-template-columns:minmax(0,1fr)}#tab-compras .compra-detail-row{padding:9px}}',
      '@media(max-width:720px){#bc165-overlay .bc165-modal{width:100%;max-width:100%;padding:10px}#bc165-overlay .bc165-head{top:-10px}#tab-compras .compra-linea-editor{grid-template-columns:minmax(0,1.15fr) minmax(0,.85fr);gap:6px}#tab-compras .compra-linea-editor #compra-multiple-add{grid-column:1/-1}}',
      '@media(max-width:380px){#tab-compras .compra-cabecera{grid-template-columns:minmax(0,1fr)}#tab-compras .compra-cabecera>div:nth-child(1),#tab-compras .compra-cabecera>div:nth-child(2),#tab-compras .compra-cabecera>div:nth-child(3){grid-column:1;grid-row:auto}#tab-compras .compra-linea-editor{grid-template-columns:minmax(0,1fr)}#tab-compras .compra-linea-editor>*{grid-column:1!important}}'
    ].join('');
    document.head.appendChild(s);
  }

  function init(){
    if (document.getElementById('tab-compras')) {
      // ya existe: reforzar wire si hace falta
      return;
    }
    var main = document.querySelector('.main-content');
    if (!main) return;

    injectStyles();

    var section = document.createElement('section');
    section.id = 'tab-compras';
    section.className = 'tab-panel';
    section.innerHTML =
      '<div class="seccion-cuerpo compra-multiple-panel">' +
        '<div class="seccion-principal">' +
          '<div class="inline-form compra-cabecera">' +
            '<div><label class="muted" for="compra-multiple-almacen">Almacén destino</label>' +
            '<select id="compra-multiple-almacen" required><option value="" disabled selected hidden>Seleccionar almacén</option></select></div>' +
            '<div><label class="muted" for="compra-multiple-proveedor">Proveedor <span class="muted">(opcional)</span></label>' +
            '<input id="compra-multiple-proveedor" placeholder="Nombre del proveedor"></div>' +
            '<div><label class="muted" for="compra-multiple-fecha">Fecha</label>' +
            '<input id="compra-multiple-fecha" type="datetime-local"></div>' +
          '</div>' +
          '<section id="compra-step-products" class="compra-step">' +
            '<p class="compra-step-label">PASO 1 DE 2 · Selecciona los productos</p>' +
            '<label class="compra-product-search">Buscar producto<input id="compra-product-search" type="search" placeholder="Escribe el nombre del producto"></label>' +
            '<div id="compra-product-picker" class="compra-product-picker"></div>' +
            '<div class="compra-step-actions"><button type="button" id="compra-product-clear" class="cc-accion">Limpiar selección</button><button type="button" id="compra-product-next" disabled>Siguiente · 0</button></div>' +
          '</section>' +
          '<section id="compra-step-details" class="compra-step" hidden>' +
            '<p class="compra-step-label">PASO 2 DE 2 · Cantidades y costos</p>' +
            '<p class="muted">Solo aparecen los productos seleccionados. El costo corresponde a la presentación elegida.</p>' +
            '<button type="button" id="compra-product-back" class="cc-accion">← Volver a productos</button>' +
            '<div id="compra-multiple-lineas" class="compra-detail-list"></div>' +
          '</section>' +
          '<div id="compra-multiple-legacy-editor" hidden>' +
            '<h3 class="compra-subtitulo">Editor anterior</h3><div class="inline-form compra-linea-editor">' +
            '<select id="compra-multiple-producto" aria-label="Producto"><option value="" disabled selected hidden>Producto</option></select>' +
            '<select id="compra-multiple-presentacion" aria-label="Unidad o presentación"><option value="" disabled selected hidden>Unidad base</option></select>' +
            '<input id="compra-multiple-cantidad" type="number" min="0.0001" step="any" inputmode="decimal" placeholder="Cantidad" aria-label="Cantidad">' +
            '<input id="compra-multiple-costo" type="number" min="0" step="0.01" inputmode="decimal" placeholder="Costo" aria-label="Costo por unidad o presentación">' +
            '<button type="button" id="compra-multiple-add">+ Añadir</button></div>' +
            '<p id="compra-multiple-pres-ayuda" class="muted">El costo corresponde a la unidad o presentación seleccionada.</p>' +
          '</div>' +
          '<div class="compra-resumen-box" id="compra-multiple-resumen">' +
            '<div class="row"><span id="compra-multiple-n-lineas">0 líneas</span><strong>Total · <span id="compra-multiple-total">$0.00</span></strong></div>' +
          '</div>' +
          '<div class="btn-row compra-footer">' +
            '<button type="button" id="compra-multiple-confirmar">Registrar compra</button>' +
            '<button type="button" id="compra-multiple-limpiar" class="cc-accion">Limpiar</button>' +
          '</div>' +
          '<p id="compra-multiple-msg" class="msg" role="status" aria-live="polite"></p>' +
        '</div>' +
      '</div>';
    main.appendChild(section);
    window.dispatchEvent(new window.Event('bc:compra-multiple-host-ready'));

    var almacen = document.getElementById('compra-multiple-almacen');
    var proveedor = document.getElementById('compra-multiple-proveedor');
    var fecha = document.getElementById('compra-multiple-fecha');
    var producto = document.getElementById('compra-multiple-producto');
    var presentacion = document.getElementById('compra-multiple-presentacion');
    var cantidad = document.getElementById('compra-multiple-cantidad');
    var costo = document.getElementById('compra-multiple-costo');
    var ayuda = document.getElementById('compra-multiple-pres-ayuda');
    var lista = document.getElementById('compra-multiple-lineas');
    var total = document.getElementById('compra-multiple-total');
    var nLineas = document.getElementById('compra-multiple-n-lineas');
    var confirmar = document.getElementById('compra-multiple-confirmar');
    var limpiar = document.getElementById('compra-multiple-limpiar');
    var lineas = [];
    var presActual = [];
    var selectedProducts = Object.create(null);
    var productDrafts = Object.create(null);
    var associationsByProduct = Object.create(null);
    var productStep = 1;
    var picker = document.getElementById('compra-product-picker');
    var searchProducts = document.getElementById('compra-product-search');
    var nextProducts = document.getElementById('compra-product-next');
    var backProducts = document.getElementById('compra-product-back');
    var stepProducts = document.getElementById('compra-step-products');
    var stepDetails = document.getElementById('compra-step-details');

    fecha.value = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);

    function poblar(){
      var av = almacen.value, pv = producto.value;
      almacen.innerHTML = '<option value="" disabled selected hidden>Almacén de destino</option>' +
        almacenes().filter(function(a){ return a.activo !== false; }).map(function(a){
          return '<option value="' + esc(a.id) + '">' + esc(a.nombre) + '</option>';
        }).join('');
      producto.innerHTML = '<option value="" disabled selected hidden>Producto</option>' +
        productos().filter(function(p){ return p.activo !== false; }).map(function(p){
          return '<option value="' + esc(p.id) + '">' + esc(p.nombre) + '</option>';
        }).join('');
      if (av) almacen.value = av;
      if (pv) producto.value = pv;
    }

    function actualizarCamposPresentacion(){
      var seleccion = presActual.find(function(x){ return x.presentacion_id === presentacion.value; });
      if (seleccion) {
        var nom = (seleccion.presentaciones && seleccion.presentaciones.nombre) || 'presentación';
        cantidad.placeholder = 'Cantidad de ' + nom;
        costo.placeholder = 'Costo por ' + nom;
        ayuda.textContent = nom + ' = ' + Number(seleccion.factor) + ' unidades base. El costo se registra por ' + nom + '.';
      } else {
        cantidad.placeholder = 'Cantidad en unidades';
        costo.placeholder = 'Costo por unidad';
        ayuda.textContent = presActual.length
          ? 'Sin presentación: se registra en unidades base.'
          : 'Sin presentaciones asociadas: unidades base.';
      }
    }

    async function cargarPresentaciones(){
      var pid = producto.value;
      presentacion.disabled = true;
      presentacion.innerHTML = '<option value="" disabled selected hidden>Cargando…</option>';
      presActual = await presentacionesDeProducto(pid);
      presentacion.innerHTML = '<option value="" disabled selected hidden>Unidad base</option>' +
        presActual.map(function(p){
          var nom = (p.presentaciones && p.presentaciones.nombre) || 'Presentación';
          return '<option value="' + esc(p.presentacion_id) + '">' + esc(nom) + ' · ×' + Number(p.factor) + '</option>';
        }).join('');
      presentacion.disabled = false;
      actualizarCamposPresentacion();
    }

    function renderProductPicker(){
      if (!picker) return;
      var query = String(searchProducts && searchProducts.value || '').trim().toLocaleLowerCase();
      var rows = productosCompra().filter(function(item){ return (item.activo !== false || item.archivado_at) && (!query || String(item.nombre || '').toLocaleLowerCase().includes(query)); });
      picker.innerHTML = rows.map(function(item){
        var id = String(item.id);
        return '<label class="compra-product-choice"><input type="checkbox" data-compra-select="' + esc(id) + '"' +
          (selectedProducts[id] ? ' checked' : '') + '><span><strong>' + esc(item.nombre) + '</strong><small>' + esc(item.unidad || 'Unidad base') + (item.archivado_at ? ' · Archivado: se restaurará al registrar la compra' : '') + '</small></span></label>';
      }).join('') || '<p class="lista-estado">No hay productos que coincidan con la búsqueda.</p>';
      var count = Object.keys(selectedProducts).filter(function(id){ return selectedProducts[id]; }).length;
      if (nextProducts) { nextProducts.disabled = count === 0; nextProducts.textContent = 'Siguiente · ' + count; }
    }

    function saveProductDrafts(){
      lista.querySelectorAll('[data-compra-detail]').forEach(function(row){
        var id = row.dataset.compraDetail;
        productDrafts[id] = {
          presentation: row.querySelector('[data-compra-presentation]')?.value || '',
          quantity: row.querySelector('[data-compra-quantity]')?.value || '',
          cost: row.querySelector('[data-compra-cost]')?.value || '',
          factor: row.querySelector('[data-compra-factor]')?.value || '',
          packageName: row.querySelector('[data-compra-package]')?.value || ''
        };
      });
    }

    async function showPurchaseStep(step){
      if (productStep === 2 && step === 1) saveProductDrafts();
      productStep = step === 2 ? 2 : 1;
      if (stepProducts) stepProducts.hidden = productStep !== 1;
      if (stepDetails) stepDetails.hidden = productStep !== 2;
      if (stepProducts && productStep === 1) renderProductPicker();
      if (productStep === 2) await renderPurchaseDetails();
    }

    async function renderPurchaseDetails(){
      var chosen = productosCompra().filter(function(item){ return !!selectedProducts[String(item.id)]; });
      var datasets = await Promise.all(chosen.map(async function(item){
        var id = String(item.id);
        var associations = await presentacionesDeProducto(item.id);
        associationsByProduct[id] = associations;
        return { product: item, associations: associations, draft: productDrafts[id] || {} };
      }));
      lista.innerHTML = datasets.map(function(data){
        var item = data.product, id = String(item.id), draft = data.draft, associations = data.associations;
        var options = '<option value="">Unidad base</option><option value="custom-package"' + (draft.presentation === 'custom-package' ? ' selected' : '') + '>Embalaje personalizado (caja, paquete…)</option>' + associations.map(function(item){
          return '<option value="' + esc(item.presentacion_id) + '"' + (String(draft.presentation || '') === String(item.presentacion_id) ? ' selected' : '') + '>' +
            esc(item.presentaciones && item.presentaciones.nombre || 'Presentación') + ' · ×' + Number(item.factor) + '</option>';
        }).join('');
        var selectedPresentation = associations.find(function(item){ return String(item.presentacion_id) === String(draft.presentation || ''); });
        var unitName = selectedPresentation && selectedPresentation.presentaciones ? selectedPresentation.presentaciones.nombre : 'unidad base';
        return '<article class="compra-detail-row" data-compra-detail="' + esc(id) + '">' +
          '<div class="compra-detail-heading"><strong>' + esc(item.nombre) + '</strong><small>' + esc(item.unidad || 'Unidad base') + '</small></div>' +
          '<div class="compra-detail-fields">' +
            '<label>Presentación<select data-compra-presentation>' + options + '</select></label>' +
            '<label>Cantidad<input type="number" min="0.0001" step="any" inputmode="decimal" data-compra-quantity value="' + esc(draft.quantity || '') + '" placeholder="Cantidad"></label>' +
            '<label>Costo por unidad/presentación<input type="number" min="0" step="0.01" inputmode="decimal" data-compra-cost value="' + esc(draft.cost || '') + '" placeholder="Costo"></label>' +
          '</div><div class="compra-detail-fields" data-compra-custom' + (draft.presentation === 'custom-package' ? '' : ' hidden style="display:none"') + '>' +
            '<label>Nombre del embalaje<input maxlength="80" data-compra-package value="' + esc(draft.packageName || 'Caja') + '"></label>' +
            '<label>Unidades por embalaje<input type="number" min="1" max="100000" step="1" data-compra-factor value="' + esc(draft.factor || '') + '"></label>' +
          '</div><small data-compra-conversion aria-live="polite"></small><small class="compra-detail-help" data-compra-detail-help>' +
            (selectedPresentation ? esc(unitName) + ' = ' + Number(selectedPresentation.factor) + ' unidades base. El costo se registra por ' + esc(unitName) + '.' : 'Sin presentación: cantidad y costo en unidades base.') +
          '</small></article>';
      }).join('') || '<p class="lista-estado">Vuelve al paso anterior y selecciona al menos un producto.</p>';
      updatePurchaseTotal();
    }

    function updatePurchaseTotal(){
      var count = lista.querySelectorAll('[data-compra-detail]').length;
      var amount = 0, valid = 0;
      lista.querySelectorAll('[data-compra-detail]').forEach(function(row){
        var quantity = Number(row.querySelector('[data-compra-quantity]')?.value);
        var custom = row.querySelector('[data-compra-presentation]')?.value === 'custom-package';
        var factor = Number(row.querySelector('[data-compra-factor]')?.value);
        var conversion = row.querySelector('[data-compra-conversion]');
        var costValue = row.querySelector('[data-compra-cost]')?.value;
        var costNumber = Number(costValue);
        if (conversion) conversion.textContent = custom && Number.isInteger(factor) && factor > 0 && quantity > 0 && costValue !== '' && costNumber >= 0 ? fmtNumCompra(quantity * factor) + ' unidades · 
        if (Number.isFinite(quantity) && quantity > 0 && costValue !== '' && Number.isFinite(costNumber) && costNumber >= 0) {
          amount += quantity * costNumber; valid += 1;
        }
      });
      if (total) total.textContent = '$' + moneyLocal(amount);
      if (nLineas) nLineas.textContent = count + (count === 1 ? ' producto seleccionado' : ' productos seleccionados') + (valid < count ? ' · completa cantidades y costos' : '');
    }

    function resetPurchaseSelection(){
      lineas = [];
      selectedProducts = Object.create(null);
      productDrafts = Object.create(null);
      productStep = 1;
      if (stepProducts) stepProducts.hidden = false;
      if (stepDetails) stepDetails.hidden = true;
      if (searchProducts) searchProducts.value = '';
      renderProductPicker();
      render();
    }

    function collectPurchaseLines(){
      var nextLines = [];
      var rows = Array.from(lista.querySelectorAll('[data-compra-detail]'));
      for (var i = 0; i < rows.length; i += 1) {
        var row = rows[i], id = row.dataset.compraDetail;
        var item = productosCompra().find(function(product){ return String(product.id) === id; });
        var quantityInput = row.querySelector('[data-compra-quantity]');
        var costInput = row.querySelector('[data-compra-cost]');
        var presentationSelect = row.querySelector('[data-compra-presentation]');
        var q = Number(quantityInput && quantityInput.value), c = Number(costInput && costInput.value);
        var association = (associationsByProduct[id] || []).find(function(value){ return String(value.presentacion_id) === String(presentationSelect && presentationSelect.value || ''); });
        if (!item || !Number.isFinite(q) || q <= 0 || !costInput || costInput.value.trim() === '' || !Number.isFinite(c) || c < 0) {
          msg('Completa una cantidad y un costo válido para cada producto seleccionado.', false);
          if (quantityInput && (!Number.isFinite(q) || q <= 0)) quantityInput.focus();
          else if (costInput) costInput.focus();
          return null;
        }
        if (association && !(Number(association.factor) > 0)) { msg('Una presentación no tiene factor válido. Corrige la selección.', false); return null; }
        var custom = presentationSelect && presentationSelect.value === 'custom-package';
        var factor = Number(row.querySelector('[data-compra-factor]')?.value);
        var packageName = String(row.querySelector('[data-compra-package]')?.value || '').trim();
        if (custom && (!Number.isInteger(q) || !Number.isInteger(factor) || factor < 1 || factor > 100000 || !packageName || packageName.length > 80)) {
          msg('Indica un nombre y un número entero válido de embalajes y unidades por embalaje.', false); return null;
        }
        var presentationName = association && association.presentaciones ? association.presentaciones.nombre : null;
        nextLines.push({
          key: id + '::' + (association ? association.presentacion_id : 'base'),
          producto_id: item.id, nombre: item.nombre,
          cantidad: association ? null : q,
          cantidad_presentacion: association ? q : null,
          cantidad_documento: q,
          presentacion_id: association ? association.presentacion_id : null,
          presentacion_nombre: presentationName,
          factor: association ? Number(association.factor) : 1,
          costo: c, archived: !!item.archivado_at,
          customPackage: custom ? {factor_compra:factor,nombre_embalaje:packageName} : null
        });
      }
      if (!nextLines.length) { msg('Selecciona al menos un producto.', false); return null; }
      return nextLines;
    }

    function render(){
      lista.innerHTML = lineas.length
        ? lineas.map(function(l, i){
            var etiqueta = l.presentacion_nombre
              ? (fmtNumCompra(l.cantidad_presentacion) + ' × ' + esc(l.presentacion_nombre))
              : (fmtNumCompra(l.cantidad) + ' unidades');
            var subtotal = (l.cantidad_documento * l.costo).toFixed(2);
            return '<div class="lista-item"><span><strong>' + esc(l.nombre) + '</strong>' +
              '<span class="muted"> · ' + etiqueta + ' · costo $' + moneyLocal(l.costo) + ' · $' + subtotal + '</span></span>' +
              '<button type="button" data-compra-remove="' + i + '">Eliminar</button></div>';
          }).join('')
        : '<p class="lista-estado">Todavía no hay productos en esta compra.</p>';
      var tot = lineas.reduce(function(s, l){ return s + l.cantidad_documento * l.costo; }, 0);
      total.textContent = '$' + moneyLocal(tot);
      if (nLineas) nLineas.textContent = fmtNumCompra(lineas.length) + (lineas.length === 1 ? ' línea' : ' líneas');
    }

    function add(){
      var p = productos().find(function(x){ return String(x.id) === String(producto.value); });
      var q = Number(cantidad.value);
      var c = Number(costo.value);
      var pres = presActual.find(function(x){ return x.presentacion_id === presentacion.value; });
      if (!p || !Number.isFinite(q) || q <= 0 || !Number.isFinite(c) || c < 0) {
        msg('Seleccioná producto y escribí cantidad/costo válidos.', false);
        return;
      }
      if (pres && !(Number(pres.factor) > 0)) {
        msg('La presentación no tiene factor válido.', false);
        return;
      }
      var key = p.id + '::' + (pres ? pres.presentacion_id : 'base');
      var existente = lineas.find(function(x){ return x.key === key; });
      if (existente) {
        existente.cantidad_documento += q;
        if (pres) existente.cantidad_presentacion = (Number(existente.cantidad_presentacion) || 0) + q;
        else existente.cantidad = (Number(existente.cantidad) || 0) + q;
      } else {
        lineas.push({
          key: key,
          producto_id: p.id,
          nombre: p.nombre,
          cantidad: pres ? null : q,
          cantidad_presentacion: pres ? q : null,
          cantidad_documento: q,
          presentacion_id: pres ? pres.presentacion_id : null,
          presentacion_nombre: pres && pres.presentaciones ? pres.presentaciones.nombre : null,
          factor: pres ? Number(pres.factor) : 1,
          costo: c
        });
      }
      cantidad.value = '';
      costo.value = '';
      msg('', true);
      render();
    }

    function mapLineasPayload(){
      return lineas.map(function(l){
        return Object.assign({
          producto_id: l.producto_id,
          cantidad: l.cantidad,
          costo_unitario: l.costo,
          presentacion_id: l.presentacion_id,
          cantidad_presentacion: l.cantidad_presentacion
        }, l.customPackage || {});
      });
    }

    var packageAttempt = null;
    async function confirmarCompra(){
      if (!almacen.value) { msg('Selecciona el almacén de destino.', false); return; }
      if (productStep !== 2) { msg('Completa primero la selección de productos.', false); return; }
      var collected = collectPurchaseLines();
      if (!collected) return;
      lineas = collected;

      var tot = lineas.reduce(function(s, l){ return s + l.cantidad_documento * l.costo; }, 0);
      if (!window.confirm('¿Confirmar compra por $' + moneyLocal(tot) + ' al almacén seleccionado? Esto suma stock real.')) return;

      confirmar.disabled = true;
      msg('Registrando compra…', true);

      var payloadMultiple = {
        p_almacen_id: almacen.value,
        p_proveedor: (proveedor.value || '').trim() || null,
        p_fecha: fecha.value ? new Date(fecha.value).toISOString() : new Date().toISOString(),
        p_lineas: mapLineasPayload()
      };
      var productosComprados = Array.from(new Map(lineas.map(function(item){
        return [String(item.producto_id), { producto_id: item.producto_id, nombre: item.nombre }];
      })).values());
      var almacenNombre = almacen.selectedOptions && almacen.selectedOptions[0]
        ? almacen.selectedOptions[0].textContent
        : 'el almacén de destino';

      async function actualizarYMostrarResultado(){
        var refreshWarning = '';
        if (typeof refrescarStockYSelects === 'function') {
          try {
            await refrescarStockYSelects();
            if (window.__BC_STOCK_CONFIRMED__ === false) {
              refreshWarning = 'la lectura de existencias sigue pendiente.';
            }
          } catch (refreshError) {
            refreshWarning = String(refreshError && refreshError.message || refreshError);
          }
        }
        await mostrarResultadoCompraRegistrada(payloadMultiple.p_almacen_id, almacenNombre, productosComprados, refreshWarning);
      }

      try {
        // Never send the new fields to an older RPC: an old server would ignore them.
        if (lineas.some(function(l){ return l.customPackage || l.archived; })) {
          if (!navigator.onLine) throw new Error('Las compras con embalajes personalizados o productos archivados requieren conexión.');
          var signature = JSON.stringify(payloadMultiple);
          if (!packageAttempt || packageAttempt.signature !== signature) packageAttempt = {signature:signature,key:crypto.randomUUID()};
          var packageResult = await client.rpc('bc_registrar_compra_embalajes', Object.assign({},payloadMultiple,{p_idempotency_key:packageAttempt.key}));
          if (packageResult.error) throw packageResult.error;
          packageAttempt = null;
          resetPurchaseSelection();
          if (typeof window.bcNotificarCambioDatos === 'function') window.bcNotificarCambioDatos('compra', false);
          await actualizarYMostrarResultado();
          return;
        }
        // Preferir cola offline unificada si está mapeada compra_multiple
        if (typeof ejecutarOperacion === 'function' && typeof RPC_POR_TIPO !== 'undefined' && RPC_POR_TIPO.compra_multiple) {
          var r = await ejecutarOperacion('compra_multiple', payloadMultiple);
          if (!r.ok) throw (r.error || new Error('No se pudo registrar'));
          resetPurchaseSelection();
          if (r.offline) {
            msg('✓ Compra guardada localmente — se sincronizará al recuperar conexión. Los mínimos pendientes se configuran después desde Inventario.', true);
          } else {
            if (typeof window.bcNotificarCambioDatos === 'function') window.bcNotificarCambioDatos('compra', false);
            await actualizarYMostrarResultado();
          }
          return;
        }

        // Online: RPC atómica registrar_compra_multiple
        if (navigator.onLine) {
          var key = crypto.randomUUID();
          var res = await client.rpc('registrar_compra_multiple', Object.assign({}, payloadMultiple, { p_idempotency_key: key }));
          if (res.error) {
            var em = String((res.error && res.error.message) || res.error.code || 'error');
            if (typeof esErrorDeRed === 'function' && esErrorDeRed(res.error)) {
              throw new Error('No se pudo guardar la lista completa. No se registró ningún producto; revisa la conexión y vuelve a intentar.');
            }
            if (/could not find|42883|does not exist/i.test(em)) {
              throw new Error('No está disponible el registro de compras por lista. No se registró ningún producto.');
            }
            throw res.error;
          }
          resetPurchaseSelection();
          if (typeof window.bcNotificarCambioDatos === 'function') window.bcNotificarCambioDatos('compra', false);
          await actualizarYMostrarResultado();
          return;
        }

        throw new Error('Sin conexión y sin cola para guardar la lista completa. No se registró ningún producto.');
      } catch (e) {
        msg('No se pudo registrar la compra: ' +
          (typeof explicarError === 'function' ? explicarError(e, 'registrar compra') : (e && e.message) || 'error'), false);
      } finally {
        confirmar.disabled = false;
      }
    }
    document.getElementById('compra-multiple-add').addEventListener('click', add);
    producto.addEventListener('change', cargarPresentaciones);
    presentacion.addEventListener('change', actualizarCamposPresentacion);
    [cantidad, costo].forEach(function(el){
      el.addEventListener('keydown', function(e){
        if (e.key === 'Enter') { e.preventDefault(); add(); }
      });
    });
    lista.addEventListener('click', function(e){
      var b = e.target.closest('[data-compra-remove]');
      if (b) { lineas.splice(Number(b.dataset.compraRemove), 1); render(); }
    });
    if (picker) picker.addEventListener('change', function(event){
      var box = event.target.closest('[data-compra-select]');
      if (!box) return;
      var id = String(box.dataset.compraSelect);
      if (box.checked) selectedProducts[id] = true;
      else { delete selectedProducts[id]; delete productDrafts[id]; }
      renderProductPicker();
    });
    if (searchProducts) searchProducts.addEventListener('input', renderProductPicker);
    if (nextProducts) nextProducts.addEventListener('click', function(){ showPurchaseStep(2); });
    if (backProducts) backProducts.addEventListener('click', function(){ showPurchaseStep(1); });
    lista.addEventListener('input', function(event){
      if (event.target.matches('[data-compra-quantity],[data-compra-cost],[data-compra-factor]')) updatePurchaseTotal();
    });
    lista.addEventListener('change', function(event){
      if (!event.target.matches('[data-compra-presentation]')) return;
      var row = event.target.closest('[data-compra-detail]');
      if (!row) return;
      var association = (associationsByProduct[row.dataset.compraDetail] || []).find(function(item){ return String(item.presentacion_id) === String(event.target.value); });
      var custom = event.target.value === 'custom-package';
      var customFields = row.querySelector('[data-compra-custom]');
      if (customFields) { customFields.hidden = !custom; customFields.style.display = custom ? '' : 'none'; }
      var hint = row.querySelector('[data-compra-detail-help]');
      if (hint) hint.textContent = custom ? 'Cantidad de embalajes y costo por embalaje.' : association
        ? ((association.presentaciones && association.presentaciones.nombre || 'Presentación') + ' = ' + Number(association.factor) + ' unidades base. El costo se registra por esa presentación.')
        : 'Sin presentación: cantidad y costo en unidades base.';
      updatePurchaseTotal();
    });
    document.getElementById('compra-product-clear').addEventListener('click', function(){
      selectedProducts = Object.create(null); productDrafts = Object.create(null);
      renderProductPicker(); msg('', true);
    });
    limpiar.addEventListener('click', function(){
      resetPurchaseSelection();
      proveedor.value = '';
      fecha.value = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      producto.value = ''; presentacion.innerHTML = '<option value="" disabled selected hidden>Unidad base</option>';
      presActual = []; actualizarCamposPresentacion(); msg('', true);
    });
    confirmar.addEventListener('click', confirmarCompra);

    async function cargarDatosYRender(){
      if (typeof cargarAlmacenes === 'function' && !almacenes().length) {
        try { var a = await cargarAlmacenes(); if (Array.isArray(a)) _cache.almacenes = a; } catch (e) {}
      }
      if (typeof cargarProductos === 'function' && !productos().length) {
        try { var p = await cargarProductos(); if (Array.isArray(p)) _cache.productos = p; } catch (e) {}
      }
      poblar();
      render();
      renderProductPicker();
      if (producto.value) await cargarPresentaciones();
    }
    // La única entrada visible es Movimientos → Nueva compra.
    // El modal llama este hook al abrir para cargar solo los catálogos del formulario.
    if (!window.__BC_COMPRA_DATA_EVENTS__) {
      window.__BC_COMPRA_DATA_EVENTS__ = true;
      var compraRefreshTimer = null;
      window.addEventListener('bc:data-changed', function (event) {
        var detail = event.detail || {};
        var domains = detail.domains || [];
        if (detail.offline || !['stock', 'inventory', 'products', 'categories', 'warehouses'].some(function (domain) {
          return domains.indexOf(domain) >= 0;
        })) return;
        var openPanel = document.querySelector('#bc165-overlay #tab-compras.bc175-active');
        if (!openPanel) return;
        if (!detail.remote && detail.operation === 'compra') return;
        window.clearTimeout(compraRefreshTimer);
        compraRefreshTimer = window.setTimeout(async function () {
          try {
            if (typeof window.refrescarStockYSelects === 'function') await window.refrescarStockYSelects();
            await cargarDatosYRender();
          } catch (error) {
            console.warn('[BattleCruiser] No se pudo actualizar el catálogo de Nueva Compra:', error);
          }
        }, 180);
      });
    }
    window.__BC_COMPRAS_ACTIVAR = cargarDatosYRender;

    poblar();
    render();
    renderProductPicker();
    showPurchaseStep(1);
    actualizarCamposPresentacion();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
 + (costNumber/factor).toFixed(4).replace(/0+$/,'').replace(/\.$/,'') + ' por unidad' : '';
        if (Number.isFinite(quantity) && quantity > 0 && costValue !== '' && Number.isFinite(costNumber) && costNumber >= 0) {
          amount += quantity * costNumber; valid += 1;
        }
      });
      if (total) total.textContent = '$' + moneyLocal(amount);
      if (nLineas) nLineas.textContent = count + (count === 1 ? ' producto seleccionado' : ' productos seleccionados') + (valid < count ? ' · completa cantidades y costos' : '');
    }

    function resetPurchaseSelection(){
      lineas = [];
      selectedProducts = Object.create(null);
      productDrafts = Object.create(null);
      productStep = 1;
      if (stepProducts) stepProducts.hidden = false;
      if (stepDetails) stepDetails.hidden = true;
      if (searchProducts) searchProducts.value = '';
      renderProductPicker();
      render();
    }

    function collectPurchaseLines(){
      var nextLines = [];
      var rows = Array.from(lista.querySelectorAll('[data-compra-detail]'));
      for (var i = 0; i < rows.length; i += 1) {
        var row = rows[i], id = row.dataset.compraDetail;
        var item = productos().find(function(product){ return String(product.id) === id; });
        var quantityInput = row.querySelector('[data-compra-quantity]');
        var costInput = row.querySelector('[data-compra-cost]');
        var presentationSelect = row.querySelector('[data-compra-presentation]');
        var q = Number(quantityInput && quantityInput.value), c = Number(costInput && costInput.value);
        var association = (associationsByProduct[id] || []).find(function(value){ return String(value.presentacion_id) === String(presentationSelect && presentationSelect.value || ''); });
        if (!item || !Number.isFinite(q) || q <= 0 || !costInput || costInput.value.trim() === '' || !Number.isFinite(c) || c < 0) {
          msg('Completa una cantidad y un costo válido para cada producto seleccionado.', false);
          if (quantityInput && (!Number.isFinite(q) || q <= 0)) quantityInput.focus();
          else if (costInput) costInput.focus();
          return null;
        }
        if (association && !(Number(association.factor) > 0)) { msg('Una presentación no tiene factor válido. Corrige la selección.', false); return null; }
        var presentationName = association && association.presentaciones ? association.presentaciones.nombre : null;
        nextLines.push({
          key: id + '::' + (association ? association.presentacion_id : 'base'),
          producto_id: item.id, nombre: item.nombre,
          cantidad: association ? null : q,
          cantidad_presentacion: association ? q : null,
          cantidad_documento: q,
          presentacion_id: association ? association.presentacion_id : null,
          presentacion_nombre: presentationName,
          factor: association ? Number(association.factor) : 1,
          costo: c
        });
      }
      if (!nextLines.length) { msg('Selecciona al menos un producto.', false); return null; }
      return nextLines;
    }

    function render(){
      lista.innerHTML = lineas.length
        ? lineas.map(function(l, i){
            var etiqueta = l.presentacion_nombre
              ? (fmtNumCompra(l.cantidad_presentacion) + ' × ' + esc(l.presentacion_nombre))
              : (fmtNumCompra(l.cantidad) + ' unidades');
            var subtotal = (l.cantidad_documento * l.costo).toFixed(2);
            return '<div class="lista-item"><span><strong>' + esc(l.nombre) + '</strong>' +
              '<span class="muted"> · ' + etiqueta + ' · costo $' + moneyLocal(l.costo) + ' · $' + subtotal + '</span></span>' +
              '<button type="button" data-compra-remove="' + i + '">Eliminar</button></div>';
          }).join('')
        : '<p class="lista-estado">Todavía no hay productos en esta compra.</p>';
      var tot = lineas.reduce(function(s, l){ return s + l.cantidad_documento * l.costo; }, 0);
      total.textContent = '$' + moneyLocal(tot);
      if (nLineas) nLineas.textContent = fmtNumCompra(lineas.length) + (lineas.length === 1 ? ' línea' : ' líneas');
    }

    function add(){
      var p = productos().find(function(x){ return String(x.id) === String(producto.value); });
      var q = Number(cantidad.value);
      var c = Number(costo.value);
      var pres = presActual.find(function(x){ return x.presentacion_id === presentacion.value; });
      if (!p || !Number.isFinite(q) || q <= 0 || !Number.isFinite(c) || c < 0) {
        msg('Seleccioná producto y escribí cantidad/costo válidos.', false);
        return;
      }
      if (pres && !(Number(pres.factor) > 0)) {
        msg('La presentación no tiene factor válido.', false);
        return;
      }
      var key = p.id + '::' + (pres ? pres.presentacion_id : 'base');
      var existente = lineas.find(function(x){ return x.key === key; });
      if (existente) {
        existente.cantidad_documento += q;
        if (pres) existente.cantidad_presentacion = (Number(existente.cantidad_presentacion) || 0) + q;
        else existente.cantidad = (Number(existente.cantidad) || 0) + q;
      } else {
        lineas.push({
          key: key,
          producto_id: p.id,
          nombre: p.nombre,
          cantidad: pres ? null : q,
          cantidad_presentacion: pres ? q : null,
          cantidad_documento: q,
          presentacion_id: pres ? pres.presentacion_id : null,
          presentacion_nombre: pres && pres.presentaciones ? pres.presentaciones.nombre : null,
          factor: pres ? Number(pres.factor) : 1,
          costo: c
        });
      }
      cantidad.value = '';
      costo.value = '';
      msg('', true);
      render();
    }

    function mapLineasPayload(){
      return lineas.map(function(l){
        return {
          producto_id: l.producto_id,
          cantidad: l.cantidad,
          costo_unitario: l.costo,
          presentacion_id: l.presentacion_id,
          cantidad_presentacion: l.cantidad_presentacion
        };
      });
    }

    async function confirmarCompra(){
      if (!almacen.value) { msg('Selecciona el almacén de destino.', false); return; }
      if (productStep !== 2) { msg('Completa primero la selección de productos.', false); return; }
      var collected = collectPurchaseLines();
      if (!collected) return;
      lineas = collected;

      var tot = lineas.reduce(function(s, l){ return s + l.cantidad_documento * l.costo; }, 0);
      if (!window.confirm('¿Confirmar compra por $' + moneyLocal(tot) + ' al almacén seleccionado? Esto suma stock real.')) return;

      confirmar.disabled = true;
      msg('Registrando compra…', true);

      var payloadMultiple = {
        p_almacen_id: almacen.value,
        p_proveedor: (proveedor.value || '').trim() || null,
        p_fecha: fecha.value ? new Date(fecha.value).toISOString() : new Date().toISOString(),
        p_lineas: mapLineasPayload()
      };
      var productosComprados = Array.from(new Map(lineas.map(function(item){
        return [String(item.producto_id), { producto_id: item.producto_id, nombre: item.nombre }];
      })).values());
      var almacenNombre = almacen.selectedOptions && almacen.selectedOptions[0]
        ? almacen.selectedOptions[0].textContent
        : 'el almacén de destino';

      async function actualizarYMostrarResultado(){
        var refreshWarning = '';
        if (typeof refrescarStockYSelects === 'function') {
          try {
            await refrescarStockYSelects();
            if (window.__BC_STOCK_CONFIRMED__ === false) {
              refreshWarning = 'la lectura de existencias sigue pendiente.';
            }
          } catch (refreshError) {
            refreshWarning = String(refreshError && refreshError.message || refreshError);
          }
        }
        await mostrarResultadoCompraRegistrada(payloadMultiple.p_almacen_id, almacenNombre, productosComprados, refreshWarning);
      }

      try {
        // Preferir cola offline unificada si está mapeada compra_multiple
        if (typeof ejecutarOperacion === 'function' && typeof RPC_POR_TIPO !== 'undefined' && RPC_POR_TIPO.compra_multiple) {
          var r = await ejecutarOperacion('compra_multiple', payloadMultiple);
          if (!r.ok) throw (r.error || new Error('No se pudo registrar'));
          resetPurchaseSelection();
          if (r.offline) {
            msg('✓ Compra guardada localmente — se sincronizará al recuperar conexión. Los mínimos pendientes se configuran después desde Inventario.', true);
          } else {
            if (typeof window.bcNotificarCambioDatos === 'function') window.bcNotificarCambioDatos('compra', false);
            await actualizarYMostrarResultado();
          }
          return;
        }

        // Online: RPC atómica registrar_compra_multiple
        if (navigator.onLine) {
          var key = crypto.randomUUID();
          var res = await client.rpc('registrar_compra_multiple', Object.assign({}, payloadMultiple, { p_idempotency_key: key }));
          if (res.error) {
            var em = String((res.error && res.error.message) || res.error.code || 'error');
            if (typeof esErrorDeRed === 'function' && esErrorDeRed(res.error)) {
              throw new Error('No se pudo guardar la lista completa. No se registró ningún producto; revisa la conexión y vuelve a intentar.');
            }
            if (/could not find|42883|does not exist/i.test(em)) {
              throw new Error('No está disponible el registro de compras por lista. No se registró ningún producto.');
            }
            throw res.error;
          }
          resetPurchaseSelection();
          if (typeof window.bcNotificarCambioDatos === 'function') window.bcNotificarCambioDatos('compra', false);
          await actualizarYMostrarResultado();
          return;
        }

        throw new Error('Sin conexión y sin cola para guardar la lista completa. No se registró ningún producto.');
      } catch (e) {
        msg('No se pudo registrar la compra: ' +
          (typeof explicarError === 'function' ? explicarError(e, 'registrar compra') : (e && e.message) || 'error'), false);
      } finally {
        confirmar.disabled = false;
      }
    }
    document.getElementById('compra-multiple-add').addEventListener('click', add);
    producto.addEventListener('change', cargarPresentaciones);
    presentacion.addEventListener('change', actualizarCamposPresentacion);
    [cantidad, costo].forEach(function(el){
      el.addEventListener('keydown', function(e){
        if (e.key === 'Enter') { e.preventDefault(); add(); }
      });
    });
    lista.addEventListener('click', function(e){
      var b = e.target.closest('[data-compra-remove]');
      if (b) { lineas.splice(Number(b.dataset.compraRemove), 1); render(); }
    });
    if (picker) picker.addEventListener('change', function(event){
      var box = event.target.closest('[data-compra-select]');
      if (!box) return;
      var id = String(box.dataset.compraSelect);
      if (box.checked) selectedProducts[id] = true;
      else { delete selectedProducts[id]; delete productDrafts[id]; }
      renderProductPicker();
    });
    if (searchProducts) searchProducts.addEventListener('input', renderProductPicker);
    if (nextProducts) nextProducts.addEventListener('click', function(){ showPurchaseStep(2); });
    if (backProducts) backProducts.addEventListener('click', function(){ showPurchaseStep(1); });
    lista.addEventListener('input', function(event){
      if (event.target.matches('[data-compra-quantity],[data-compra-cost]')) updatePurchaseTotal();
    });
    lista.addEventListener('change', function(event){
      if (!event.target.matches('[data-compra-presentation]')) return;
      var row = event.target.closest('[data-compra-detail]');
      if (!row) return;
      var association = (associationsByProduct[row.dataset.compraDetail] || []).find(function(item){ return String(item.presentacion_id) === String(event.target.value); });
      var hint = row.querySelector('[data-compra-detail-help]');
      if (hint) hint.textContent = association
        ? ((association.presentaciones && association.presentaciones.nombre || 'Presentación') + ' = ' + Number(association.factor) + ' unidades base. El costo se registra por esa presentación.')
        : 'Sin presentación: cantidad y costo en unidades base.';
      updatePurchaseTotal();
    });
    document.getElementById('compra-product-clear').addEventListener('click', function(){
      selectedProducts = Object.create(null); productDrafts = Object.create(null);
      renderProductPicker(); msg('', true);
    });
    limpiar.addEventListener('click', function(){
      resetPurchaseSelection();
      proveedor.value = '';
      fecha.value = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      producto.value = ''; presentacion.innerHTML = '<option value="" disabled selected hidden>Unidad base</option>';
      presActual = []; actualizarCamposPresentacion(); msg('', true);
    });
    confirmar.addEventListener('click', confirmarCompra);

    async function cargarDatosYRender(){
      if (typeof cargarAlmacenes === 'function' && !almacenes().length) {
        try { var a = await cargarAlmacenes(); if (Array.isArray(a)) _cache.almacenes = a; } catch (e) {}
      }
      if (typeof cargarProductos === 'function' && !productos().length) {
        try { var p = await cargarProductos(); if (Array.isArray(p)) _cache.productos = p; } catch (e) {}
      }
      poblar();
      render();
      renderProductPicker();
      if (producto.value) await cargarPresentaciones();
    }
    // La única entrada visible es Movimientos → Nueva compra.
    // El modal llama este hook al abrir para cargar solo los catálogos del formulario.
    if (!window.__BC_COMPRA_DATA_EVENTS__) {
      window.__BC_COMPRA_DATA_EVENTS__ = true;
      var compraRefreshTimer = null;
      window.addEventListener('bc:data-changed', function (event) {
        var detail = event.detail || {};
        var domains = detail.domains || [];
        if (detail.offline || !['stock', 'inventory', 'products', 'categories', 'warehouses'].some(function (domain) {
          return domains.indexOf(domain) >= 0;
        })) return;
        var openPanel = document.querySelector('#bc165-overlay #tab-compras.bc175-active');
        if (!openPanel) return;
        if (!detail.remote && detail.operation === 'compra') return;
        window.clearTimeout(compraRefreshTimer);
        compraRefreshTimer = window.setTimeout(async function () {
          try {
            if (typeof window.refrescarStockYSelects === 'function') await window.refrescarStockYSelects();
            await cargarDatosYRender();
          } catch (error) {
            console.warn('[BattleCruiser] No se pudo actualizar el catálogo de Nueva Compra:', error);
          }
        }, 180);
      });
    }
    window.__BC_COMPRAS_ACTIVAR = cargarDatosYRender;

    poblar();
    render();
    renderProductPicker();
    showPurchaseStep(1);
    actualizarCamposPresentacion();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
