// BattleCruiser · Transferencias múltiples en una sola operación.
// v20261221.5 - force confirmed product catalog reads for transfer pickers.
(function () {
  'use strict';
  if (window.__BC_MOVIMIENTO_MULTIPLE__) return;
  window.__BC_MOVIMIENTO_MULTIPLE__ = true;
  function esc(v) { return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  // Age-restricted goods stay out of internal transfers; the database trigger is the final guard.
  function normalizarClaveRestriccion(value) {
    return String(value == null ? '' : value).normalize('NFD')
      .replace(/[\\u0300-\\u036f]/g, '').toLocaleLowerCase('es');
  }
  function productoRestringidoParaTransferencia(product) {
    if (!product || product.restringida_por_edad !== false) return true;
    const rows = (typeof _cache !== 'undefined' && Array.isArray(_cache.productos)) ? _cache.productos : [];
    const parentId = String(product.producto_padre_id || '').trim();
    const parent = parentId ? rows.find(row => String(row.id) === parentId) : null;
    if (parentId && !parent) return true;
    if (parent && parent.restringida_por_edad !== false) return true;
    const categoryRows = [product.categorias, parent && parent.categorias]
      .flatMap(value => Array.isArray(value) ? value : [value])
      .filter(Boolean);
    if (categoryRows.some(category => category.restringida_por_edad !== false)) return true;
    const labels = [product.nombre, product.categoria_nombre, parent && parent.nombre, parent && parent.categoria_nombre]
      .concat(categoryRows.map(category => category && category.nombre))
      .filter(Boolean);
    const blocked = /(^|[^a-z0-9])(tabaco|cigarros?|cigarrillos?|nicotina|vapes?|vapers?|vapeadores?|alcohol|cervezas?|licores?|ron|vodka|whisk(y|ey)|vinos?|aguardiente)([^a-z0-9]|$)/;
    return labels.some(label => blocked.test(normalizarClaveRestriccion(label)));
  }
  function productos() {
    const rows = (typeof _cache !== 'undefined' && Array.isArray(_cache.productos)) ? _cache.productos : [];
    const operational = typeof productosOperativos === 'function'
      ? productosOperativos(rows)
      : rows.filter(p => !p.inventario_mixto || !!p.producto_padre_id);
    return operational.filter(product => !productoRestringidoParaTransferencia(product));
  }
  function almacenes() { return (typeof _cache !== 'undefined' && Array.isArray(_cache.almacenes)) ? _cache.almacenes : []; }
  // A transfer search must use a catalog read confirmed by Supabase, never a
  // silent IndexedDB fallback from withCache(). That fallback can omit newly
  // created or recently changed products while looking like a successful refresh.
  async function refrescarCatalogoProductosDesdeSupabase() {
    const api = window.client || (typeof client !== 'undefined' ? client : null);
    try {
      if (!api || typeof api.from !== 'function') throw new Error('Cliente Supabase no disponible para actualizar el catálogo.');
      const result = await api.from('productos')
        .select('id, nombre, unidad, precio_normal, precio_mayorista, activo, imagen_url, categoria_id, presentacion_id, inventario_mixto, producto_padre_id, variante_nombre, archivado_at, archivado_por, motivo_archivo, restringida_por_edad, categorias(nombre, restringida_por_edad), presentaciones(nombre)')
        .order('nombre');
      if (result && result.error) throw result.error;
      if (!result || !Array.isArray(result.data)) throw new Error('Supabase no devolvió un catálogo de productos válido.');
      _cache.productos = result.data;
      window.__BC_TRANSFER_PRODUCT_CATALOG_CONFIRMED__ = true;
      window.__BC_TRANSFER_PRODUCT_CATALOG_ERROR__ = null;
      return result.data;
    } catch (error) {
      window.__BC_TRANSFER_PRODUCT_CATALOG_CONFIRMED__ = false;
      window.__BC_TRANSFER_PRODUCT_CATALOG_ERROR__ = error && error.message ? error.message : 'No se pudo confirmar el catálogo de productos.';
      throw error;
    }
  }
  window.__BC_TRANSFER_PRODUCT_CATALOG_REFRESH__ = refrescarCatalogoProductosDesdeSupabase;
  function stockDisponible(productId, warehouseId) {
    if (typeof window.stockDisponibleOrigen === 'function') return window.stockDisponibleOrigen(productId, warehouseId);
    const snapshot = window.__BC_TRANSFER_STOCK_SNAPSHOT__;
    const rows = Array.isArray(snapshot) ? snapshot : ((typeof _cache !== 'undefined' && Array.isArray(_cache.stock)) ? _cache.stock : []);
    const row = rows.find(s => String(s.producto_id) === String(productId) && String(s.almacen_id) === String(warehouseId));
    if (Array.isArray(snapshot)) return { cantidad: row ? Number(row.cantidad) || 0 : 0, aproximado: false };
    return row ? { cantidad: Number(row.cantidad) || 0, aproximado: false } : null;
  }
  function fmt(v) { return typeof window.numberFmt === 'function' ? window.numberFmt(v) : String(v == null ? 0 : v); }
  let lineas = [], enviando = false, selectors = null, catalogosRefreshPromise = null, stockRefreshPromise = null;
  let transferRecipients = [];
  let selectedProductIds = Object.create(null), transferDrafts = Object.create(null), transferStep = 1;
  if (!Array.isArray(window.__BC_TRANSFER_STOCK_SNAPSHOT__)) window.__BC_TRANSFER_STOCK_SNAPSHOT__ = null;
  if (typeof window.__BC_TRANSFER_STOCK_CONFIRMED__ !== 'boolean') window.__BC_TRANSFER_STOCK_CONFIRMED__ = false;
  if (typeof window.__BC_TRANSFER_STOCK_USER_ID__ !== 'string') window.__BC_TRANSFER_STOCK_USER_ID__ = null;
  if (typeof window.__BC_TRANSFER_PRODUCT_CATALOG_CONFIRMED__ !== 'boolean') window.__BC_TRANSFER_PRODUCT_CATALOG_CONFIRMED__ = false;
  if (typeof window.__BC_TRANSFER_PRODUCT_CATALOG_ERROR__ !== 'string') window.__BC_TRANSFER_PRODUCT_CATALOG_ERROR__ = null;

  function feedback(message, success) {
    const el = document.getElementById('mov-multiple-msg');
    if (!el) return;
    el.textContent = message || '';
    el.className = 'msg mov-transfer-feedback' + (success ? ' success' : message ? ' error' : '');
    el.setAttribute('role', 'status'); el.setAttribute('aria-live', 'polite');
  }
  function producto(id) { return productos().find(p => String(p.id) === String(id)) || null; }

  const RECEIVER_SNAPSHOT = 'listar_receptores_transferencia';
  let receiverOwnerId = '', receiverGeneration = 0, receiverRequest = null, receiverLoaded = false;
  function receiverOwner() {
    const id = typeof usuarioIdParaCola === 'function' ? usuarioIdParaCola() :
      (typeof _usuarioActualId !== 'undefined' ? _usuarioActualId : null);
    if (!id || typeof window.tienePermiso !== 'function' || !window.tienePermiso('transferencias','crear')) return '';
    // A new session must not inherit the previous user's still-loading permissions.
    if (typeof _usuarioActual !== 'undefined' && (String(_usuarioActual?.id || '') !== String(id) || _usuarioActual?.activo === false)) return '';
    return String(id);
  }
  function normalizeRecipients(data) {
    if (!Array.isArray(data)) return [];
    const seen = new Set();
    return data.filter(u => u && typeof u.id === 'string' && u.id && typeof u.nombre === 'string' && u.nombre.trim() && !seen.has(u.id) && seen.add(u.id))
      .map(u => ({id:u.id,nombre:u.nombre.trim()}));
  }
  function renderRecipients(rows, message, preserve) {
    const select = document.getElementById('mov-multiple-recibido-por');
    const note = document.getElementById('mov-transfer-receiver-status');
    transferRecipients = rows;
    if (!select) return;
    const previous = preserve ? select.value : '';
    select.innerHTML = '<option value="">' + esc(rows.length ? 'Seleccionar quién recibe…' : message) + '</option>' +
      rows.map(user => '<option value="' + esc(user.id) + '">' + esc(user.nombre) + '</option>').join('');
    if (rows.some(user => user.id === previous)) select.value = previous;
    select.disabled = rows.length === 0;
    if (note) note.textContent = message || '';
  }
  function resetRecipients(message) {
    if(receiverOwnerId)limpiarCompartir();
    receiverGeneration++; receiverOwnerId = ''; receiverRequest = null; receiverLoaded = false;
    renderRecipients([], message || 'Responsables no disponibles', false);
  }
  function recipientNetworkError(error) {
    const code = String(error?.code || '');
    if ([401,403].includes(Number(error?.status)) || ['42501','PGRST301','PGRST302','BC_RECIPIENT_SESSION'].includes(code)) return false;
    return !navigator.onLine || window.__BC_OFFLINE_AUTH__ === true || error?.bcTimeout === true ||
      error?.name === 'AbortError' || (typeof esErrorDeRed === 'function' && esErrorDeRed(error));
  }
  function cargarReceptores() {
    const owner = receiverOwner();
    if (!owner) { resetRecipients('Espera a que se validen tus permisos.'); return Promise.resolve(false); }
    if (receiverOwnerId !== owner) {
      resetRecipients('Cargando responsables…');
      receiverOwnerId = owner;
    }
    if (receiverRequest) return receiverRequest;
    const generation = receiverGeneration;
    const current = () => receiverGeneration === generation && receiverOwnerId === owner && receiverOwner() === owner;
    const offline = () => !navigator.onLine || window.__BC_OFFLINE_AUTH__ === true;
    const install = (rows, message) => {
      if (!current()) return false;
      receiverLoaded = true;
      renderRecipients(rows,message,true);
      return rows.length > 0;
    };
    const restore = async () => {
      if (!current()) return false;
      if (receiverLoaded) return install(transferRecipients,transferRecipients.length ? 'Lista local · se validará al sincronizar.' : 'No hay responsables disponibles en la copia local.');
      const saved = await window.bcOfflineReadRpcSnapshot?.(RECEIVER_SNAPSHOT,{});
      if (!current()) return false;
      if (saved?.found && Array.isArray(saved.data)) {
        const rows = normalizeRecipients(saved.data);
        return install(rows,rows.length ? 'Lista local · se validará al sincronizar.' : 'No hay responsables disponibles en la copia local.');
      }
      renderRecipients([], 'Sin copia local de responsables. Conéctate una vez para cargarla.', false);
      return false;
    };
    const query = async () => {
      if (offline()) return restore();
      const api = window.client || (typeof client !== 'undefined' ? client : null);
      if (!api?.auth?.getSession || typeof api.rpc !== 'function') return restore();
      try {
        const sessionRequest = api.auth.getSession();
        const session = typeof bcConTimeout === 'function' ? await bcConTimeout(sessionRequest,5000,'sesión de receptores') : await sessionRequest;
        if (!current()) return false;
        if (session?.error || String(session?.data?.session?.user?.id || '') !== owner) {
          const e = new Error('La sesión no coincide con el catálogo.'); e.code = 'BC_RECIPIENT_SESSION'; throw e;
        }
        const request = api.rpc('listar_receptores_transferencia');
        const result = typeof bcConTimeout === 'function' ? await bcConTimeout(request,5000,'receptores de transferencia') : await request;
        if (!current()) return false;
        if (result?.error) {
          const e = new Error(result.error.message || 'Consulta rechazada.');
          e.code = result.error.code; e.status = result.status || result.error.status; throw e;
        }
        if (!Array.isArray(result?.data)) throw new Error('Respuesta de catálogo inválida.');
        const rows = normalizeRecipients(result.data);
        const available = install(rows,rows.length ? '' : 'No hay responsables autorizados.');
        if (current()) await window.bcOfflineRememberRpcSnapshot?.(RECEIVER_SNAPSHOT,{},rows);
        return current() && available;
      } catch (error) {
        if (!current()) return false;
        if (recipientNetworkError(error)) return restore();
        // A permission/auth rejection must never resurrect the previous list.
        receiverLoaded = false;
        renderRecipients([],'No se pudo validar la lista de responsables.',false);
        if (current()) await window.bcOfflineRememberRpcSnapshot?.(RECEIVER_SNAPSHOT,{},[]);
        return false;
      }
    };
    const run = Promise.resolve().then(query).catch(() => {
      if (current()) renderRecipients([],'No se pudo recuperar la lista de responsables.',false);
      return false;
    });
    receiverRequest = run;
    run.finally(() => { if (receiverRequest === run) receiverRequest = null; });
    return run;
  }

  function limpiarCompartir() {
    const host = document.getElementById('mov-transfer-share');
    if (host) host.innerHTML = '';
  }

  function normalizarNombreComprobante(value) {
    return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLocaleLowerCase().replace(/\s+/g, ' ');
  }

  // Never replace the complete local receipt with a partial server response.
  // Older deployed RPCs omit producto_id, so name matching remains compatible.
  function comprobanteIncluyeTodasLasLineas(data, expectedLines) {
    if (!Array.isArray(data?.lineas) || !Array.isArray(expectedLines) ||
        data.lineas.length !== expectedLines.length || expectedLines.length === 0) return false;
    const unmatched = expectedLines.slice();
    for (const actual of data.lineas) {
      const matchIndex = unmatched.findIndex(expected => {
        const actualId = actual && actual.producto_id;
        const expectedId = expected && expected.producto_id;
        const identityMatches = actualId != null && expectedId != null
          ? String(actualId) === String(expectedId)
          : normalizarNombreComprobante(actual && actual.nombre) === normalizarNombreComprobante(expected && expected.nombre);
        const actualQty = Number(actual && actual.cantidad);
        const expectedQty = Number(expected && expected.cantidad);
        return identityMatches && Number.isFinite(actualQty) && Number.isFinite(expectedQty) &&
          Math.abs(actualQty - expectedQty) <= 1e-9;
      });
      if (matchIndex < 0) return false;
      unmatched.splice(matchIndex, 1);
    }
    return unmatched.length === 0;
  }

  function mostrarComprobante(data,pending) {
    const host = document.getElementById('mov-transfer-share');
    if (!host) return false;
    const rows = Array.isArray(data && data.lineas) ? data.lineas : [];
    let message = '';
    try {
      if (typeof window.bcTransferReceiptText === 'function') message = window.bcTransferReceiptText(data, pending);
    } catch (error) {
      console.warn('[BattleCruiser] No se pudo formatear el comprobante:', error);
    }
    if (!message) {
      const amount = value => new Intl.NumberFormat('es-ES', { maximumFractionDigits: 3 }).format(Number(value) || 0);
      message = [
        'Entradas · ' + String(data && data.almacen || 'Almacén no identificado'),
        'Fecha: ' + String(data && data.fecha || 'No disponible'),
        'Recibe: ' + String(data && data.recibe || 'Sin asignar'),
        ...(pending ? ['Pendiente de sincronización con BattleCruiser'] : []),
        '',
        ...rows.map(item => '- ' + amount(item && item.cantidad) + ' ' + String(item && item.nombre || 'Producto no identificado'))
      ].join('\n');
    }
    try {
      if (typeof window.bcRenderTransferShare === 'function') window.bcRenderTransferShare(host, message, 'mov-transfer-share-btn');
      else host.replaceChildren();
    } catch (error) {
      console.warn('[BattleCruiser] No se pudo crear el botón de compartir; se conserva el mensaje:', error);
      host.replaceChildren();
    }
    const preview = document.createElement('details');
    preview.id = 'mov-transfer-receipt-preview';
    preview.className = 'mov-transfer-receipt-preview';
    const summary = document.createElement('summary');
    summary.textContent = 'Ver mensaje completo · ' + rows.length + ' productos';
    const body = document.createElement('pre');
    body.id = 'mov-transfer-receipt-text';
    body.className = 'mov-transfer-receipt-text';
    body.textContent = message;
    preview.appendChild(summary);
    preview.appendChild(body);
    host.appendChild(preview);
    return true;
  }

  async function prepararMensajeCompartir(transferenciaId, owner, expectedLines) {
    const api = window.client || (typeof client !== 'undefined' ? client : null);
    if (!api || typeof api.rpc !== 'function') return false;
    const result = await api.rpc('obtener_transferencia_compartir', { p_transferencia_id: transferenciaId });
    if (result?.error) throw result.error;
    const data = result?.data;
    if (receiverOwner() !== owner || !data?.fecha || !data?.almacen || !data?.recibe) return false;
    if (!comprobanteIncluyeTodasLasLineas(data, expectedLines)) {
      console.warn('[BattleCruiser] Se conserva el comprobante local: la respuesta remota no contiene todos los productos y cantidades.');
      return false;
    }
    return mostrarComprobante(data, false);
  }

  function poblarSelects() {
    if (!selectors) return;
    const old = { o: selectors.origin.value, d: selectors.destination.value, p: selectors.product.value };
    const as = almacenes(), ps = productos().filter(p => p.activo !== false && p.estado !== false);
    selectors.origin.innerHTML = '<option value="" disabled selected hidden>Origen</option>' + as.map(a => '<option value="' + esc(a.id) + '">' + esc(a.nombre) + '</option>').join('');
    selectors.destination.innerHTML = '<option value="" disabled selected hidden>Destino</option>' + as.map(a => '<option value="' + esc(a.id) + '">' + esc(a.nombre) + '</option>').join('');
    selectors.product.innerHTML = '<option value="" disabled selected hidden>Producto</option>' + ps.map(p => '<option value="' + esc(p.id) + '">' + esc(p.nombre) + '</option>').join('');
    if (as.some(a => String(a.id) === old.o)) selectors.origin.value = old.o;
    if (as.some(a => String(a.id) === old.d)) selectors.destination.value = old.d;
    if (ps.some(p => String(p.id) === old.p)) selectors.product.value = old.p;
  }
  function asegurarCatalogos() {
    // The personnel list is independent of stock/auth refresh; local reads must not wait for network.
    const receiverLoad = cargarReceptores();
    if (typeof window.tienePermiso === 'function' && !window.tienePermiso('transferencias','crear')) {
      window.__BC_TRANSFER_STOCK_CONFIRMED__ = false;
      window.__BC_TRANSFER_STOCK_SNAPSHOT__ = null;
      window.__BC_TRANSFER_STOCK_USER_ID__ = null;
      window.__BC_TRANSFER_STOCK_ERROR__ = 'Tu usuario no tiene permiso para crear transferencias.';
      return receiverLoad;
    }
    if (catalogosRefreshPromise) return Promise.all([catalogosRefreshPromise,receiverLoad]);
    catalogosRefreshPromise = (async function () {
      poblarSelects();
      const api = window.client || (typeof client !== 'undefined' ? client : null);
      if (!api || !api.auth || typeof api.auth.getSession !== 'function') {
        window.__BC_TRANSFER_STOCK_CONFIRMED__ = false;
        window.__BC_TRANSFER_STOCK_ERROR__ = 'Cliente Supabase no disponible.';
        return;
      }
      try {
        const authState = await api.auth.getSession();
        if (!authState || authState.error || !authState.data || !authState.data.session || !authState.data.session.user) {
          window.__BC_TRANSFER_STOCK_CONFIRMED__ = false;
          window.__BC_TRANSFER_STOCK_SNAPSHOT__ = null;
          window.__BC_TRANSFER_STOCK_USER_ID__ = null;
          return;
        }
        const currentUserId = String(authState.data.session.user.id || '');
        if (window.__BC_TRANSFER_STOCK_USER_ID__ !== currentUserId) {
          window.__BC_TRANSFER_STOCK_SNAPSHOT__ = null;
          window.__BC_TRANSFER_STOCK_CONFIRMED__ = false;
          window.__BC_TRANSFER_STOCK_USER_ID__ = currentUserId;
        }
      } catch (_) {
        window.__BC_TRANSFER_STOCK_CONFIRMED__ = false;
        window.__BC_TRANSFER_STOCK_SNAPSHOT__ = null;
        window.__BC_TRANSFER_STOCK_USER_ID__ = null;
        return;
      }
      try {
        if (!almacenes().length && typeof window.refrescarAlmacenes === 'function') await window.refrescarAlmacenes();
        const canReadOnline = navigator.onLine && window.__BC_OFFLINE_AUTH__ !== true &&
          !(typeof window.estaRealmenteDesconectado === 'function' && window.estaRealmenteDesconectado());
        if (canReadOnline) await refrescarCatalogoProductosDesdeSupabase();
        else if (!productos().length && typeof window.refrescarProductos === 'function') await window.refrescarProductos();
        if (canReadOnline && window.__BC_TRANSFER_STOCK_CONFIRMED__ !== true) await actualizarInventarioConfirmado();
      } catch (error) {
        window.__BC_TRANSFER_STOCK_CONFIRMED__ = false;
        window.__BC_TRANSFER_STOCK_ERROR__ = error && error.message ? error.message : 'No se pudieron cargar los catálogos de transferencia.';
        console.warn('[BattleCruiser] No se pudieron cargar catálogos de transferencia:', error);
      }
      poblarSelects(); renderTransferProductPicker(); actualizarStockHint();
      await receiverLoad;
    })();
    return catalogosRefreshPromise.finally(function () { catalogosRefreshPromise = null; });
  }
  async function ejecutarActualizacionInventarioConfirmado() {
    const api = window.client || (typeof client !== 'undefined' ? client : null);
    if (typeof window.tienePermiso === 'function' && !window.tienePermiso('transferencias','crear')) {
      window.__BC_TRANSFER_STOCK_CONFIRMED__ = false;
      window.__BC_TRANSFER_STOCK_SNAPSHOT__ = null;
      window.__BC_TRANSFER_STOCK_USER_ID__ = null;
      window.__BC_TRANSFER_STOCK_ERROR__ = 'Tu usuario no tiene permiso para crear transferencias.';
      return false;
    }
    if (!navigator.onLine || !api || !api.auth || typeof api.auth.getSession !== 'function' || typeof api.rpc !== 'function') {
      window.__BC_TRANSFER_STOCK_CONFIRMED__ = false;
      window.__BC_TRANSFER_STOCK_ERROR__ = 'No hay conexión o cliente Supabase autenticado disponible.';
      return false;
    }
    try {
      const auth = await api.auth.getSession();
      if (!auth || auth.error || !auth.data || !auth.data.session || !auth.data.session.user || !auth.data.session.access_token) {
        window.__BC_TRANSFER_STOCK_CONFIRMED__ = false;
        window.__BC_TRANSFER_STOCK_ERROR__ = 'No hay una sesión autenticada activa.';
        return false;
      }
      const expiry = Number(auth.data.session.expires_at || 0) * 1000;
      if (expiry && expiry < Date.now() + 30000 && typeof api.auth.refreshSession === 'function') {
        const refreshed = await api.auth.refreshSession();
        if (!refreshed || refreshed.error || !refreshed.data || !refreshed.data.session || !refreshed.data.session.access_token) {
          throw (refreshed && refreshed.error) || new Error('No se pudo renovar la sesión.');
        }
      }
      const request = api.rpc('bc_stock_operativo');
      const result = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Supabase tardó demasiado al consultar las existencias (20 s).')), 20000);
        Promise.resolve(request).then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
      });
      if (result && result.error) throw result.error;
      if (!result || !Array.isArray(result.data)) throw new Error('Supabase no devolvió una lista válida de existencias.');
      window.__BC_TRANSFER_STOCK_SNAPSHOT__ = result.data.map(row => ({
        id: row.id, producto_id: row.producto_id, almacen_id: row.almacen_id,
        cantidad: row.cantidad, minimo: row.minimo, producto_nombre: row.producto_nombre, almacen_nombre: row.almacen_nombre
      }));
      window.__BC_TRANSFER_STOCK_USER_ID__ = auth.data.session.user.id;
      window.__BC_TRANSFER_STOCK_CONFIRMED__ = true;
      window.__BC_TRANSFER_STOCK_ERROR__ = null;
      window.__BC_TRANSFER_STOCK_LAST_SYNC__ = Date.now();
      poblarSelects();
      if (selectors && selectors.origin && selectors.origin.value) {
        reconciliarSeleccionTransferenciaConStock(selectors.origin.value);
      }
      renderTransferProductPicker();
      render();
      actualizarStockHint();
      return true;
    } catch (error) {
      window.__BC_TRANSFER_STOCK_CONFIRMED__ = false;
      window.__BC_TRANSFER_STOCK_SNAPSHOT__ = null;
      window.__BC_TRANSFER_STOCK_ERROR__ = error && error.message ? error.message : 'Error al leer el inventario desde Supabase.';
      return false;
    }
  }
  function actualizarInventarioConfirmado() {
    if (stockRefreshPromise) return stockRefreshPromise;
    const request = ejecutarActualizacionInventarioConfirmado();
    stockRefreshPromise = request.finally(function () { stockRefreshPromise = null; });
    return stockRefreshPromise;
  }
  window.__BC_TRANSFER_STOCK_REFRESH__ = actualizarInventarioConfirmado;

  function validarStock(id, amount, source) {
    if (window.__BC_TRANSFER_STOCK_CONFIRMED__ !== true) return { ok: true, validacionPendiente: true };
    const info = stockDisponible(id, source);
    if (!info) return { ok: true, info: null };
    const available = Number(info.cantidad) || 0;
    return available < amount
      ? { ok: false, message: 'Stock insuficiente. Disponible: ' + fmt(available) + (info.aproximado ? ' · estimado con pendientes' : '') + '.' }
      : { ok: true, info };
  }
  function actualizarStockHint() {
    const hint = document.getElementById('mov-multiple-stock');
    if (!hint || !selectors) return;
    if (!selectors.origin.value) {
      hint.textContent = 'Selecciona primero el almacén de origen para consultar existencias.';
      hint.className = 'muted mov-transfer-stock'; return;
    }
    if (window.__BC_TRANSFER_STOCK_CONFIRMED__ !== true) {
      hint.textContent = 'El inventario del almacén de origen todavía no está confirmado.';
      hint.className = 'muted mov-transfer-stock is-low'; return;
    }
    const selectedCount = Object.keys(selectedProductIds).filter(id => selectedProductIds[id]).length;
    hint.textContent = selectedCount
      ? 'Existencias confirmadas para ' + selectedCount + ' producto(s) seleccionados.'
      : 'Elige los productos que quieres trasladar; el stock se comprobará de nuevo antes de registrar.';
    hint.className = 'muted mov-transfer-stock'; return;
    if (window.__BC_TRANSFER_STOCK_CONFIRMED__ !== true) {
      hint.textContent = window.__BC_TRANSFER_STOCK_ERROR__ ? 'Existencias sin confirmar: ' + window.__BC_TRANSFER_STOCK_ERROR__ : 'Actualiza existencias para consultar el stock real.';
      hint.className = 'muted mov-transfer-stock is-low'; return;
    }
    const info = stockDisponible(selectors.product.value, selectors.origin.value);
    if (!info) { hint.textContent = 'Stock disponible: no confirmado en la caché actual.'; hint.className = 'muted mov-transfer-stock'; return; }
    hint.textContent = 'Disponible en origen: ' + fmt(info.cantidad) + (info.aproximado ? ' · estimado con operaciones pendientes' : '');
    hint.className = 'muted mov-transfer-stock' + (Number(info.cantidad) <= 0 ? ' is-low' : '');
  }
  function render() {
    const host = document.getElementById('mov-multiple-lineas'), count = document.getElementById('mov-multiple-count');
    if (!host) return;
    host.innerHTML = lineas.length ? lineas.map((l, i) => {
      const info = stockDisponible(l.producto_id, selectors && selectors.origin.value);
      const available = window.__BC_TRANSFER_STOCK_CONFIRMED__ === true && info ? fmt(info.cantidad) + ' disponibles' : 'Stock pendiente de validar';
      return '<article class="mov-transfer-detail-row" data-mov-detail="' + esc(l.producto_id) + '">' +
        '<div><strong>' + esc(l.nombre) + '</strong><small>' + esc(available) + '</small></div>' +
        '<label>Cantidad a transferir<input type="number" min="0.0001" step="any" inputmode="decimal" data-mov-quantity="' + esc(l.producto_id) + '" value="' + (transferDrafts[String(l.producto_id)] || '') + '" placeholder="Cantidad"></label>' +
      '</article>';
    }).join('') : '<p class="mov-transfer-empty">Vuelve al paso anterior y selecciona los productos.</p>';
    if (count) count.textContent = fmt(lineas.length);
  }

  function reconciliarSeleccionTransferenciaConStock(source) {
    if (!source || !navigator.onLine || window.__BC_OFFLINE_AUTH__ === true ||
        (typeof window.estaRealmenteDesconectado === 'function' && window.estaRealmenteDesconectado()) ||
        window.__BC_TRANSFER_STOCK_CONFIRMED__ !== true) return [];
    const removed = [];
    Object.keys(selectedProductIds).forEach(id => {
      if (!selectedProductIds[id]) return;
      const info = stockDisponible(id, source);
      if (!info || !(Number(info.cantidad) > 0)) {
        delete selectedProductIds[id];
        delete transferDrafts[id];
        removed.push(id);
      }
    });
    if (removed.length) {
      const removedSet = new Set(removed);
      lineas = lineas.filter(item => !removedSet.has(String(item.producto_id)));
    }
    return removed;
  }

  function normalizarBusquedaTransferencia(value) {
    const text=String(value||'').toLocaleLowerCase().trim();
    return (typeof text.normalize==='function'?text.normalize('NFD').replace(/[\u0300-\u036f]/g,''):text).replace(/\s+/g,' ');
  }
  function productoCoincideBusquedaTransferencia(product,query) {
    if(!query)return true;
    const rows=(typeof _cache!=='undefined'&&Array.isArray(_cache.productos))?_cache.productos:productos();
    const parent=product&&product.producto_padre_id?rows.find(row=>String(row.id)===String(product.producto_padre_id)):null;
    const searchable=normalizarBusquedaTransferencia([product&&product.nombre,parent&&parent.nombre,product&&product.codigo,product&&product.codigo_barras].filter(Boolean).join(' '));
    return searchable.includes(query);
  }
  function hasRestrictedStockMatch(query,warehouseId) {
    if(!query||!warehouseId||window.__BC_TRANSFER_STOCK_CONFIRMED__!==true)return false;
    const rows=(typeof _cache!=='undefined'&&Array.isArray(_cache.productos))?_cache.productos:[];
    const operational=typeof productosOperativos==='function'?productosOperativos(rows):rows.filter(p=>!p.inventario_mixto||!!p.producto_padre_id);
    return operational.some(product=>{
      if(!product||product.activo===false||product.estado===false||!productoRestringidoParaTransferencia(product))return false;
      if(!productoCoincideBusquedaTransferencia(product,query))return false;
      const info=stockDisponible(product.id,warehouseId);
      return !!info&&Number(info.cantidad)>0;
    });
  }

  function renderTransferProductPicker() {
    const host = document.getElementById('mov-transfer-product-picker');
    const search = document.getElementById('mov-transfer-product-search');
    const next = document.getElementById('mov-transfer-next');
    if (!host) return;
    const query = normalizarBusquedaTransferencia(search && search.value || '');
    const source = selectors && selectors.origin ? selectors.origin.value : '';
    const canReadOnline = navigator.onLine && window.__BC_OFFLINE_AUTH__ !== true &&
      !(typeof window.estaRealmenteDesconectado === 'function' && window.estaRealmenteDesconectado());
    if (canReadOnline && window.__BC_TRANSFER_PRODUCT_CATALOG_CONFIRMED__ !== true) {
      host.innerHTML = '<p class="mov-transfer-empty">' + esc(window.__BC_TRANSFER_PRODUCT_CATALOG_ERROR__ || 'Actualiza el catálogo desde Supabase antes de buscar productos.') + '</p>';
      if (next) { next.disabled = true; next.textContent = 'Siguiente · 0'; }
      return;
    }
    if (canReadOnline && window.__BC_TRANSFER_STOCK_CONFIRMED__ !== true) {
      host.innerHTML = '<p class="mov-transfer-empty">' + esc(window.__BC_TRANSFER_STOCK_ERROR__ || 'No se pudieron confirmar las existencias. Pulsa «Actualizar existencias» para volver a intentarlo.') + '</p>';
      if (next) { next.disabled = true; next.textContent = 'Siguiente · 0'; }
      return;
    }
    const filterByConfirmedStock = !!(source && canReadOnline && window.__BC_TRANSFER_STOCK_CONFIRMED__ === true);
    const rows = productos().filter(p => {
      if (p.activo === false || p.estado === false) return false;
      if (query && !productoCoincideBusquedaTransferencia(p,query)) return false;
      if (!filterByConfirmedStock) return true;
      const info = stockDisponible(p.id, source);
      return !!info && Number(info.cantidad) > 0;
    });
    host.innerHTML = rows.map(p => {
      const id = String(p.id);
      const info = filterByConfirmedStock ? stockDisponible(p.id, source) : null;
      const availability = info ? 'Disponible: ' + fmt(info.cantidad) : 'Unidad base';
      return '<label class="mov-transfer-choice"><input type="checkbox" data-mov-select="' + esc(id) + '"' +
        (selectedProductIds[id] ? ' checked' : '') + '><span><strong>' + esc(p.nombre) + '</strong><small>' + esc(availability) + '</small></span></label>';
    }).join('') || (filterByConfirmedStock
      ? (hasRestrictedStockMatch(query,source)
        ? '<p class="mov-transfer-empty">No hay resultados disponibles para transferir con esta b\u00fasqueda. Algunos art\u00edculos coincidentes pueden estar ocultos por restricciones de edad.</p>'
        : '<p class="mov-transfer-empty">No hay productos disponibles con existencias en el almac\u00e9n de origen que coincidan con esta b\u00fasqueda.</p>')
      : '<p class="mov-transfer-empty">No hay productos que coincidan con esta b\u00fasqueda.</p>');
    const count = Object.keys(selectedProductIds).filter(id => selectedProductIds[id]).length;
    if (next) { next.disabled = count === 0; next.textContent = 'Siguiente · ' + count; }
  }

  async function refrescarCatalogoPorAlmacenOrigen() {
    actualizarStockHint();
    if (!selectors || !selectors.origin.value) {
      renderTransferProductPicker();
      return;
    }
    const canReadOnline = navigator.onLine && window.__BC_OFFLINE_AUTH__ !== true &&
      !(typeof window.estaRealmenteDesconectado === 'function' && window.estaRealmenteDesconectado());
    if (!canReadOnline) {
      // Do not apply a stale online snapshot while in a real offline session.
      // Keep the full catalogue available and let the canonical queue validate
      // the transfer when connectivity returns.
      window.__BC_TRANSFER_STOCK_CONFIRMED__ = false;
      window.__BC_TRANSFER_STOCK_SNAPSHOT__ = null;
      window.__BC_TRANSFER_STOCK_ERROR__ = 'Sin conexión: la validación se hará al sincronizar.';
      renderTransferProductPicker();
      actualizarStockHint();
      feedback('Sin conexión: se muestra el catálogo completo; el stock se validará al sincronizar.', true);
      return;
    }
    const requestedSource = String(selectors.origin.value);
    let catalogoActualizado = true;
    try {
      await refrescarCatalogoProductosDesdeSupabase();
    } catch (error) {
      catalogoActualizado = false;
      window.__BC_TRANSFER_STOCK_CONFIRMED__ = false;
      window.__BC_TRANSFER_STOCK_SNAPSHOT__ = null;
      console.warn('[BattleCruiser] No se pudo confirmar el catálogo directo de productos antes de transferir:', error);
      renderTransferProductPicker();
      actualizarStockHint();
      feedback('No se pudo confirmar el catálogo actualizado desde Supabase. No se utilizará una lista local antigua; comprueba la conexión y vuelve a intentarlo.', false);
      return;
    }
    feedback('Actualizando las existencias de ' +
      (almacenes().find(item => String(item.id) === requestedSource)?.nombre || 'este almacén') + '…', true);
    const confirmed = await actualizarInventarioConfirmado();
    if (!selectors || String(selectors.origin.value) !== requestedSource) {
      renderTransferProductPicker();
      actualizarStockHint();
      return;
    }
    if (!confirmed) {
      renderTransferProductPicker();
      actualizarStockHint();
      feedback('No se pudieron confirmar las existencias. Se muestra el catálogo completo hasta recuperar la conexión.', false);
      return;
    }
    const removed = reconciliarSeleccionTransferenciaConStock(requestedSource);
    renderTransferProductPicker();
    render();
    actualizarStockHint();
    feedback(!catalogoActualizado
      ? 'Existencias actualizadas, pero no se pudo refrescar el cat\u00e1logo de productos. Comprueba la conexi\u00f3n y vuelve a intentarlo.'
      : (removed.length
        ? 'Cat\u00e1logo y existencias actualizados. Se quitaron ' + removed.length + ' producto(s) sin stock en este almac\u00e9n.'
        : 'Cat\u00e1logo y existencias actualizados. Solo se muestran productos permitidos y disponibles en este almac\u00e9n.'), catalogoActualizado);
  }

  function saveTransferDrafts() {
    document.querySelectorAll('#mov-multiple-lineas [data-mov-quantity]').forEach(input => {
      transferDrafts[String(input.dataset.movQuantity)] = input.value;
    });
  }

  async function showTransferStep(step) {
    if (step === 2) {
      if (!selectors.origin.value || !selectors.destination.value) return feedback('Selecciona el almacén de origen y el de destino.', false);
      if (String(selectors.origin.value) === String(selectors.destination.value)) return feedback('El origen y el destino deben ser distintos.', false);
      transferStep = 2;
      lineas = productos().filter(p => selectedProductIds[String(p.id)]).map(p => ({
        producto_id: p.id, nombre: p.nombre, cantidad: Number(transferDrafts[String(p.id)] || 0)
      }));
      document.getElementById('mov-transfer-step-products').hidden = true;
      document.getElementById('mov-transfer-step-details').hidden = false;
      render();
      feedback('Indica las cantidades. El servidor validará el stock al sincronizar.', true);
      return;
    }
    if (transferStep === 2) saveTransferDrafts();
    transferStep = 1;
    document.getElementById('mov-transfer-step-products').hidden = false;
    document.getElementById('mov-transfer-step-details').hidden = true;
    renderTransferProductPicker();
    feedback('', true);
  }

  function collectTransferQuantities() {
    const rows = Array.from(document.querySelectorAll('#mov-multiple-lineas [data-mov-detail]'));
    const amounts = [];
    for (const row of rows) {
      const id = String(row.dataset.movDetail);
      const input = row.querySelector('[data-mov-quantity]');
      const amount = Number(input && input.value);
      const line = lineas.find(item => String(item.producto_id) === id);
      if (!line || !Number.isFinite(amount) || amount <= 0) {
        feedback('Escribe una cantidad válida para cada producto seleccionado.', false);
        if (input) input.focus();
        return false;
      }
      line.cantidad = amount;
      transferDrafts[id] = input.value;
      amounts.push(line);
    }
    lineas = amounts;
    return !!lineas.length;
  }
  async function agregarLinea() {
    const id = selectors.product.value, source = selectors.origin.value, dest = selectors.destination.value;
    const amount = Number(selectors.quantity.value), prod = producto(id);
    if (!source || !dest) return feedback('Selecciona origen y destino.', false);
    if (String(source) === String(dest)) return feedback('El origen y el destino deben ser distintos.', false);
    if (!prod || !(amount > 0) || !Number.isFinite(amount)) return feedback('Selecciona un producto y una cantidad válida.', false);
    const existing = lineas.find(l => String(l.producto_id) === String(id));
    const total = amount + (existing ? existing.cantidad : 0), stock = validarStock(id, total, source);
    if (!stock.ok) return feedback(prod.nombre + ': ' + stock.message, false);
    if (existing) existing.cantidad = total; else lineas.push({ producto_id: prod.id, nombre: prod.nombre, cantidad: amount });
    selectors.quantity.value = ''; feedback('', true); render(); actualizarStockHint(); selectors.product.focus();
  }
  async function confirmarTransferencia() {
    if (enviando) return;
    if (typeof window.tienePermiso === 'function' && !window.tienePermiso('transferencias', 'crear')) return feedback('Tu usuario no tiene permiso para registrar transferencias.', false);
    const source = selectors.origin.value, dest = selectors.destination.value;
    const receiver = selectors.receiver && selectors.receiver.value;
    const operationOwner = receiverOwner();
    if (!operationOwner) return feedback('No hay una sesión autorizada para transferir.',false);
    const estaDesconectado = window.__BC_OFFLINE_AUTH__ === true || !navigator.onLine ||
      (typeof window.estaRealmenteDesconectado === 'function' && window.estaRealmenteDesconectado());
    if (!source || !dest) return feedback('Selecciona el origen y el destino.', false);
    if (receiver && (receiverOwnerId !== receiverOwner() || !transferRecipients.some(u => u.id === receiver))) return feedback('El receptor ya no está autorizado. Actualiza la lista y vuelve a elegir.', false);
    if (!receiver && (!estaDesconectado || transferRecipients.length)) return feedback('Selecciona quién recibe la transferencia.', false);
    if (String(source) === String(dest)) return feedback('El origen y el destino deben ser distintos.', false);
    if (transferStep !== 2) return feedback('Completa primero la selección de productos.', false);
    if (!collectTransferQuantities()) return false;
    for (const item of lineas) {
      const valid = validarStock(item.producto_id, item.cantidad, source);
      if (!valid.ok) return feedback(item.nombre + ': ' + valid.message, false);
    }
    if (receiverOwner() !== operationOwner || (receiver && (receiverOwnerId !== operationOwner || !transferRecipients.some(u => u.id === receiver)))) return feedback('Cambió la sesión o la lista de receptores. Vuelve a elegir.',false);
    const summary = lineas.length + (lineas.length === 1 ? ' producto' : ' productos');
    if (!window.confirm('¿Registrar una transferencia con ' + summary + '? El stock se moverá al sincronizar.' + (!receiver ? ' No hay receptor seleccionado: el comprobante indicará «Sin asignar». ¿Confirmas expresamente?' : ''))) return;
    const button = document.getElementById('mov-multiple-confirmar');
    enviando = true; if (button) { button.disabled = true; button.textContent = 'Guardando en el dispositivo…'; }
    limpiarCompartir();
    try {
      const payload = {
        p_origen_id: source,
        p_destino_id: dest,
        p_lineas: lineas.map(item => ({ producto_id: item.producto_id, cantidad: item.cantidad }))
      };
      // Keep offline-first transfer queue compatible: when the receiver list
      // is unavailable offline, omit the 5th RPC argument and use the legacy
      // 4-argument signature on replay. If a cached receiver is selected, keep it.
      if (receiver) payload.p_recibido_por = receiver;
      const uiSummary={origen:almacenes().find(a=>String(a.id)===source)?.nombre||'',destino:almacenes().find(a=>String(a.id)===dest)?.nombre||'',recibe:transferRecipients.find(u=>u.id===receiver)?.nombre||'',productos:lineas.map(l=>l.nombre)};
      const result = await window.ejecutarOperacion('transferencia', payload, uiSummary);
      if (!result || !result.ok) throw (result && result.error) || new Error('No se pudo registrar la transferencia.');

      // Transfers are durably enqueued first, even when online. Await the
      // canonical queue drain and inspect this exact row before composing the
      // WhatsApp receipt; result.offline only describes the initial enqueue.
      let transferenciaPendiente = !!result.offline;
      if (transferenciaPendiente && !estaDesconectado && typeof window.bcAutoSyncQueue === 'function') {
        try {
          await window.bcAutoSyncQueue('transferencia');
          const queueState = await window.bcConsultarEstadoOperacionPendiente?.(result.operacion?.id);
          if (queueState && queueState.found === true && queueState.estado === 'SINCRONIZADA') {
            transferenciaPendiente = false;
          }
        } catch (_) { /* keep the receipt marked pending when sync state is uncertain */ }
      }
      if(receiverOwner()===operationOwner){
        const localData={fecha:result.operacion?.creado_en||new Date().toISOString(),almacen:uiSummary.destino,recibe:uiSummary.recibe||'Sin asignar',lineas:lineas.map(l=>{const product=productos().find(p=>String(p.id)===String(l.producto_id));const price=product?.precio_normal;return {producto_id:l.producto_id,nombre:l.nombre,cantidad:l.cantidad,precio_venta:price==null?null:Number(price)};})};
        mostrarComprobante(localData,transferenciaPendiente);
      }
      if (transferenciaPendiente) feedback(
        receiver
          ? '✓ Transferencia guardada localmente. Queda pendiente de sincronización con BattleCruiser.'
          : '✓ Transferencia guardada localmente; falta identificar quién recibe. El comprobante indicará «Sin asignar» y la operación queda pendiente de sincronización.',
        true
      );
      else {
        let missingMinimums = [];
        try {
          const api = window.client || (typeof client !== 'undefined' ? client : null);
          if (api && api.from) {
            const ids = lineas.map(item => item.producto_id);
            const check = await api.from('stock').select('producto_id,minimo').eq('almacen_id', dest).in('producto_id', ids);
            if (!check.error) {
              const minimumByProduct = new Map((check.data || []).map(row => [String(row.producto_id), Number(row.minimo || 0)]));
              missingMinimums = lineas.filter(item => !(minimumByProduct.get(String(item.producto_id)) > 0)).map(item => item.nombre);
            }
          }
        } catch (_) { /* transfer success must not be reversed by an optional warning read */ }
        feedback(missingMinimums.length
          ? '✓ Transferencia registrada. Se movieron ' + summary + '. Ahora configura el mínimo en destino para: ' + missingMinimums.join(', ') + '.'
          : '✓ Transferencia registrada. Se movieron ' + summary + ' en una sola operación.',
          true);
        if (typeof window.refrescarTransferencias === 'function') await window.refrescarTransferencias();
        await actualizarInventarioConfirmado();
      }
      if(receiverOwner()===operationOwner && !result.offline && result.data) {
        try { await prepararMensajeCompartir(result.data, operationOwner, lineas); }
        catch (_) { /* keep the local receipt after confirmed success */ }
      }
      lineas = []; selectedProductIds = Object.create(null); transferDrafts = Object.create(null);
      transferStep = 1;
      document.getElementById('mov-transfer-step-products').hidden = false;
      document.getElementById('mov-transfer-step-details').hidden = true;
      renderTransferProductPicker(); render(); actualizarStockHint();
    } catch (error) {
      const detail = typeof window.explicarError === 'function' ? window.explicarError(error, 'transferencia') : (error && error.message || 'error desconocido');
      feedback('No se pudo registrar la transferencia: ' + detail, false);
    } finally { enviando = false; if (button) { button.disabled = false; button.textContent = 'Registrar transferencia'; } }
  }
  function injectStyles() {
    if (document.getElementById('mov-transfer-css')) return;
    const style = document.createElement('style'); style.id = 'mov-transfer-css';
    style.textContent =
      '#movimiento-multiple-panel{margin:0;padding:0;background:transparent;border:0;display:flex;flex-direction:column;gap:9px}' +
      '#movimiento-multiple-panel .mov-transfer-intro{margin:0;color:var(--mist);font-size:.78rem;line-height:1.35}' +
      '#movimiento-multiple-panel .mov-transfer-warehouses{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}' +
      '#movimiento-multiple-panel .mov-transfer-warehouses label,#movimiento-multiple-panel .mov-transfer-line-editor label{display:grid;gap:4px;min-width:0}' +
      '#movimiento-multiple-panel .mov-transfer-warehouses label>span,#movimiento-multiple-panel .mov-transfer-line-editor label>span{font-size:11px;color:var(--mist)}' +
      '#movimiento-multiple-panel .mov-transfer-receiver{display:grid;gap:4px;font-size:11px;color:var(--mist)}' +
      '#movimiento-multiple-panel .mov-transfer-receiver select{width:100%;height:42px;min-width:0;box-sizing:border-box;padding:0 10px;border:1px solid rgba(212,176,92,.32);border-radius:7px;background:var(--void,#0c1c18);color:var(--text);font-size:.82rem}' +
      '#movimiento-multiple-panel .mov-transfer-share-btn{margin-top:8px;min-height:40px;padding:8px 13px;border:0;border-radius:7px;background:#25d366;color:#052b17;font-weight:800}' +
      '#movimiento-multiple-panel .mov-transfer-receipt-preview{margin-top:7px;border:1px solid rgba(212,176,92,.24);border-radius:7px;padding:8px 10px;background:var(--void,#0c1c18)}' +
      '#movimiento-multiple-panel .mov-transfer-receipt-preview summary{cursor:pointer;color:var(--gold-bright);font-size:.75rem;font-weight:700}' +
      '#movimiento-multiple-panel .mov-transfer-receipt-text{margin:8px 0 0;max-height:280px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font-family:inherit;font-size:12px;line-height:1.5;color:var(--text)}' +
      '#movimiento-multiple-panel .mov-transfer-line-editor{display:none!important}' +
      '#movimiento-multiple-panel select,#movimiento-multiple-panel input{width:100%;height:42px;min-width:0;box-sizing:border-box;padding:0 10px;border:1px solid rgba(212,176,92,.32);border-radius:7px;background:var(--void,#0c1c18);color:var(--text);font-size:.82rem}' +
      '#movimiento-multiple-panel button{min-height:40px;padding:8px 12px;border:1px solid rgba(212,176,92,.28);border-radius:7px;background:var(--stone-2);color:var(--text);font-weight:600;cursor:pointer}' +
      '#movimiento-multiple-panel #mov-multiple-add,#movimiento-multiple-panel #mov-multiple-confirmar{background:linear-gradient(180deg,var(--gold-bright),var(--gold));color:#211605;border:0}' +
      '#movimiento-multiple-panel .mov-transfer-stock{margin:-3px 0 0;font-size:.72rem;min-height:1em}' +
      '#movimiento-multiple-panel .mov-transfer-stock.is-low{color:#e0a06f}' +
      '#movimiento-multiple-panel #mov-multiple-refresh-stock{min-height:34px;padding:6px 10px;font-size:.72rem;justify-self:start}' +
      '#movimiento-multiple-panel .mov-transfer-lines-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:2px 0 0;font-size:.72rem;letter-spacing:.04em}' +
      '#movimiento-multiple-panel .mov-transfer-step-label{font-size:10px;font-weight:800;letter-spacing:.06em;color:var(--gold-bright);margin:5px 0}' +
      '#movimiento-multiple-panel .mov-transfer-search{display:grid;gap:5px;font-size:11px}' +
      '#movimiento-multiple-panel .mov-transfer-product-picker{display:grid;gap:5px;max-height:min(42vh,360px);overflow:auto;overscroll-behavior:contain}' +
      '#movimiento-multiple-panel .mov-transfer-choice{display:flex;align-items:center;gap:10px;min-height:44px;padding:8px;border:1px solid rgba(212,176,92,.2);border-radius:7px;background:var(--void);cursor:pointer}' +
      '#movimiento-multiple-panel .mov-transfer-choice input{width:18px;height:18px;flex:0 0 18px;accent-color:var(--gold)}' +
      '#movimiento-multiple-panel .mov-transfer-choice span{display:grid;gap:2px}.mov-transfer-choice strong{font-size:12px}.mov-transfer-choice small{font-size:10px;color:var(--mist)}' +
      '#movimiento-multiple-panel .mov-transfer-step-actions{display:flex;justify-content:space-between;gap:8px;margin-top:9px}' +
      '#movimiento-multiple-panel .mov-transfer-detail-row{display:grid;grid-template-columns:minmax(0,1fr) 130px;gap:8px;align-items:center;padding:9px;border:1px solid rgba(212,176,92,.2);border-radius:7px;background:var(--void)}' +
      '#movimiento-multiple-panel .mov-transfer-detail-row strong{display:block;font-size:12px}.mov-transfer-detail-row small{font-size:10px;color:var(--mist)}' +
      '#movimiento-multiple-panel .mov-transfer-detail-row label{display:grid;gap:4px;font-size:10px;color:var(--mist)}' +
      '#movimiento-multiple-panel .mov-transfer-detail-row input{height:38px;font-size:13px}' +
      '#movimiento-multiple-panel .mov-transfer-step[hidden]{display:none!important}' +
      '#movimiento-multiple-panel .mov-transfer-lines{display:flex;flex-direction:column;gap:6px;max-height:min(44vh,360px);overflow:auto}' +
      '#movimiento-multiple-panel .mov-transfer-line{display:grid;grid-template-columns:minmax(0,1fr) auto 32px;gap:8px;align-items:center;padding:7px 8px;background:var(--void,#0c1c18);border:1px solid rgba(212,176,92,.16);border-radius:7px;font-size:.78rem}' +
      '#movimiento-multiple-panel .mov-transfer-line-name{min-width:0;overflow-wrap:anywhere}#movimiento-multiple-panel .mov-transfer-line-qty{white-space:nowrap;color:var(--mist)}' +
      '#movimiento-multiple-panel .mov-transfer-line button{min-height:30px;width:30px;padding:0;font-size:19px}' +
      '#movimiento-multiple-panel .mov-transfer-empty{margin:0;padding:9px 10px;border:1px dashed rgba(212,176,92,.22);border-radius:7px;color:var(--mist);font-size:.75rem}' +
      '#movimiento-multiple-panel .mov-transfer-actions{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px}' +
      '#movimiento-multiple-panel .mov-transfer-feedback{margin:0;min-height:1em;font-size:.76rem}' +
      '@media(max-width:420px){#movimiento-multiple-panel .mov-transfer-detail-row{grid-template-columns:minmax(0,1fr)}#movimiento-multiple-panel .mov-transfer-detail-row input{height:40px}}';
    document.head.appendChild(style);
  }
  function init() {
    const legacyForm = document.getElementById('form-transferencia');
    if (!legacyForm || document.getElementById('movimiento-multiple-panel')) return;
    if (!legacyForm.closest('#tab-transferencias')) return;
    injectStyles();
    const panel = document.createElement('section'); panel.id = 'movimiento-multiple-panel';
    panel.className = 'movimiento-vale-panel'; panel.setAttribute('aria-label', 'Nueva transferencia con varios productos');
    panel.innerHTML =
      '<p class="mov-transfer-intro">Agrupa varios productos del mismo origen al mismo destino. Se registra una sola transferencia.</p>' +
      '<p class="mov-transfer-intro">El selector excluye artículos de categorías restringidas por edad.</p>' +
      '<div class="mov-transfer-warehouses"><label><span>Origen</span><select id="mov-multiple-origen" aria-label="Almacén de origen"><option value="" disabled selected hidden>Seleccionar origen</option></select></label>' +
      '<label><span>Destino</span><select id="mov-multiple-destino" aria-label="Almacén de destino"><option value="" disabled selected hidden>Seleccionar destino</option></select></label></div>' +
      '<label class="mov-transfer-receiver"><span>Recibe</span><select id="mov-multiple-recibido-por" aria-label="Persona que recibe la transferencia" aria-describedby="mov-transfer-receiver-status" disabled><option value="">Cargando responsables…</option></select><small class="muted" id="mov-transfer-receiver-status" role="status"></small></label>' +
      '<section id="mov-transfer-step-products" class="mov-transfer-step">' +
        '<p class="mov-transfer-step-label">PASO 1 DE 2 · Selecciona los productos</p>' +
        '<label class="mov-transfer-search">Buscar producto<input id="mov-transfer-product-search" type="search" placeholder="Escribe el nombre del producto"></label>' +
        '<div id="mov-transfer-product-picker" class="mov-transfer-product-picker"></div>' +
        '<div class="mov-transfer-step-actions"><button type="button" id="mov-transfer-clear">Limpiar selección</button><button type="button" id="mov-transfer-next" disabled>Siguiente · 0</button></div>' +
      '</section>' +
      '<section id="mov-transfer-step-details" class="mov-transfer-step" hidden>' +
        '<p class="mov-transfer-step-label">PASO 2 DE 2 · Cantidades</p>' +
        '<p class="muted">Solo aparecen los productos elegidos. El servidor comprobará las existencias al sincronizar.</p>' +
        '<button type="button" id="mov-transfer-back">← Volver a productos</button>' +
        '<div class="mov-transfer-lines-head"><strong>PRODUCTOS SELECCIONADOS</strong><span><b id="mov-multiple-count">0</b></span></div>' +
        '<div id="mov-multiple-lineas" class="mov-transfer-lines"></div>' +
        '<div class="mov-transfer-actions"><button type="button" id="mov-multiple-confirmar">Registrar transferencia</button><button type="button" id="mov-multiple-limpiar">Limpiar</button></div>' +
      '</section>' +
      '<p id="mov-multiple-stock" class="muted mov-transfer-stock">El stock se valida en el almacén de origen.</p>' +
      '<button type="button" id="mov-multiple-refresh-stock">Actualizar existencias</button>' +
      '<div class="mov-transfer-line-editor" hidden><select id="mov-multiple-producto"></select><input id="mov-multiple-cantidad" type="number"><button type="button" id="mov-multiple-add">Agregar</button></div>' +
      '<p id="mov-multiple-msg" class="msg mov-transfer-feedback" role="status" aria-live="polite"></p>' +
      '<div id="mov-transfer-share" aria-live="polite"></div>';
    legacyForm.parentNode.insertBefore(panel, legacyForm); legacyForm.style.display = 'none'; legacyForm.setAttribute('aria-hidden', 'true');
    selectors = {
      origin: panel.querySelector('#mov-multiple-origen'), destination: panel.querySelector('#mov-multiple-destino'),
      receiver: panel.querySelector('#mov-multiple-recibido-por'),
      product: panel.querySelector('#mov-multiple-producto'), quantity: panel.querySelector('#mov-multiple-cantidad')
    };
    selectors.origin.addEventListener('change', refrescarCatalogoPorAlmacenOrigen);
    selectors.product.addEventListener('change', actualizarStockHint);
    selectors.destination.addEventListener('change', function () {
      if (selectors.origin.value && selectors.origin.value === selectors.destination.value) feedback('El origen y el destino deben ser distintos.', false);
      else feedback('', true);
    });
    panel.querySelector('#mov-transfer-product-picker').addEventListener('change', function(event){
      const box = event.target.closest('[data-mov-select]');
      if (!box) return;
      const id = String(box.dataset.movSelect);
      if (box.checked) selectedProductIds[id] = true;
      else { delete selectedProductIds[id]; delete transferDrafts[id]; }
      renderTransferProductPicker(); actualizarStockHint();
    });
    panel.querySelector('#mov-transfer-product-search').addEventListener('input', renderTransferProductPicker);
    panel.querySelector('#mov-transfer-next').addEventListener('click', function(){ showTransferStep(2); });
    panel.querySelector('#mov-transfer-back').addEventListener('click', function(){ showTransferStep(1); });
    panel.querySelector('#mov-transfer-clear').addEventListener('click', function(){
      selectedProductIds = Object.create(null); transferDrafts = Object.create(null);
      renderTransferProductPicker(); actualizarStockHint(); feedback('Selección limpiada.', true);
    });
    panel.querySelector('#mov-multiple-lineas').addEventListener('input', function(event){
      if (event.target.matches('[data-mov-quantity]')) transferDrafts[String(event.target.dataset.movQuantity)] = event.target.value;
    });
    selectors.quantity.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); agregarLinea(); } });
    panel.querySelector('#mov-multiple-add').addEventListener('click', agregarLinea);
    panel.querySelector('#mov-multiple-refresh-stock').addEventListener('click', async function () {
      const button = this;
      button.disabled = true; button.textContent = 'Actualizando…';
      feedback('Leyendo existencias directamente desde Supabase…', true);
      const ok = await actualizarInventarioConfirmado();
      button.disabled = false; button.textContent = 'Actualizar existencias';
      feedback(ok ? '✓ Inventario actualizado y confirmado desde Supabase.' :
        'No se pudo confirmar el inventario. ' + (window.__BC_TRANSFER_STOCK_ERROR__ || 'Comprueba la conexión y vuelve a intentar.'), ok);
    });
    panel.querySelector('#mov-multiple-confirmar').addEventListener('click', confirmarTransferencia);
    selectors.receiver.addEventListener('change', limpiarCompartir);
    panel.querySelector('#mov-multiple-limpiar').addEventListener('click', function () {
      lineas = []; selectedProductIds = Object.create(null); transferDrafts = Object.create(null);
      selectors.quantity.value = ''; transferStep = 1;
      panel.querySelector('#mov-transfer-step-products').hidden = false;
      panel.querySelector('#mov-transfer-step-details').hidden = true;
      renderTransferProductPicker(); feedback('Lista limpiada.', true); render(); actualizarStockHint();
    });
    window.__BC_MOVIMIENTO_MULTIPLE_REFRESH__ = asegurarCatalogos;
    window.addEventListener('bc:operational-context-ready', function () { cargarReceptores(); });
    window.__BC_MOVIMIENTO_MULTIPLE_STATE__ = () => ({ lineas: lineas.map(x => Object.assign({}, x)), enviando });
    // The movement editor may initialize before Auth restores a saved session.
    // Retry the catalogue and authoritative stock read after Supabase emits a
    // session event; never relax RLS or fall back to anon table grants.
    try {
      const api = window.client || (typeof client !== 'undefined' ? client : null);
      if (api && api.auth && typeof api.auth.onAuthStateChange === 'function') {
        api.auth.onAuthStateChange(function (event, session) {
          if (event === 'SIGNED_OUT' || !session) {
            if (event === 'SIGNED_OUT' && window.__BC_OFFLINE_AUTH__ !== true) resetRecipients('Inicia sesión para consultar responsables.');
            window.__BC_TRANSFER_STOCK_CONFIRMED__ = false;
            window.__BC_TRANSFER_STOCK_SNAPSHOT__ = null;
            window.__BC_TRANSFER_STOCK_USER_ID__ = null;
            window.__BC_TRANSFER_STOCK_ERROR__ = 'La sesión terminó; vuelve a autenticarte para leer existencias.';
            actualizarStockHint();
            return;
          }
          if (!['SIGNED_IN', 'INITIAL_SESSION', 'TOKEN_REFRESHED'].includes(event)) return;
          window.setTimeout(async function () {
            try { await asegurarCatalogos(); }
            finally { poblarSelects(); actualizarStockHint(); }
          }, 0);
        });
      }
    } catch (error) {
      console.warn('[BattleCruiser] No se pudo enlazar el refresco de Transferencias con Auth:', error);
    }
    window.addEventListener('offline', function () {
      cargarReceptores();
      window.__BC_TRANSFER_STOCK_CONFIRMED__ = false;
      window.__BC_TRANSFER_STOCK_SNAPSHOT__ = null;
      window.__BC_TRANSFER_STOCK_ERROR__ = 'Sin conexión: se requiere una nueva lectura al reconectar.';
      actualizarStockHint();
    });
    window.addEventListener('online', function () {
      window.__BC_TRANSFER_STOCK_CONFIRMED__ = false;
      window.__BC_TRANSFER_STOCK_ERROR__ = null;
      asegurarCatalogos();
    });
    window.addEventListener('bc:data-changed', function (event) {
      const detail = event.detail || {};
      const domains = detail.domains || [];
      if (domains.some(domain => ['users','roles','permissions','staff'].includes(domain))) cargarReceptores();
      if (!['products', 'warehouses', 'stock', 'inventory', 'categories'].some(domain => domains.includes(domain))) return;
      if (detail.offline || !navigator.onLine) {
        window.__BC_TRANSFER_STOCK_CONFIRMED__ = false;
        window.__BC_TRANSFER_STOCK_SNAPSHOT__ = null;
        window.__BC_TRANSFER_STOCK_ERROR__ = 'Sin conexión: se requiere una nueva lectura al reconectar.';
        actualizarStockHint(); return;
      }
      // Nueva compra ya espera su refresco forzado al terminar. Para las demás
      // mutaciones volvemos a leer stock de Supabase antes de recalcular transferencias.
      if (!detail.remote && detail.operation === 'compra') return;
      window.setTimeout(async function () {
        try {
          if (domains.includes('products')) await refrescarCatalogoProductosDesdeSupabase();
          if (domains.includes('warehouses') && typeof window.refrescarAlmacenes === 'function') await window.refrescarAlmacenes();
          if (domains.includes('stock') || domains.includes('inventory')) await actualizarInventarioConfirmado();
          else await asegurarCatalogos();
        } catch (error) {
          window.__BC_TRANSFER_PRODUCT_CATALOG_CONFIRMED__ = false;
          window.__BC_TRANSFER_PRODUCT_CATALOG_ERROR__ = error && error.message ? error.message : 'No se pudo confirmar el catálogo actualizado.';
          window.__BC_TRANSFER_STOCK_CONFIRMED__ = false;
          window.__BC_TRANSFER_STOCK_SNAPSHOT__ = null;
          console.warn('[BattleCruiser] No se pudo sincronizar el catálogo o inventario de Transferencias:', error);
        }
        poblarSelects();
        renderTransferProductPicker();
        actualizarStockHint();
      }, 180);
    });
    asegurarCatalogos(); render(); renderTransferProductPicker();
  }
  window.__BC_MOVIMIENTO_MULTIPLE_BOOT__ = init;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true }); else init();
})();