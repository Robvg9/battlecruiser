// ==== Battlecruiser · js/almacenes.js ====
// Selector y gestión de almacenes + stock del panel.
// M26.6-FE: estados explícitos de carga de stock (nunca "Cargando…" infinito).
// El panel visual usa proyección de jornada; _cache.stock queda reservado a validación transaccional.
// Query stock sin embeds + safety timeout.
// Bloque 6/7 + DAP-1: tipos UI almacenamiento|minorista|mayorista → RPC venta|mayorista|almacenamiento.

let _almacenSeleccionadoId = null;
/** idle | loading | ok | error */
let _stockCargaEstado = "idle";
let _stockCargaError = null;
let _stockCargaPromise = null;
let _stockVistaCargaEstado = "idle";
let _stockVistaCargaError = null;
let _stockVistaCargaPromise = null;
let _stockVistaRequestId = 0;
let _stockVistaCargaOrigen = "online";

var BC_STOCK_TIMEOUT_MS = 12000;

function etiquetaTipoAlmacen(tipo) {
  const t = String(tipo || "").toLowerCase();
  if (t === "almacenamiento") return "Almacenamiento";
  if (t === "minorista" || t === "venta") return "Minorista";
  if (t === "mayorista") return "Mayorista";
  return t ? String(tipo) : "Almacenamiento";
}

/** UI / form value → contrato RPC crear_almacen / editar_almacen */
function tipoAlmacenUiARpc(tipo) {
  if (typeof window.__BC_M277_tipoUiARpc === "function") {
    return window.__BC_M277_tipoUiARpc(tipo);
  }
  const t = String(tipo || "").toLowerCase();
  if (t === "minorista" || t === "venta") return "venta";
  if (t === "mayorista") return "mayorista";
  if (t === "almacenamiento") return "almacenamiento";
  return t;
}

function mismoIdAlmacen(a, b) {
  if (a == null || b == null) return false;
  return String(a) === String(b);
}

function stockDelAlmacen(almacenId) {
  if (!almacenId) return [];
  return (_cache.stock || []).filter(function (s) {
    return s && mismoIdAlmacen(s.almacen_id, almacenId);
  });
}

function stockVisualDelAlmacen(almacenId) {
  if (!almacenId) return [];
  return (_cache.stock_visual || []).filter(function (s) {
    return s && mismoIdAlmacen(s.almacen_id, almacenId);
  });
}

function almacenPanelVisible() {
  const tab = document.getElementById("tab-almacenes");
  return !!(tab && tab.classList.contains("visible"));
}

function invalidarStockVisualAlmacenes() {
  _stockVistaRequestId++;
  _stockVistaCargaEstado = "idle";
  _stockVistaCargaError = null;
  _stockVistaCargaPromise = null;
  _stockVistaCargaOrigen = "online";
}

function cargarStockVisualAlmacenes(force) {
  if (_stockVistaCargaPromise && !force) return _stockVistaCargaPromise;
  if (_stockVistaCargaEstado === "ok" && !force) {
    return Promise.resolve(_cache.stock_visual || []);
  }

  var warehouseId = _almacenSeleccionadoId || null;
  if (!warehouseId) {
    _stockVistaRequestId++;
    _stockVistaCargaPromise = null;
    _stockVistaCargaEstado = "ok";
    _stockVistaCargaError = null;
    _cache.stock_visual = [];
    return Promise.resolve([]);
  }
  var requestId = ++_stockVistaRequestId;
  var localSnapshotKey = "bc_almacen_stock_visual_v1::" + String(warehouseId);
  var owner = typeof usuarioIdParaCola === "function" ? usuarioIdParaCola() : null;
  async function readLocalSnapshot() {
    if (!owner || typeof idbGet !== "function") return null;
    var record = await idbGet(localSnapshotKey);
    var snapshot = record && record.datos;
    if (!snapshot || String(snapshot.owner) !== String(owner) ||
        String(snapshot.warehouseId) !== String(warehouseId) || !Array.isArray(snapshot.rows)) return null;
    return snapshot.rows;
  }
  function readConfirmedBasicStock() {
    var warehouse = (_cache.almacenes || []).find(function (item) { return mismoIdAlmacen(item.id, warehouseId); });
    if (!warehouse || bcNombreClaveAlmacen(warehouse.nombre) !== "almacencasa" ||
        _stockCargaEstado !== "ok" || window.__BC_STOCK_CONFIRMED__ !== true) return null;
    var productsById = new Map();
    (_cache.productos || []).forEach(function (product) {
      if (product && product.id) productsById.set(String(product.id), product);
    });
    return (_cache.stock || []).filter(function (row) {
      return row && row.producto_id && mismoIdAlmacen(row.almacen_id, warehouseId);
    }).map(function (row) {
      var product = productsById.get(String(row.producto_id));
      return {
        producto_id: row.producto_id,
        almacen_id: row.almacen_id,
        producto: product && (product.variante_nombre || product.nombre) || "Producto",
        cantidad: Number(row.cantidad) || 0,
        minimo: row.minimo == null ? null : row.minimo,
        unidad: product && product.unidad || "unidad"
      };
    });
  }
  async function persistLocalSnapshot(rows) {
    if (!owner || typeof idbSet !== "function" || !Array.isArray(rows)) return false;
    return idbSet(localSnapshotKey, {
      owner: String(owner), warehouseId: String(warehouseId),
      savedAt: new Date().toISOString(), rows: rows
    });
  }
  _stockVistaCargaEstado = "loading";
  _stockVistaCargaError = null;
  renderPanelAlmacenSeleccionado();

  var pending = (async function () {
    try {
      if (!navigator.onLine || window.__BC_OFFLINE_AUTH__ === true) {
        var offlineRows = await readLocalSnapshot();
        if (!offlineRows) {
          offlineRows = readConfirmedBasicStock();
          if (offlineRows) await persistLocalSnapshot(offlineRows);
        }
        if (!offlineRows) throw new Error("Sin conexión y sin una copia confirmada del inventario en este dispositivo. Conéctate una vez para guardarla.");
        if (requestId === _stockVistaRequestId) {
          _cache.stock_visual = offlineRows;
          _stockVistaCargaEstado = "ok";
          _stockVistaCargaOrigen = "offline";
          _stockVistaCargaError = null;
        }
        return offlineRows;
      }
      if (!client || typeof client.rpc !== "function") {
        throw new Error("Cliente de inventario no disponible.");
      }
      var pair = await bcConTimeoutLocal(Promise.all([
        client.rpc("inventario_enriquecido", { p_almacen_id: warehouseId }),
        client.rpc("inventario_mixto_enriquecido", { p_almacen_id: warehouseId })
      ]), BC_STOCK_TIMEOUT_MS, "inventario visual");
      var ordinaryResult = pair[0];
      var mixedResult = pair[1];
      if (!ordinaryResult || ordinaryResult.error) {
        throw new Error(ordinaryResult && ordinaryResult.error && (ordinaryResult.error.message || ordinaryResult.error.details) || "No se pudo leer el inventario por almacén.");
      }
      if (!mixedResult || mixedResult.error) {
        throw new Error(mixedResult && mixedResult.error && (mixedResult.error.message || mixedResult.error.details) || "No se pudo leer el inventario mixto por almacén.");
      }

      var warehouseIdByName = new Map();
      (_cache.almacenes || []).forEach(function (warehouse) {
        if (!warehouse || !warehouse.id) return;
        var key = String(warehouse.nombre || "").trim().toLocaleLowerCase("es");
        if (!key) return;
        if (warehouseIdByName.has(key)) warehouseIdByName.set(key, null);
        else warehouseIdByName.set(key, warehouse.id);
      });
      function resolveWarehouseId(row) {
        if (row && row.almacen_id) return row.almacen_id;
        var key = String(row && row.almacen || "").trim().toLocaleLowerCase("es");
        return warehouseIdByName.get(key) || null;
      }

      var mixedRows = Array.isArray(mixedResult.data) ? mixedResult.data : [];
      var mixedParentIds = new Set();
      var mixedVariantIds = new Set();
      mixedRows.forEach(function (row) {
        if (row && row.producto_id) mixedParentIds.add(String(row.producto_id));
        (Array.isArray(row && row.variantes) ? row.variantes : []).forEach(function (variant) {
          if (variant && variant.producto_id) mixedVariantIds.add(String(variant.producto_id));
        });
      });

      var productById = new Map();
      (_cache.productos || []).forEach(function (product) {
        if (product && product.id) productById.set(String(product.id), product);
      });
      var ordinaryRows = (Array.isArray(ordinaryResult.data) ? ordinaryResult.data : [])
        .filter(function (row) {
          var id = String(row && row.producto_id || "");
          return id && !mixedParentIds.has(id) && !mixedVariantIds.has(id);
        })
        .map(function (row) {
          var product = productById.get(String(row.producto_id));
          return Object.assign({}, row, {
            almacen_id: resolveWarehouseId(row),
            unidad: (product && product.unidad) || row.unidad || "unidad"
          });
        });

      var mixedViewRows = [];
      mixedRows.forEach(function (row) {
        var warehouseId = resolveWarehouseId(row);
        (Array.isArray(row && row.variantes) ? row.variantes : []).forEach(function (variant) {
          var variantId = variant && variant.producto_id || null;
          mixedViewRows.push({
            producto_id: variantId,
            producto: variant && variant.nombre || row.producto || "Inventario inicial sin distribuir",
            almacen: row.almacen,
            almacen_id: warehouseId,
            cantidad: Number(variant && variant.cantidad) || 0,
            minimo: variant && variant.minimo != null ? variant.minimo : null,
            estado: variant && variant.estado || (variantId ? "sin_minimo" : "sin_minimo"),
            unidad: variant && variant.unidad || row.unidad || "unidad",
            __bc_sin_producto: !variantId
          });
        });
      });

      var projectedRows = ordinaryRows.concat(mixedViewRows);
      if (requestId !== _stockVistaRequestId) return _cache.stock_visual || [];
      _cache.stock_visual = projectedRows;
      _stockVistaCargaEstado = "ok";
      _stockVistaCargaOrigen = "online";
      _stockVistaCargaError = null;
      await persistLocalSnapshot(projectedRows);
      return projectedRows;
    } catch (error) {
      if (requestId === _stockVistaRequestId) {
        var fallbackRows = await readLocalSnapshot();
        if (!fallbackRows) {
          fallbackRows = readConfirmedBasicStock();
          if (fallbackRows) await persistLocalSnapshot(fallbackRows);
        }
        if (fallbackRows) {
          _cache.stock_visual = fallbackRows;
          _stockVistaCargaEstado = "ok";
          _stockVistaCargaOrigen = navigator.onLine && window.__BC_OFFLINE_AUTH__ !== true ? "online" : "offline";
          _stockVistaCargaError = null;
        } else {
          _cache.stock_visual = [];
          _stockVistaCargaEstado = "error";
          _stockVistaCargaOrigen = "online";
          _stockVistaCargaError = error && error.message ? error.message : "Error de lectura";
        }
      }
      return _cache.stock_visual || [];
    } finally {
      if (requestId === _stockVistaRequestId) {
        _stockVistaCargaPromise = null;
        renderPanelAlmacenSeleccionado();
      }
    }
  })();

  _stockVistaCargaPromise = pending;
  return pending;
}

function bcConTimeoutLocal(promesa, ms, etiqueta) {
  return new Promise(function (resolve, reject) {
    var done = false;
    var t = setTimeout(function () {
      if (done) return;
      done = true;
      var err = new Error("timeout:" + (etiqueta || "op"));
      err.bcTimeout = true;
      reject(err);
    }, ms || BC_STOCK_TIMEOUT_MS);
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

function llenarSelectorAlmacenes(almacenes) {
  const sel = document.getElementById("alm-selector");
  if (!sel) return;
  const prev = _almacenSeleccionadoId || sel.value;
  sel.innerHTML = '<option value="">Elegí un almacén…</option>';
  (almacenes || []).forEach((a) => {
    const o = document.createElement("option");
    o.value = a.id;
    const estado = a.activo === false ? " · Inactivo" : "";
    o.textContent = a.nombre + " — " + etiquetaTipoAlmacen(a.tipo) + estado;
    if (a.activo === false) o.className = "alm-option-inactivo";
    sel.appendChild(o);
  });
  if (prev && (almacenes || []).some((a) => mismoIdAlmacen(a.id, prev))) {
    sel.value = prev;
    _almacenSeleccionadoId = prev;
  } else {
    _almacenSeleccionadoId = null;
    sel.value = "";
  }
  actualizarBotonesAccionesAlmacen();
}

function actualizarBotonesAccionesAlmacen() {
  const editar = document.getElementById("alm-editar-btn");
  const toggle = document.getElementById("alm-toggle-btn");
  const tiene = !!_almacenSeleccionadoId;
  if (editar) editar.disabled = !tiene;
  if (toggle) {
    toggle.disabled = !tiene;
    if (tiene) {
      const a = (_cache.almacenes || []).find((x) => mismoIdAlmacen(x.id, _almacenSeleccionadoId));
      toggle.textContent = a && a.activo === false ? "Activar almacén" : "Desactivar almacén";
    } else {
      toggle.textContent = "Activar / desactivar";
    }
  }
}

let _bcAlmacenEquipoRequestId = 0;

function bcAlmacenEquipoSectionHtml(almacenId, almacenActivo) {
  return '<section class="bc-alm-equipo" data-bc-alm-equipo data-almacen-id="' + escHtml(almacenId) + '" data-almacen-activo="' + (almacenActivo ? 'true' : 'false') + '">' +
    '<div class="bc-alm-equipo-head"><h4>Personal y salarios</h4>' +
      '<button type="button" class="bc-alm-equipo-add-trigger" data-bc-alm-equipo-open-modal="assign" title="Asignar dependienta" aria-label="Asignar dependienta" disabled>' +
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M19 8v6M16 11h6"/></svg>' +
      '</button></div>' +
    '<div class="bc-alm-equipo-body" data-bc-alm-equipo-body><p class="lista-estado">Consultando el equipo…</p></div>' +
    '<div class="bc-alm-modal-backdrop" data-bc-alm-modal hidden></div>' +
    '<p class="bc-alm-equipo-status" data-bc-alm-equipo-status role="status" aria-live="polite"></p></section>';
}

function bcAlmacenEquipoStatus(section, message, isError) {
  const status = section && section.querySelector('[data-bc-alm-equipo-status]');
  if (!status) return;
  status.textContent = message || '';
  status.classList.toggle('is-error', !!isError);
  status.classList.toggle('is-ok', !!message && !isError);
}

function bcAlmacenEquipoBodyHtml(data, almacenActivo) {
  const assigned = Array.isArray(data && data.dependientas) ? data.dependientas : [];
  const warehouse = (_cache.almacenes || []).find(function (item) {
    return mismoIdAlmacen(item.id, _almacenSeleccionadoId);
  });
  const warehouseName = warehouse && warehouse.nombre || 'Este almacén';
  if (!assigned.length) {
    return '<p class="bc-alm-equipo-empty">Todavía no hay dependientas asignadas.</p>';
  }
  return '<div class="bc-alm-equipo-list">' + assigned.map(function (person) {
    const userId = escHtml(person.usuario_id);
    const name = escHtml(person.nombre || 'Dependienta');
    const permanent = person.salario_porcentaje_permanente;
    const rate = permanent == null ? 'Sin porcentaje' : escHtml(String(permanent)) + '%';
    return '<button type="button" class="bc-alm-equipo-persona" data-bc-alm-equipo-open-modal="edit" data-user-id="' + userId + '"' +
      (almacenActivo ? '' : ' disabled') + '>' +
      '<span class="bc-alm-equipo-persona-copy"><b>' + name + '</b><small>' + escHtml(warehouseName) + ' · ' + rate + '</small></span>' +
      '<span class="bc-alm-equipo-persona-edit" aria-hidden="true">✎</span></button>';
  }).join('') + '</div>';
}

function abrirModalEquipoAlmacen(section, mode, userId) {
  const host = section && section.querySelector('[data-bc-alm-modal]');
  if (!host) return;
  const data = section.__bcEquipoData || {};
  const assigned = Array.isArray(data.dependientas) ? data.dependientas : [];
  const available = Array.isArray(data.disponibles) ? data.disponibles : [];
  const person = mode === 'edit' ? assigned.find(function (item) {
    return String(item.usuario_id) === String(userId);
  }) : null;
  if (mode === 'edit' && !person) return;
  const options = available.map(function (item) {
    return '<option value="' + escHtml(item.usuario_id) + '">' + escHtml(item.nombre || 'Dependienta') + '</option>';
  }).join('');
  const permanent = person && person.salario_porcentaje_permanente;
  const temporary = person && person.salario_porcentaje_temporal;
  let temporaryNote = '';
  if (temporary != null) {
    let detail = 'Porcentaje temporal: ' + escHtml(String(temporary)) + '%.';
    if (person.salario_temporal_consumido_en) detail += ' Ya fue aplicado y la jornada conserva su porcentaje congelado.';
    else if (person.salario_temporal_fecha) detail += ' Reservado para ' + escHtml(person.salario_temporal_fecha) + '.';
    else detail += ' Se aplicará a la próxima jornada elegible.';
    temporaryNote = '<p class="bc-alm-modal-note">' + detail + '</p>';
  }
  const isAssign = mode === 'assign';
  const title = isAssign ? 'Asignar dependienta' : 'Editar asignación';
  const content = isAssign
    ? (available.length
      ? '<label>Dependienta<select data-bc-alm-equipo-new-user><option value="">Selecciona una dependienta</option>' + options + '</select></label>'
      : '<p class="bc-alm-equipo-empty">Todas las dependientas activas ya están asignadas a este almacén.</p>')
    : '<div class="bc-alm-modal-person"><strong>' + escHtml(person.nombre || 'Dependienta') + '</strong><small>Configuración para este almacén</small></div>' + temporaryNote;
  const form = (isAssign && !available.length) ? '' :
    content +
    '<label>Porcentaje salarial (%)<input type="number" min="0" max="100" step="0.01" inputmode="decimal" data-bc-alm-equipo-rate ' +
      (isAssign ? 'data-bc-alm-equipo-new-rate ' : '') +
      'value="' + escHtml(permanent == null ? '' : String(permanent)) + '" placeholder="Ej. 5" required></label>' +
    '<label>Vigencia<select data-bc-alm-equipo-scope ' + (isAssign ? 'data-bc-alm-equipo-new-scope ' : '') + '>' +
      '<option value="PERMANENTE">Permanente · futuras jornadas</option>' +
      '<option value="PROXIMA_JORNADA">Solo próxima jornada</option></select></label>';
  host.innerHTML =
    '<section class="bc-alm-modal" role="dialog" aria-modal="true" aria-label="' + title + '">' +
      '<div class="bc-alm-modal-head"><h5>' + title + '</h5><button type="button" class="bc-alm-modal-close" data-bc-alm-equipo-modal-close aria-label="Cerrar">×</button></div>' +
      '<div class="bc-alm-modal-fields">' + form + '</div>' +
      '<p class="bc-alm-modal-error" data-bc-alm-modal-error role="alert"></p>' +
      '<div class="bc-alm-modal-actions">' +
        (isAssign && !available.length ? '' : '<button type="button" class="cc-accion" data-bc-alm-equipo-action="' + (isAssign ? 'assign' : 'save') + '" data-user-id="' + (isAssign ? '' : escHtml(userId)) + '"' + (section.dataset.almacenActivo === 'true' ? '' : ' disabled') + '>' + (isAssign ? 'Asignar' : 'Guardar') + '</button>') +
        (!isAssign ? '<button type="button" class="cc-accion danger" data-bc-alm-equipo-action="remove" data-user-id="' + escHtml(userId) + '"' + (section.dataset.almacenActivo === 'true' ? '' : ' disabled') + '>Quitar del almacén</button>' : '') +
        '<button type="button" class="cc-accion" data-bc-alm-equipo-modal-close>Cancelar</button>' +
      '</div></section>';
  host.hidden = false;
  host.setAttribute('aria-hidden', 'false');
  const focus = host.querySelector('input,select,button');
  if (focus && focus.focus) focus.focus();
}

function cerrarModalEquipoAlmacen(section) {
  const host = section && section.querySelector('[data-bc-alm-modal]');
  if (!host) return;
  host.hidden = true;
  host.setAttribute('aria-hidden', 'true');
  host.innerHTML = '';
}

async function cargarEquipoAlmacen(almacenId) {
  const section = document.querySelector('[data-bc-alm-equipo][data-almacen-id="' + String(almacenId).replace(/"/g, '') + '"]');
  if (!section) return;
  const body = section.querySelector('[data-bc-alm-equipo-body]');
  if (!body) return;
  const requestId = ++_bcAlmacenEquipoRequestId;
  const api = window.client || (typeof client !== 'undefined' ? client : null);
  if (!api || typeof api.rpc !== 'function') {
    body.innerHTML = '<p class="lista-estado">El servicio de configuración no está disponible.</p>';
    return;
  }
  try {
    const result = await api.rpc('bc8_listar_dependientas_almacen', { p_almacen_id: almacenId });
    if (requestId !== _bcAlmacenEquipoRequestId || !section.isConnected || String(_almacenSeleccionadoId) !== String(almacenId)) return;
    if (result && result.error) throw result.error;
    section.__bcEquipoData = result && result.data || {};
    body.innerHTML = bcAlmacenEquipoBodyHtml(section.__bcEquipoData, section.dataset.almacenActivo === 'true');
    const addButton = section.querySelector('[data-bc-alm-equipo-open-modal="assign"]');
    if (addButton) addButton.disabled = section.dataset.almacenActivo !== 'true' || !Array.isArray(section.__bcEquipoData.disponibles) || !section.__bcEquipoData.disponibles.length;
  } catch (error) {
    if (requestId !== _bcAlmacenEquipoRequestId || !section.isConnected) return;
    const message = error && (error.message || error.details) || 'No se pudo consultar el equipo del almacén.';
    body.innerHTML = '<p class="lista-estado">' + escHtml(message) + '</p><button type="button" class="cc-accion" data-bc-alm-equipo-action="retry">Reintentar</button>';
  }
}

async function guardarConfiguracionDependientaAlmacen(section, actionButton) {
  const almacenId = section.dataset.almacenId;
  const action = actionButton.dataset.bcAlmEquipoAction;
  const isAssign = action === 'assign';
  const modal = section.querySelector('[data-bc-alm-modal]');
  const userId = isAssign
    ? (modal.querySelector('[data-bc-alm-equipo-new-user]') || {}).value
    : actionButton.dataset.userId || (section.querySelector('[data-bc-alm-equipo-open-modal="edit"][data-user-id]') || {}).dataset.userId;
  const rateInput = modal && modal.querySelector('[data-bc-alm-equipo-rate]');
  const scopeInput = modal && modal.querySelector('[data-bc-alm-equipo-scope]');
  const modalError = modal && modal.querySelector('[data-bc-alm-modal-error]');
  if (action === 'remove') {
    if (!confirm('¿Quitar esta dependienta del equipo del almacén? Las jornadas ya programadas conservarán su porcentaje registrado.')) return;
  } else {
    const raw = rateInput && String(rateInput.value || '').trim();
    const rate = Number(raw);
    if (!userId) { if (modalError) modalError.textContent = 'Selecciona una dependienta.'; return; }
    if (!raw || !Number.isFinite(rate) || rate < 0 || rate > 100) {
      if (modalError) modalError.textContent = 'Escribe un porcentaje entre 0 y 100.';
      if (rateInput) rateInput.focus();
      return;
    }
    if (!scopeInput || !['PERMANENTE', 'PROXIMA_JORNADA'].includes(scopeInput.value)) {
      if (modalError) modalError.textContent = 'Selecciona la vigencia del porcentaje.';
      return;
    }
  }
  if (!navigator.onLine) { if (modalError) modalError.textContent = 'Necesitas conexión para guardar la configuración salarial.'; return; }
  const api = window.client || (typeof client !== 'undefined' ? client : null);
  if (!api || typeof api.rpc !== 'function') { if (modalError) modalError.textContent = 'Backend no disponible.'; return; }
  const originalLabel = actionButton.textContent;
  actionButton.disabled = true;
  actionButton.textContent = 'Guardando…';
  bcAlmacenEquipoStatus(section, 'Guardando configuración y registrando auditoría…', false);
  try {
    const result = await api.rpc('bc8_configurar_dependienta_almacen', {
      p_almacen_id: almacenId,
      p_usuario_id: userId,
      p_asignada: action !== 'remove',
      p_salario_porcentaje: action === 'remove' ? null : Number(rateInput.value),
      p_vigencia_tipo: action === 'remove' ? null : scopeInput.value
    });
    if (result && result.error) throw result.error;
    cerrarModalEquipoAlmacen(section);
    await cargarEquipoAlmacen(almacenId);
    const currentSection = document.querySelector('[data-bc-alm-equipo][data-almacen-id="' + String(almacenId).replace(/"/g, '') + '"]');
    if (currentSection) bcAlmacenEquipoStatus(currentSection, action === 'remove'
      ? 'Dependienta retirada del equipo. Las jornadas ya programadas siguen intactas.'
      : 'Configuración salarial guardada.', false);
  } catch (error) {
    const message = error && (error.message || error.details) || 'No se pudo guardar la configuración.';
    if (modalError) modalError.textContent = message;
    bcAlmacenEquipoStatus(section, message, true);
  } finally {
    if (actionButton.isConnected) { actionButton.disabled = false; actionButton.textContent = originalLabel; }
  }
}

function bcNombreClaveAlmacen(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("es").replace(/[^a-z0-9]/g, "");
}

function bcAlmacenCasaOperationsHtml(warehouse, warehouseId) {
  if (!warehouse || bcNombreClaveAlmacen(warehouse.nombre) !== "almacencasa" ||
      String(warehouse.tipo || "").toLowerCase() !== "almacenamiento") return "";
  const active = warehouse.activo !== false;
  const canConsume = typeof window.tienePermiso === "function" && window.tienePermiso("vales_salida", "crear");
  const canSell = typeof window.tienePermiso === "function" && window.tienePermiso("ventas", "crear");
  const rows = _stockVistaCargaEstado === "ok"
    ? stockVisualDelAlmacen(warehouseId).filter(row => row && row.producto_id && !row.__bc_sin_producto && Number(row.cantidad) > 0)
    : [];
  const products = rows.map(row => {
    const product = (_cache.productos || []).find(item => mismoIdAlmacen(item.id, row.producto_id));
    return {
      id: String(row.producto_id),
      name: String((product && product.variante_nombre) || (row.productos && row.productos.nombre) ||
        (product && product.nombre) || row.producto || "Producto"),
      quantity: Number(row.cantidad) || 0,
      unit: String(row.unidad || (product && product.unidad) || "unidad")
    };
  }).sort((a, b) => a.name.localeCompare(b.name, "es"));
  const options = '<option value="">Selecciona un producto con existencia</option>' + products.map(product =>
    '<option value="' + escHtml(product.id) + '" data-stock="' + escHtml(product.quantity) + '">' +
      escHtml(product.name) + ' · ' + escHtml(product.quantity) + ' ' + escHtml(product.unit) +
    '</option>'
  ).join("");
  const status = _stockVistaCargaEstado === "loading" || _stockVistaCargaEstado === "idle"
    ? "Consultando las existencias del almacén…"
    : _stockVistaCargaEstado === "error"
      ? "No hay una existencia confirmada guardada en este dispositivo. Conéctate una vez para descargar el inventario."
      : _stockVistaCargaOrigen === "offline"
        ? "Sin conexión: se usa la última existencia confirmada guardada en este dispositivo. Los movimientos quedarán pendientes hasta sincronizarse."
        : products.length ? "Solo aparecen productos con existencia positiva en Almacén Casa."
          : "No hay productos con existencia positiva para mover.";
  const disabled = !active || _stockVistaCargaEstado !== "ok" || !products.length;
  const consumeDisabled = disabled || !canConsume;
  const saleDisabled = disabled || !canSell;
  const permissionNotice = (!canConsume || !canSell)
    ? '<p class="bc-alm-local-permission">' +
        (!canConsume ? "Tu perfil no tiene permiso para registrar consumos. " : "") +
        (!canSell ? "Tu perfil no tiene permiso para registrar ventas." : "") +
      '</p>' : "";
  return '<section class="bc-alm-local-operations" data-bc-alm-local-operations data-almacen-id="' + escHtml(warehouseId) + '">' +
    '<div class="bc-alm-local-head"><div><h4>Movimientos de Almacén Casa</h4><p>Registra consumos internos y ventas locales directamente desde este almacén.</p></div></div>' +
    '<div class="bc-alm-local-actions">' +
      '<button type="button" class="cc-accion" data-bc-alm-local-open="consumo" ' + (consumeDisabled ? 'disabled' : '') + '>Registrar consumo personal</button>' +
      '<button type="button" class="cc-accion" data-bc-alm-local-open="venta" ' + (saleDisabled ? 'disabled' : '') + '>Venta rápida local</button>' +
    '</div>' +
    '<p class="bc-alm-local-status" role="status">' + escHtml(status) + '</p>' + permissionNotice +
    '<dialog class="bc-alm-local-modal" data-bc-alm-local-modal aria-labelledby="bc-alm-local-modal-title-' + escHtml(warehouseId) + '" aria-modal="true">' +
      '<div class="bc-alm-local-dialog-head"><h3 id="bc-alm-local-modal-title-' + escHtml(warehouseId) + '" data-bc-alm-local-modal-title></h3><button type="button" class="bc-alm-local-close" data-bc-alm-local-close aria-label="Cerrar ventana">×</button></div>' +
      '<form class="bc-alm-local-form" data-bc-alm-local-form="consumo" data-almacen-id="' + escHtml(warehouseId) + '" hidden novalidate>' +
      '<h5>Consumo personal</h5><label>Producto<select data-bc-alm-local-product required>' + options + '</select></label>' +
      '<label>Cantidad<input type="number" min="0.001" step="0.001" inputmode="decimal" data-bc-alm-local-quantity required></label>' +
      '<input type="hidden" data-bc-alm-local-idempotency value="">' +
      '<p class="bc-alm-local-form-hint">La salida se registrará como consumo personal y descontará el inventario mediante el servidor.</p>' +
      '<div class="bc-alm-local-form-actions"><button type="submit" class="cc-accion">Registrar consumo</button><button type="button" class="cc-accion" data-bc-alm-local-cancel>Cancelar</button></div>' +
      '<p class="bc-alm-local-message" data-bc-alm-local-message role="status" aria-live="polite"></p>' +
    '</form>' +
    '<form class="bc-alm-local-form" data-bc-alm-local-form="venta" data-almacen-id="' + escHtml(warehouseId) + '" hidden novalidate>' +
      '<h5>Venta rápida local</h5><label>Producto<select data-bc-alm-local-product required>' + options + '</select></label>' +
      '<label>Cantidad<input type="number" min="0.001" step="0.001" inputmode="decimal" data-bc-alm-local-quantity required></label>' +
      '<label>Precio manual por unidad<input type="number" min="0.01" step="0.01" inputmode="decimal" data-bc-alm-local-price required placeholder="Introduce el precio acordado"></label>' +
      '<p class="bc-alm-local-total" data-bc-alm-local-total>Total: —</p>' +
      '<p class="bc-alm-local-form-hint">Esta venta usa el precio manual y el costo FIFO. Sin conexión quedará pendiente; el servidor validará de nuevo las existencias antes de confirmarla.</p>' +
      '<input type="hidden" data-bc-alm-local-idempotency value="">' +
      '<div class="bc-alm-local-form-actions"><button type="submit" class="cc-accion">Guardar venta local</button><button type="button" class="cc-accion" data-bc-alm-local-cancel>Cancelar</button></div>' +
      '<p class="bc-alm-local-message" data-bc-alm-local-message role="status" aria-live="polite"></p>' +
    '</form>' +
    '</dialog>' +
  '</section>';
}

function bcAlmacenCasaUpdateTotal(form) {
  if (!form || form.dataset.bcAlmLocalForm !== "venta") return;
  const quantity = Number(form.querySelector("[data-bc-alm-local-quantity]")?.value);
  const price = Number(form.querySelector("[data-bc-alm-local-price]")?.value);
  const output = form.querySelector("[data-bc-alm-local-total]");
  if (!output) return;
  output.textContent = Number.isFinite(quantity) && quantity > 0 && Number.isFinite(price) && price > 0
    ? "Total: " + (quantity * price).toLocaleString("es")
    : "Total: —";
}

function bcAlmacenCasaSetMessage(form, message, isError) {
  const output = form && form.querySelector("[data-bc-alm-local-message]");
  if (!output) return;
  output.textContent = String(message || "");
  output.classList.toggle("is-error", !!isError);
  output.classList.toggle("is-ok", !isError && !!message);
}

function bcAlmacenCasaCloseForms(section) {
  if (!section) return;
  const modal = section.querySelector("[data-bc-alm-local-modal]");
  if (modal && typeof modal.close === "function" && modal.open) modal.close();
  else if (modal) modal.removeAttribute("open");
  section.querySelectorAll("[data-bc-alm-local-form]").forEach(form => {
    form.hidden = true;
    form.reset();
    const key = form.querySelector("[data-bc-alm-local-idempotency]");
    if (key) key.value = "";
    bcAlmacenCasaSetMessage(form, "", false);
  });
  const trigger = section._bcAlmLocalLastTrigger;
  section._bcAlmLocalLastTrigger = null;
  if (trigger && trigger.isConnected && typeof trigger.focus === "function") trigger.focus();
}

async function bcAlmacenCasaPendingQuantity(warehouseId, productId) {
  if (typeof obtenerOperacionesVisiblesPanel !== "function") {
    throw new Error("No se pudo consultar la cola local para proteger las existencias.");
  }
  const operations = await obtenerOperacionesVisiblesPanel(true);
  return operations.reduce((total, operation) => {
    if (!operation || !["PENDIENTE", "SINCRONIZANDO"].includes(operation.estado)) return total;
    const payload = operation.payload || {};
    if (String(payload.p_almacen_id) !== String(warehouseId) ||
        String(payload.p_producto_id) !== String(productId)) return total;
    const consumes = operation.tipo === "venta_local_almacen" ||
      (operation.tipo === "vale" && payload.p_tipo === "consumo_personal");
    return total + (consumes ? Math.max(0, Number(payload.p_cantidad) || 0) : 0);
  }, 0);
}

async function bcAlmacenCasaSubmit(form) {
  const operation = form.dataset.bcAlmLocalForm;
  const warehouseId = form.dataset.almacenId;
  const warehouse = (_cache.almacenes || []).find(item => mismoIdAlmacen(item.id, warehouseId));
  if (!warehouse || bcNombreClaveAlmacen(warehouse.nombre) !== "almacencasa" ||
      String(warehouse.tipo || "").toLowerCase() !== "almacenamiento" || warehouse.activo === false) {
    bcAlmacenCasaSetMessage(form, "Almacén Casa no está disponible para movimientos.", true);
    return;
  }
  const select = form.querySelector("[data-bc-alm-local-product]");
  const option = select && select.options[select.selectedIndex];
  const productId = select && select.value;
  const quantityInput = form.querySelector("[data-bc-alm-local-quantity]");
  const quantity = Number(quantityInput && quantityInput.value);
  const stock = Number(option && option.dataset.stock);
  if (!productId || !quantityInput.value || !Number.isFinite(quantity) || quantity <= 0) {
    bcAlmacenCasaSetMessage(form, "Selecciona un producto e introduce una cantidad mayor que cero.", true);
    return;
  }
  const button = form.querySelector('button[type="submit"]');
  const oldText = button && button.textContent;
  if (button) { button.disabled = true; button.textContent = "Guardando…"; }
  try {
    if (!Number.isFinite(stock) || stock <= 0) {
      throw new Error("No hay una existencia positiva confirmada para este producto.");
    }
    const offlineMode = !navigator.onLine || window.__BC_OFFLINE_AUTH__ === true;
    let pendingQuantity = 0;
    try {
      pendingQuantity = await bcAlmacenCasaPendingQuantity(warehouseId, productId);
    } catch (queueError) {
      if (offlineMode) throw queueError;
    }
    const available = Math.max(0, stock - pendingQuantity);
    if (quantity > available) {
      throw new Error("La cantidad supera la existencia disponible después de movimientos pendientes (" + available + ").");
    }
    if (operation === "consumo") {
      if (typeof window.tienePermiso !== "function" || !window.tienePermiso("vales_salida", "crear")) {
        throw new Error("Tu perfil no tiene permiso para registrar consumos personales.");
      }
      const keyInput = form.querySelector("[data-bc-alm-local-idempotency]");
      if (!keyInput.value) keyInput.value = crypto.randomUUID();
      const result = await ejecutarOperacion("vale", {
        p_producto_id: productId,
        p_almacen_id: warehouseId,
        p_tipo: "consumo_personal",
        p_cantidad: quantity,
        p_idempotency_key: keyInput.value
      });
      if (!result || !result.ok) throw (result && result.error) || new Error("No se pudo registrar el consumo.");
      if (result.offline) {
        bcAlmacenCasaSetMessage(form, "Consumo guardado en la cola sin conexión. Se enviará cuando vuelva internet; todavía no se confirma el descuento.", false);
        keyInput.value = "";
      } else {
        bcAlmacenCasaSetMessage(form, "Consumo personal registrado. El servidor confirmó la salida y el descuento de inventario.", false);
        keyInput.value = "";
        if (typeof setMsg === "function") setMsg("msg-almacenes", "Consumo personal registrado en Almacén Casa.", true);
        await cargarStockAlmacenes(true);
        seleccionarAlmacen(warehouseId);
      }
    } else if (operation === "venta") {
      if (typeof window.tienePermiso !== "function" || !window.tienePermiso("ventas", "crear")) {
        throw new Error("Tu perfil no tiene permiso para registrar ventas.");
      }
      const priceInput = form.querySelector("[data-bc-alm-local-price]");
      const price = Number(priceInput && priceInput.value);
      if (!priceInput.value || !Number.isFinite(price) || price <= 0) {
        throw new Error("Introduce un precio manual mayor que cero.");
      }
      const keyInput = form.querySelector("[data-bc-alm-local-idempotency]");
      if (!keyInput.value) keyInput.value = crypto.randomUUID();
      const result = await ejecutarOperacion("venta_local_almacen", {
        p_almacen_id: warehouseId,
        p_producto_id: productId,
        p_cantidad: quantity,
        p_precio_unitario: price,
        p_idempotency_key: keyInput.value
      });
      if (!result || !result.ok) throw (result && result.error) || new Error("No se pudo guardar la venta local.");
      if (result.offline) {
        bcAlmacenCasaSetMessage(form, "Venta local guardada en la cola sin conexión. Se confirmará cuando vuelva internet; el servidor comprobará nuevamente el saldo y el costo FIFO.", false);
        keyInput.value = "";
      } else {
        bcAlmacenCasaSetMessage(form, "Venta local confirmada. Precio: " + price.toLocaleString("es") +
          " · Total: " + (price * quantity).toLocaleString("es") + ". El servidor confirmó el movimiento.", false);
        if (typeof setMsg === "function") setMsg("msg-almacenes", "Venta local de Almacén Casa registrada correctamente.", true);
        keyInput.value = "";
        await cargarStockAlmacenes(true);
        seleccionarAlmacen(warehouseId);
      }
    } else {
      throw new Error("Tipo de movimiento desconocido.");
    }
  } catch (error) {
    bcAlmacenCasaSetMessage(form, error && (error.message || error.details) || "No se pudo guardar el movimiento.", true);
  } finally {
    if (button && button.isConnected) { button.disabled = false; button.textContent = oldText || "Guardar"; }
  }
}

function renderPanelAlmacenSeleccionado() {
  const panel = document.getElementById("alm-info-panel");
  if (!panel) return;
  const id = _almacenSeleccionadoId;
  if (!id) {
    panel.innerHTML = '<div class="bc-alm-empty"><strong>Almacenes</strong><span>Selecciona un almacén para consultar su personal, salarios e inventario.</span></div>';
    const productsTitle = document.querySelector(".alm-productos-titulo");
    if (productsTitle) productsTitle.hidden = true;
    renderProductosDelAlmacen(null);
    actualizarBotonesAccionesAlmacen();
    return;
  }
  const productsTitle = document.querySelector(".alm-productos-titulo");
  if (productsTitle) productsTitle.hidden = false;
  const a = (_cache.almacenes || []).find((x) => mismoIdAlmacen(x.id, id));
  if (!a) {
    panel.innerHTML = '<p class="lista-estado">Almacén no encontrado.</p>';
    renderProductosDelAlmacen(null);
    return;
  }
  if (_stockVistaCargaEstado !== "ok") {
    const active = a.activo !== false;
    const message = _stockVistaCargaEstado === "error"
      ? "No hay conexión ni una copia local confirmada del saldo. Conéctate una vez para descargar el inventario."
      : "Consultando el saldo actual de la jornada…";
    panel.innerHTML =
      '<div class="alm-info-grid">' +
        '<div class="alm-info-item"><span class="alm-info-label">Nombre</span><span class="alm-info-valor">' + escHtml(a.nombre) + "</span></div>" +
        '<div class="alm-info-item"><span class="alm-info-label">Tipo</span><span class="alm-info-valor">' + escHtml(etiquetaTipoAlmacen(a.tipo)) + "</span></div>" +
        '<div class="alm-info-item"><span class="alm-info-label">Estado</span><span class="alm-info-valor ' + (active ? "alm-estado-activo" : "alm-estado-inactivo") + '">' + (active ? "Activo" : "Inactivo") + "</span></div>" +
        '<div class="alm-info-item"><span class="alm-info-label">Inventario</span><span class="alm-info-valor">' + escHtml(message) + "</span></div>" +
      "</div>" + bcAlmacenCasaOperationsHtml(a, id) + bcAlmacenEquipoSectionHtml(id, active);
    cargarEquipoAlmacen(id);
    renderProductosDelAlmacen(id);
    actualizarBotonesAccionesAlmacen();
    return;
  }

  const stock = stockVisualDelAlmacen(id);
  const productosCount = stock.filter((row) => !row.__bc_sin_producto).length;
  let unidades = 0;
  let bajoMin = 0;
  let agotados = 0;
  let sinMinimo = 0;
  stock.forEach((row) => {
    const cant = Number(row.cantidad) || 0;
    unidades += cant;
    if (row.__bc_sin_producto) return;
    if (row.estado === "sin_minimo" || row.minimo == null || Number(row.minimo) <= 0) sinMinimo++;
    else if (cant <= 0) agotados++;
    else if (cant <= Number(row.minimo)) bajoMin++;
  });
  const activo = a.activo !== false;
  const fmtQty = (v) => typeof window.numberFmt === 'function' ? window.numberFmt(v) : String(v == null ? 0 : v);
  panel.innerHTML =
    '<div class="alm-info-grid">' +
      '<div class="alm-info-item"><span class="alm-info-label">Nombre</span><span class="alm-info-valor">' + escHtml(a.nombre) + "</span></div>" +
      '<div class="alm-info-item"><span class="alm-info-label">Tipo</span><span class="alm-info-valor">' + escHtml(etiquetaTipoAlmacen(a.tipo)) + "</span></div>" +
      '<div class="alm-info-item"><span class="alm-info-label">Estado</span><span class="alm-info-valor ' + (activo ? "alm-estado-activo" : "alm-estado-inactivo") + '">' + (activo ? "Activo" : "Inactivo") + "</span></div>" +
      '<div class="alm-info-item"><span class="alm-info-label">Productos</span><span class="alm-info-valor">' + productosCount + "</span></div>" +
      '<div class="alm-info-item"><span class="alm-info-label">Unidades</span><span class="alm-info-valor">' + fmtQty(unidades) + "</span></div>" +
      '<div class="alm-info-item"><span class="alm-info-label">Alertas</span><span class="alm-info-valor">' +
        (bajoMin + agotados + sinMinimo > 0
          ? (agotados ? fmtQty(agotados) + " agotado(s)" : "") +
            (agotados && (bajoMin || sinMinimo) ? " · " : "") +
            (bajoMin ? fmtQty(bajoMin) + " bajo mínimo" : "") +
            (bajoMin && sinMinimo ? " · " : "") +
            (sinMinimo ? fmtQty(sinMinimo) + " sin mínimo" : "")
          : "Sin alertas") +
      "</span></div>" +
    "</div>" + bcAlmacenCasaOperationsHtml(a, id) + bcAlmacenEquipoSectionHtml(id, activo);
  cargarEquipoAlmacen(id);
  renderProductosDelAlmacen(id);
  actualizarBotonesAccionesAlmacen();
}

function aplicarPaginacionStockAlmacen(lista, requestedPage) {
  if (!lista) return;
  const filter = lista.querySelector("[data-bc-alm-category-filter]");
  const selectedCategory = filter ? String(filter.value || "") : "";
  const allRows = Array.from(lista.querySelectorAll("[data-bc-alm-stock-row]"));
  const matchingRows = allRows.filter(function (row) {
    return !selectedCategory || row.dataset.category === selectedCategory;
  });
  const pageSize = window.matchMedia && window.matchMedia("(max-width: 520px)").matches ? 7 : 10;
  const pageCount = Math.max(1, Math.ceil(matchingRows.length / pageSize));
  const page = Math.max(0, Math.min(pageCount - 1, Number.isFinite(Number(requestedPage)) ? Math.floor(Number(requestedPage)) : 0));
  const start = page * pageSize;
  const end = Math.min(start + pageSize, matchingRows.length);
  const visibleRows = new Set(matchingRows.slice(start, end));
  allRows.forEach(function (row) { row.hidden = !visibleRows.has(row); });
  const count = lista.querySelector("[data-bc-alm-stock-count]");
  if (count) count.textContent = matchingRows.length
    ? "Mostrando " + (start + 1) + "–" + end + " de " + matchingRows.length
    : "0 productos";
  const pageLabel = lista.querySelector("[data-bc-alm-stock-page-label]");
  if (pageLabel) pageLabel.textContent = "Página " + (page + 1) + " de " + pageCount;
  const previous = lista.querySelector('[data-bc-alm-stock-page="prev"]');
  const next = lista.querySelector('[data-bc-alm-stock-page="next"]');
  if (previous) previous.disabled = page <= 0;
  if (next) next.disabled = page >= pageCount - 1;
  lista.dataset.pageIndex = String(page);
}

function renderProductosDelAlmacen(almacen_id) {
  const lista = document.getElementById("lista-stock");
  if (!lista) return;
  if (!almacen_id) {
    lista.innerHTML = '<p class="bc-alm-stock-empty">El inventario aparecerá aquí al seleccionar un almacén.</p>';
    return;
  }
  if (_stockVistaCargaEstado === "idle" || _stockVistaCargaEstado === "loading") {
    lista.innerHTML = '<p class="lista-estado">Cargando inventario del almacén…</p>';
    if (_stockVistaCargaEstado === "idle" && almacenPanelVisible()) cargarStockVisualAlmacenes(false);
    return;
  }
  if (_stockVistaCargaEstado === "error") {
    lista.innerHTML =
      '<p class="lista-estado">No se pudo confirmar el inventario actual' +
      (_stockVistaCargaError ? ": " + escHtml(String(_stockVistaCargaError).slice(0, 120)) : ".") +
      "</p>" +
      '<button type="button" class="cc-accion" id="bc-alm-stock-reintentar">Reintentar</button>';
    var retry = document.getElementById("bc-alm-stock-reintentar");
    if (retry && !retry.dataset.bound) {
      retry.dataset.bound = "1";
      retry.addEventListener("click", function () { cargarStockVisualAlmacenes(true); });
    }
    return;
  }
  const stock = stockVisualDelAlmacen(almacen_id);
  if (stock.length === 0) {
    lista.innerHTML = '<p class="lista-estado">Este almacén no tiene productos ni saldos de jornada registrados.</p>';
    return;
  }
  const productsById = {};
  (_cache.productos || []).forEach((item) => { productsById[String(item.id)] = item; });
  const rows = stock.slice().map(function (row) {
    const product = productsById[String(row.producto_id)];
    const name = (product && product.variante_nombre) || (row.productos && row.productos.nombre) ||
      (product && product.nombre) || row.producto || "—";
    const category = product && product.categorias && product.categorias.nombre ||
      product && product.categoria && (product.categoria.nombre || product.categoria) ||
      row.categoria || row.categoria_nombre || "Sin categoría";
    const quantity = Number(row.cantidad) || 0;
    const unit = row.unidad || (product && product.unidad) || "unidad";
    const minimum = row.minimo != null && Number(row.minimo) > 0 ? Number(row.minimo) : null;
    const status = row.estado === "sin_minimo" || minimum == null
      ? "Sin mínimo" : quantity <= 0 ? "Agotado" : quantity <= minimum ? "Bajo mínimo" : "";
    const quantityText = (typeof window.numberFmt === "function" ? window.numberFmt(quantity) : money(quantity)) + " " + unit;
    return { name, category, quantity, quantityText, status };
  }).sort((a,b)=>a.name.localeCompare(b.name,"es"));
  const categories = Array.from(new Set(rows.map(row=>row.category))).sort((a,b)=>a.localeCompare(b,"es"));
  const options = ['<option value="">Todas las categorías</option>'].concat(categories.map(category =>
    '<option value="' + escHtml(category) + '">' + escHtml(category) + '</option>'
  )).join('');
  lista.innerHTML =
    '<div class="bc-alm-stock-toolbar"><span class="bc-alm-stock-count" data-bc-alm-stock-count>' + rows.length + ' productos</span>' +
      '<label class="bc-alm-stock-filter"><span>Categoría</span><select data-bc-alm-category-filter aria-label="Filtrar productos por categoría">' + options + '</select></label></div>' +
    '<div class="bc-alm-stock-table-wrap"><table class="bc-alm-stock-table"><thead><tr><th scope="col">Producto</th><th scope="col">Categoría</th><th scope="col">Cantidad</th></tr></thead><tbody>' +
    rows.map(row =>
      '<tr data-bc-alm-stock-row data-category="' + escHtml(row.category) + '">' +
        '<td class="bc-alm-stock-name" title="' + escHtml(row.name) + '">' + escHtml(row.name) + '</td>' +
        '<td class="bc-alm-stock-category" title="' + escHtml(row.category) + '">' + escHtml(row.category) + '</td>' +
        '<td class="bc-alm-stock-quantity' + (row.status ? ' is-alert' : '') + '" title="' + escHtml(row.status) + '">' +
          escHtml(row.quantityText) + (row.status ? '<small>' + escHtml(row.status) + '</small>' : '') +
        '</td></tr>'
    ).join('') +
    '</tbody></table></div>' +
    '<div class="bc-alm-stock-pagination">' +
      '<button type="button" class="bc-alm-stock-page-btn" data-bc-alm-stock-page="prev" disabled>Anterior</button>' +
      '<span data-bc-alm-stock-page-label>Página 1 de 1</span>' +
      '<button type="button" class="bc-alm-stock-page-btn" data-bc-alm-stock-page="next" disabled>Siguiente</button>' +
    '</div>';
  const warehouseForBajaList = (_cache.almacenes || []).find(item => mismoIdAlmacen(item.id, almacen_id));
  if (warehouseForBajaList && warehouseForBajaList.activo !== false &&
      typeof window.tienePermiso === 'function' && window.tienePermiso('bajas', 'ver') && window.tienePermiso('bajas', 'crear')) {
    const toolbar = lista.querySelector('.bc-alm-stock-toolbar');
    if (toolbar) {
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'cc-accion bc-alm-stock-baja-list-btn';
      action.dataset.bcAlmStockBajaLista = String(almacen_id);
      action.textContent = 'Registrar baja en lista';
      toolbar.appendChild(action);
    }
  }
  aplicarPaginacionStockAlmacen(lista, 0);
}

function seleccionarAlmacen(id) {
  const nextId = id || null;
  const changed = String(nextId || '') !== String(_almacenSeleccionadoId || '');
  if (changed) {
    invalidarStockVisualAlmacenes();
    _cache.stock_visual = [];
  }
  _almacenSeleccionadoId = nextId;
  const sel = document.getElementById("alm-selector");
  if (sel) sel.value = nextId || "";
  renderPanelAlmacenSeleccionado();
  if (nextId && _stockCargaEstado !== "ok" && _stockCargaEstado !== "loading") {
    cargarStockAlmacenes(false);
  } else if (nextId) {
    cargarStockVisualAlmacenes(false);
  }
}

let _stockCargaForcedPromise = null;
function cargarStockAlmacenes(force, internalForcedRetry) {
  if (_stockCargaForcedPromise && !internalForcedRetry) return _stockCargaForcedPromise;
  if (_stockCargaEstado === "loading" && _stockCargaPromise) {
    if (!force) return _stockCargaPromise;
    // If an older read was already in flight at the moment a purchase committed,
    // wait for it and then issue a new, forced read. Never treat that older read
    // as confirmation of the post-commit balance.
    var pendingRead = _stockCargaPromise;
    _cache.stock = [];
    window.__BC_STOCK_CONFIRMED__ = false;
    if (_stockCargaForcedPromise) return _stockCargaForcedPromise;
    _stockCargaForcedPromise = pendingRead.catch(function () { return []; }).then(function () {
      return cargarStockAlmacenes(true, true);
    }).finally(function () { _stockCargaForcedPromise = null; });
    return _stockCargaForcedPromise;
  }
  if (_stockCargaEstado === "ok" && !force) {
    renderPanelAlmacenSeleccionado();
    if (_stockVistaCargaEstado !== "ok" && almacenPanelVisible()) cargarStockVisualAlmacenes(false);
    return Promise.resolve(_cache.stock || []);
  }
  if (force) {
    _cache.stock = [];
    window.__BC_STOCK_CONFIRMED__ = false;
    if (almacenPanelVisible()) cargarStockVisualAlmacenes(true);
    else invalidarStockVisualAlmacenes();
  }
  _stockCargaEstado = "loading";
  _stockCargaError = null;
  renderPanelAlmacenSeleccionado();

  _stockCargaPromise = (async function () {
    var safetyTimer = setTimeout(function () {
      if (_stockCargaEstado === "loading") {
        console.warn("[BattleCruiser] stock safety timeout");
        _stockCargaEstado = "error";
        _stockCargaError = "timeout de seguridad";
        _stockCargaPromise = null;
        try { renderPanelAlmacenSeleccionado(); } catch (e) {}
      }
    }, (BC_STOCK_TIMEOUT_MS || 12000) + 2500);

    try {
      var productosP = Promise.resolve();
      if (typeof cargarProductos === "function") {
        productosP = bcConTimeoutLocal(cargarProductos(), BC_STOCK_TIMEOUT_MS, "productos").then(function (p) {
          if (Array.isArray(p)) _cache.productos = p;
        }).catch(function () {});
      }

      // A forced refresh must bypass withCache entirely. Purchases and
      // transfers commit to Supabase first; reusing a fulfilled cache entry
      // leaves the stock validator reading the previous balance until reload.
      var stockRequest = force
        ? Promise.resolve().then(function () {
            return client.from("stock").select("producto_id, almacen_id, cantidad, minimo");
          }).then(function (result) {
            if (result && result.error) throw result.error;
            return result && Array.isArray(result.data) ? result.data : [];
          })
        : withCache("stock", function () {
            return client.from("stock").select("producto_id, almacen_id, cantidad, minimo");
          });
      var stockP = bcConTimeoutLocal(stockRequest, BC_STOCK_TIMEOUT_MS, "stock");

      var pair = await Promise.all([stockP, productosP]);
      var stock = pair[0];
      _cache.stock = Array.isArray(stock) ? stock : [];
      window.__BC_STOCK_CONFIRMED__ = true;
      window.__BC_STOCK_ERROR__ = null;
      _stockCargaEstado = "ok";
      _stockCargaError = null;
      try { if (typeof renderResumen === "function") renderResumen(); } catch (e) {}
      return _cache.stock;
    } catch (e) {
      console.warn("[BattleCruiser] cargarStockAlmacenes", e);
      window.__BC_STOCK_CONFIRMED__ = false;
      _stockCargaEstado = "error";
      _stockCargaError = (e && e.message) ? e.message : "Error de red";
      window.__BC_STOCK_ERROR__ = _stockCargaError;
      return [];
    } finally {
      clearTimeout(safetyTimer);
      _stockCargaPromise = null;
      if (!force && almacenPanelVisible()) cargarStockVisualAlmacenes(false);
      renderPanelAlmacenSeleccionado();
    }
  })();

  if (force && !internalForcedRetry) {
    _stockCargaForcedPromise = _stockCargaPromise.finally(function () { _stockCargaForcedPromise = null; });
    return _stockCargaForcedPromise;
  }
  return _stockCargaPromise;
}

function cerrarFormAlmacen() {
  const form = document.getElementById("form-almacen");
  if (!form) return;
  form.reset();
  form.classList.add("hidden");
  const editId = document.getElementById("alm-editando-id");
  if (editId) editId.value = "";
  const submit = document.getElementById("alm-submit-btn");
  if (submit) submit.textContent = "Crear almacén";
  setMsg("msg-almacenes", "", true);
}

function abrirFormCrearAlmacen() {
  if (typeof window.__BC_M277_openCreateAlmacen === "function") {
    window.__BC_M277_openCreateAlmacen();
    return;
  }
  cerrarFormAlmacen();
  const form = document.getElementById("form-almacen");
  if (form) form.classList.remove("hidden");
  const nombre = document.getElementById("alm-nombre");
  if (nombre) nombre.focus();
}

function abrirFormEditarAlmacen() {
  if (typeof window.__BC_M277_openEditAlmacen === "function") {
    window.__BC_M277_openEditAlmacen();
    return;
  }
  if (!_almacenSeleccionadoId) return;
  const a = (_cache.almacenes || []).find((x) => mismoIdAlmacen(x.id, _almacenSeleccionadoId));
  if (!a) return;
  const form = document.getElementById("form-almacen");
  if (!form) return;
  form.classList.remove("hidden");
  document.getElementById("alm-editando-id").value = a.id;
  document.getElementById("alm-nombre").value = a.nombre || "";
  var tipo = a.tipo === "venta" ? "minorista" : (a.tipo || "");
  document.getElementById("alm-tipo").value = tipo;
  document.getElementById("alm-submit-btn").textContent = "Guardar cambios";
  document.getElementById("alm-nombre").focus();
}

async function refrescarAlmacenes() {
  setLoading("lista-almacenes", "Cargando almacenes…");
  const almacenes = await cargarAlmacenes();
  _cache.almacenes = almacenes;
  renderResumen();
  const lista = document.getElementById("lista-almacenes");
  if (lista) {
    if (almacenes.length === 0) {
      setEmpty("lista-almacenes", mensajeListaVacia("almacenes", "Todavía no hay almacenes cargados."));
    } else {
      lista.innerHTML = "";
      almacenes.forEach((a) => {
        const div = document.createElement("div");
        div.className = "lista-item" + (a.activo === false ? " lista-item-inactivo" : "");
        const estado = a.activo === false ? ' <span class="muted">· Inactivo</span>' : "";
        div.innerHTML = "<span>" + escHtml(a.nombre) + estado + '</span><span class="muted">' + escHtml(etiquetaTipoAlmacen(a.tipo)) + "</span>";
        lista.appendChild(div);
      });
    }
  }

  llenarSelectorAlmacenes(almacenes);
  renderPanelAlmacenSeleccionado();
  cargarStockAlmacenes(false);

  fillSelect(document.getElementById("trf-origen"), almacenes, "id", (a) => a.nombre);
  fillSelect(document.getElementById("trf-destino"), almacenes, "id", (a) => a.nombre);
  fillSelect(document.getElementById("vale-almacen"), almacenes, "id", (a) => a.nombre);
  return almacenes;
}

async function bcRefrescarStockYSelectsInterno() {
  try {
    // Cargar productos SIN categorias para evitar error con columna eliminada
    const productosResult = await client.from("productos")
      .select("id, nombre, unidad, precio_normal, precio_mayorista, activo, imagen_url, categoria_id, presentacion_id, inventario_mixto, producto_padre_id, variante_nombre, archivado_at, archivado_por, motivo_archivo, presentaciones(nombre)")
      .order("nombre");
    
    const productos = productosResult.data || [];
    const productosMovimiento = typeof productosOperativos === "function"
      ? productosOperativos(productos)
      : productos.filter((p) => !p.inventario_mixto || !!p.producto_padre_id);
    fillSelect(document.getElementById("trf-producto"), productosMovimiento, "id", (p) => p.nombre);
    fillSelect(document.getElementById("vale-producto"), productosMovimiento, "id", (p) => p.nombre);
  } catch (e) {
    console.warn("[BattleCruiser] refrescarStockYSelects productos", e);
  }
  // Read the post-commit balance from Supabase, not from the last completed
  // cache load. This keeps Transfers immediately consistent after a purchase.
  const refreshedStock = await cargarStockAlmacenes(true);
  if (_stockCargaEstado !== "ok") {
    // Never leave stale quantities available to the transfer validator after a
    // committed operation if the fresh database read itself failed. Return a
    // safe empty result instead of throwing into offline reconciliation callers.
    _cache.stock = [];
    window.__BC_STOCK_CONFIRMED__ = false;
    console.warn("[BattleCruiser] No se pudo confirmar stock nuevo desde Supabase; las transferencias quedan bloqueadas hasta actualizar.");
    return [];
  }
  return refreshedStock;
}

let _bcStockSelectsRefreshPromise = null;
function refrescarStockYSelects() {
  if (_bcStockSelectsRefreshPromise) return _bcStockSelectsRefreshPromise;
  const current = bcRefrescarStockYSelectsInterno();
  _bcStockSelectsRefreshPromise = current.finally(function () { _bcStockSelectsRefreshPromise = null; });
  return _bcStockSelectsRefreshPromise;
}

safeInit("form-almacen", () => {
  const form = document.getElementById("form-almacen");
  if (!form) return;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const nombre = document.getElementById("alm-nombre").value.trim();
    let tipoUi = document.getElementById("alm-tipo").value;
    const tipoRpc = tipoAlmacenUiARpc(tipoUi);
    const editandoId = (document.getElementById("alm-editando-id") || {}).value || "";
    const submitBtn = document.getElementById("alm-submit-btn") || e.target.querySelector("button[type='submit']");

    if (!nombre || !tipoRpc) {
      setMsg("msg-almacenes", "Completá nombre y tipo.", false);
      return;
    }

    submitBtn.disabled = true;
    let resultado;
    if (editandoId) {
      resultado = await editarAlmacen(editandoId, { p_nombre: nombre, p_tipo: tipoRpc });
    } else {
      resultado = await ejecutarOperacion("almacen", {
        p_nombre: nombre,
        p_tipo: tipoRpc,
      });
    }
    submitBtn.disabled = false;

    if (!resultado.ok) {
      setMsg("msg-almacenes", "No se pudo " + (editandoId ? "editar" : "crear") + ": " + explicarError(resultado.error, editandoId ? "editar almacén" : "crear almacén"), false);
      return;
    }
    if (resultado.offline) {
      setMsg("msg-almacenes", (editandoId ? "Cambios" : "Almacén") + " guardado(s), se sincronizará cuando vuelva la conexión.", true);
      cerrarFormAlmacen();
    } else {
      setMsg("msg-almacenes", editandoId ? "Almacén actualizado." : "Almacén creado.", true);
      cerrarFormAlmacen();
      await refrescarAlmacenes();
      await cargarStockAlmacenes(true);
      if (editandoId) seleccionarAlmacen(editandoId);
      else if (resultado.data && resultado.data.id) seleccionarAlmacen(resultado.data.id);
      else if (typeof resultado.data === "string") seleccionarAlmacen(resultado.data);
    }
  });
});

safeInit("almacenes-ui", () => {
  const sel = document.getElementById("alm-selector");
  if (sel) {
    sel.addEventListener("change", () => {
      seleccionarAlmacen(sel.value || null);
    });
  }

  const btnMenu = document.getElementById("alm-acciones-btn");
  const menu = document.getElementById("alm-acciones-menu");
  if (btnMenu && menu) {
    btnMenu.addEventListener("click", (e) => {
      e.stopPropagation();
      menu.classList.toggle("hidden");
    });
    document.addEventListener("click", (e) => {
      if (!menu.classList.contains("hidden") && !menu.contains(e.target) && e.target !== btnMenu) {
        menu.classList.add("hidden");
      }
    });
  }

  const btnCrear = document.getElementById("alm-crear-btn");
  if (btnCrear) {
    btnCrear.addEventListener("click", () => {
      if (menu) menu.classList.add("hidden");
      abrirFormCrearAlmacen();
    });
  }
  const btnEditar = document.getElementById("alm-editar-btn");
  if (btnEditar) {
    btnEditar.addEventListener("click", () => {
      if (menu) menu.classList.add("hidden");
      abrirFormEditarAlmacen();
    });
  }
  const btnToggle = document.getElementById("alm-toggle-btn");
  if (btnToggle) {
    btnToggle.addEventListener("click", async () => {
      if (menu) menu.classList.add("hidden");
      if (!_almacenSeleccionadoId) return;
      const a = (_cache.almacenes || []).find((x) => mismoIdAlmacen(x.id, _almacenSeleccionadoId));
      if (!a) return;
      const nuevoActivo = a.activo === false;
      btnToggle.disabled = true;
      const resultado = await activarDesactivarAlmacen(a.id, nuevoActivo);
      btnToggle.disabled = false;
      if (!resultado.ok) {
        setMsg("msg-almacenes", "No se pudo cambiar el estado: " + explicarError(resultado.error, "cambiar estado de almacén"), false);
        return;
      }
      setMsg("msg-almacenes", resultado.offline
        ? "Cambio de estado guardado, se sincronizará cuando vuelva la conexión."
        : (nuevoActivo ? "Almacén activado." : "Almacén desactivado."), true);
      if (!resultado.offline) {
        await refrescarAlmacenes();
        await cargarStockAlmacenes(true);
        seleccionarAlmacen(a.id);
      }
    });
  }
  const btnCancelar = document.getElementById("alm-cancelar-btn");
  if (btnCancelar) btnCancelar.addEventListener("click", () => cerrarFormAlmacen());

  const equipoPanel = document.getElementById("alm-info-panel");
  if (equipoPanel && !equipoPanel.dataset.bcAlmEquipoBound) {
    equipoPanel.dataset.bcAlmEquipoBound = "1";
    equipoPanel.addEventListener("click", function (event) {
      const section = event.target && event.target.closest ? event.target.closest("[data-bc-alm-equipo]") : null;
      if (!section) return;
      const close = event.target.closest("[data-bc-alm-equipo-modal-close]");
      const modalBackdrop = event.target.closest("[data-bc-alm-modal]");
      if (close || (modalBackdrop && event.target === modalBackdrop)) {
        cerrarModalEquipoAlmacen(section);
        return;
      }
      const open = event.target.closest("[data-bc-alm-equipo-open-modal]");
      if (open) {
        abrirModalEquipoAlmacen(section, open.dataset.bcAlmEquipoOpenModal, open.dataset.userId || null);
        return;
      }
      const button = event.target.closest("[data-bc-alm-equipo-action]");
      if (!button) return;
      const action = button.dataset.bcAlmEquipoAction;
      if (action === "retry") { cargarEquipoAlmacen(section.dataset.almacenId); return; }
      if (!["assign", "save", "remove"].includes(action)) return;
      guardarConfiguracionDependientaAlmacen(section, button);
    });
  }
  if (equipoPanel && !equipoPanel.dataset.bcAlmLocalOpsBound) {
    equipoPanel.dataset.bcAlmLocalOpsBound = "1";
    equipoPanel.addEventListener("click", function (event) {
      const section = event.target && event.target.closest ? event.target.closest("[data-bc-alm-local-operations]") : null;
      if (!section) return;
      const open = event.target.closest("[data-bc-alm-local-open]");
      if (open) {
        if (open.disabled) return;
        const modal = section.querySelector("[data-bc-alm-local-modal]");
        const form = section.querySelector('[data-bc-alm-local-form="' + open.dataset.bcAlmLocalOpen + '"]');
        section.querySelectorAll("[data-bc-alm-local-form]").forEach(item => { item.hidden = true; });
        if (!form || !modal) return;
        const title = modal.querySelector("[data-bc-alm-local-modal-title]");
        const heading = form.querySelector("h5");
        if (title) title.textContent = heading ? heading.textContent : "Movimiento de almacén";
        form.hidden = false;
        section._bcAlmLocalLastTrigger = open;
        if (typeof modal.showModal === "function") {
          if (!modal.open) modal.showModal();
        } else {
          modal.setAttribute("open", "");
        }
        form.querySelector("[data-bc-alm-local-product]")?.focus();
        return;
      }
      if (event.target.closest("[data-bc-alm-local-cancel],[data-bc-alm-local-close]")) {
        bcAlmacenCasaCloseForms(section);
      }
    });
    equipoPanel.addEventListener("cancel", function (event) {
      const modal = event.target && event.target.closest ? event.target.closest("[data-bc-alm-local-modal]") : null;
      if (!modal) return;
      event.preventDefault();
      const section = modal.closest("[data-bc-alm-local-operations]");
      bcAlmacenCasaCloseForms(section);
    }, true);
    equipoPanel.addEventListener("submit", function (event) {
      const form = event.target && event.target.closest ? event.target.closest("form[data-bc-alm-local-form]") : null;
      if (!form) return;
      event.preventDefault();
      bcAlmacenCasaSubmit(form);
    });
    equipoPanel.addEventListener("change", function (event) {
      const select = event.target && event.target.closest ? event.target.closest("[data-bc-alm-local-product]") : null;
      if (!select) return;
      const form = select.closest("[data-bc-alm-local-form]");
      const option = select.options[select.selectedIndex];
      const quantity = form && form.querySelector("[data-bc-alm-local-quantity]");
      if (quantity) {
        const available = Number(option && option.dataset.stock);
        if (Number.isFinite(available) && available > 0) quantity.max = String(available);
        else quantity.removeAttribute("max");
      }
      bcAlmacenCasaUpdateTotal(form);
    });
    equipoPanel.addEventListener("input", function (event) {
      const input = event.target;
      if (!input || !input.closest("[data-bc-alm-local-form]")) return;
      if (input.matches("[data-bc-alm-local-quantity],[data-bc-alm-local-price]")) {
        bcAlmacenCasaUpdateTotal(input.closest("[data-bc-alm-local-form]"));
      }
    });
  }
  const stockList = document.getElementById("lista-stock");
  if (stockList && !stockList.dataset.bcCategoryBound) {
    stockList.dataset.bcCategoryBound = "1";
    stockList.addEventListener("change", function (event) {
      const filter = event.target && event.target.closest ? event.target.closest("[data-bc-alm-category-filter]") : null;
      if (!filter) return;
      aplicarPaginacionStockAlmacen(stockList, 0);
    });
    stockList.addEventListener("click", function (event) {
      const listButton = event.target && event.target.closest ? event.target.closest("[data-bc-alm-stock-baja-lista]") : null;
      if (listButton) {
        event.preventDefault();
        if (listButton.disabled) return;
        const warehouseId = String(listButton.dataset.bcAlmStockBajaLista || '');
        if (typeof window.abrirBajasMultiple !== 'function') {
          if (typeof setMsg === 'function') setMsg("msg-almacenes", "El formulario de bajas en lista todav\u00eda est\u00e1 cargando. Vuelve a pulsar el bot\u00f3n en unos segundos.", false);
          return;
        }
        listButton.disabled = true;
        Promise.resolve(window.abrirBajasMultiple({ almacenId: warehouseId }))
          .then(function (opened) {
            if (!opened && typeof setMsg === 'function') setMsg("msg-almacenes", "No se pudo abrir la lista de bajas. Revisa tu permiso y vuelve a intentarlo.", false);
          })
          .catch(function (error) {
            if (typeof setMsg === 'function') setMsg("msg-almacenes", "No se pudo abrir la lista de bajas: " + String(error && (error.message || error) || "error desconocido"), false);
          })
          .finally(function () { if (listButton.isConnected) listButton.disabled = false; });
        return;
      }
      const button = event.target && event.target.closest ? event.target.closest("[data-bc-alm-stock-page]") : null;
      if (!button || button.disabled) return;
      const current = Number(stockList.dataset.pageIndex || 0);
      aplicarPaginacionStockAlmacen(stockList, current + (button.dataset.bcAlmStockPage === "next" ? 1 : -1));
    });
  }
});

async function editarAlmacen(almacen_id, cambios) {
  const payload = Object.assign({ p_almacen_id: almacen_id }, cambios || {});
  if (payload.p_tipo != null && payload.p_tipo !== "") {
    payload.p_tipo = tipoAlmacenUiARpc(payload.p_tipo);
  }
  const resultado = await ejecutarOperacion("almacen_actualizar", payload);
  if (resultado.ok && !resultado.offline) {
    await refrescarAlmacenes();
    await cargarStockAlmacenes(true);
  }
  return resultado;
}

async function activarDesactivarAlmacen(almacen_id, activo) {
  const resultado = await ejecutarOperacion("almacen_estado", {
    p_almacen_id: almacen_id,
    p_activo: !!activo,
  });
  if (resultado.ok && !resultado.offline) {
    await refrescarAlmacenes();
    await cargarStockAlmacenes(true);
  }
  return resultado;
}


// Actualiza el panel de almacenes cuando otra pestaña de la misma PWA confirma
// una operación de inventario. La navegación conserva su refresco habitual.
if (!window.__BC_ALMACENES_DATA_EVENTS__) {
  window.__BC_ALMACENES_DATA_EVENTS__ = true;
  let warehouseRefreshTimer = null;
  window.addEventListener("bc:data-changed", function (event) {
    const detail = event.detail || {};
    if (detail.offline) return;
    if (!detail.remote && ['almacen', 'almacen_actualizar', 'almacen_estado'].includes(detail.operation)) return;
    const domains = detail.domains || [];
    if (!domains.includes("warehouses") && !domains.includes("stock")) return;
    const tab = document.getElementById("tab-almacenes");
    if (!tab || !tab.classList.contains("visible")) return;
    clearTimeout(warehouseRefreshTimer);
    warehouseRefreshTimer = setTimeout(async function () {
      try {
        if (domains.includes("warehouses") && typeof refrescarAlmacenes === "function") await refrescarAlmacenes();
        if (typeof cargarStockAlmacenes === "function") await cargarStockAlmacenes(true);
      } catch (error) {
        console.warn("[BattleCruiser] No se pudo actualizar el panel de almacenes tras un cambio:", error);
      }
    }, 160);
  });
}
