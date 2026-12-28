// ==== Battlecruiser · js/offline.js ====
// Capa offline: IndexedDB (cache de lecturas + cola de operaciones pendientes), ejecutarOperacion, sincronizarCola, panel de pendientes, detección de conectividad real e indicador de conexión.
// (Módulo extraído de app.js — Misión de modularización. Mismo scope global, se carga como <script> clásico.)

// pero sin salida real (portal cautivo, router sin Internet, etc.).
const IDB_NAME = "battlecruiser-cache";
const IDB_VERSION = 3;
const IDB_STORE = "lecturas";
const IDB_OPS_STORE = "operaciones_pendientes";

const IDB_OPS_IDX_USUARIO = "usuario_id";

let _idbConexion = null;

function idbAbrir() {
  if (_idbConexion) return _idbConexion;
  _idbConexion = new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) { reject(new Error("IndexedDB no disponible en este navegador")); return; }
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: "clave" });
      }
      // El object store de la cola offline puede ya existir (migración
      let opsStore;
      if (!db.objectStoreNames.contains(IDB_OPS_STORE)) {
        // Instalación nueva (o base que todavía no tenía la cola): se crea
        opsStore = db.createObjectStore(IDB_OPS_STORE, { keyPath: "id" });
        opsStore.createIndex("estado", "estado", { unique: false });
        opsStore.createIndex("creado_en", "creado_en", { unique: false });
      } else {
        // Migración v2 -> v3: el store ya existe. Se recupera su handle
        opsStore = req.transaction.objectStore(IDB_OPS_STORE);
      }
      if (!opsStore.indexNames.contains(IDB_OPS_IDX_USUARIO)) {
        opsStore.createIndex(IDB_OPS_IDX_USUARIO, IDB_OPS_IDX_USUARIO, { unique: false });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // Si otra pestaña/ventana necesita subir la versión de la base, esta
      db.onversionchange = () => {
        db.close();
        _idbConexion = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      _idbConexion = null; // no cachear un intento fallido: reintentar la próxima vez
      reject(req.error);
    };
  });
  return _idbConexion;
}

function claveCacheUsuario(clave) {
  const uid = usuarioIdParaCola();
  return uid ? uid + "::" + clave : clave;
}

async function idbGet(clave) {
  const claveUsuario = claveCacheUsuario(clave);
  try {
    const db = await idbAbrir();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(claveUsuario);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  } catch (e) {
    console.warn("[Battlecruiser] No se pudo leer de IndexedDB ('" + clave + "'):", e);
    return null;
  }
}

async function idbSet(clave, datos) {
  const claveUsuario = claveCacheUsuario(clave);
  try {
    const db = await idbAbrir();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.objectStore(IDB_STORE).put({ clave: claveUsuario, datos, actualizado: new Date().toISOString() });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch (e) {
    console.warn("[BattleCruiser] No se pudo guardar en IndexedDB ('" + clave + "'):", e);
    return false;
  }
}

const BC_TRANSFER_SYNC_SUCCESS_PREFIX = "__bc_transfer_sync_success_v1::";
const BC_TRANSFER_SYNC_SUCCESS_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

// Store a small, user-scoped proof only after the transfer RPC succeeds.
// A missing queue row alone is not proof: users can manually delete failed rows.
async function bcLeerConfirmacionTransferenciaSincronizada(operationId) {
  const owner = usuarioIdParaCola();
  if (!owner || !operationId) return null;
  const record = await idbGet(BC_TRANSFER_SYNC_SUCCESS_PREFIX + String(operationId));
  if (usuarioIdParaCola() !== owner) return null;
  const marker = record && record.datos;
  if (!marker || marker.usuario_id !== owner || marker.operacion_id !== String(operationId)) return null;
  const syncedAt = Date.parse(marker.sincronizada_en || "");
  if (!Number.isFinite(syncedAt) || Date.now() - syncedAt > BC_TRANSFER_SYNC_SUCCESS_MAX_AGE_MS) return null;
  return marker;
}

async function bcRegistrarConfirmacionTransferenciaSincronizada(operation, responseData) {
  const owner = usuarioIdParaCola();
  if (!owner || !operation || operation.tipo !== "transferencia" ||
      operation.usuario_id !== owner || !operation.id) return false;
  const remoteId = typeof responseData === "string"
    ? responseData
    : String(responseData && responseData.id || "");
  const marker = {
    usuario_id: owner,
    operacion_id: String(operation.id),
    remote_id: remoteId,
    sincronizada_en: new Date().toISOString()
  };
  await idbSet(BC_TRANSFER_SYNC_SUCCESS_PREFIX + String(operation.id), marker);
  if (usuarioIdParaCola() !== owner) return false;
  const saved = await bcLeerConfirmacionTransferenciaSincronizada(operation.id);
  return !!(saved && saved.usuario_id === owner && saved.operacion_id === String(operation.id));
}
window.bcLeerConfirmacionTransferenciaSincronizada = bcLeerConfirmacionTransferenciaSincronizada;

// User-scoped RPC snapshots reuse the existing IndexedDB "lecturas" store.
// No second database/cache or credential storage is introduced.
const BC_RPC_SNAPSHOT_PREFIX = "__bc_rpc_snapshot_v1::";
window.bcOfflineRememberRpcSnapshot = async function(name, params, data) {
  if (!name) return false;
  try {
    const key = BC_RPC_SNAPSHOT_PREFIX + String(name) + "::" + JSON.stringify(params || {});
    await idbSet(key, { data: data, savedAt: new Date().toISOString() });
    return true;
  } catch (error) {
    console.warn("[BattleCruiser] No se pudo guardar la lectura offline:", name, error);
    return false;
  }
};
window.bcOfflineReadRpcSnapshot = async function(name, params) {
  if (!name) return null;
  try {
    const key = BC_RPC_SNAPSHOT_PREFIX + String(name) + "::" + JSON.stringify(params || {});
    const record = await idbGet(key);
    const snapshot = record && record.datos;
    return snapshot && Object.prototype.hasOwnProperty.call(snapshot, "data")
      ? { found: true, data: snapshot.data, savedAt: snapshot.savedAt || record.actualizado || null }
      : null;
  } catch (error) {
    console.warn("[BattleCruiser] No se pudo recuperar la lectura offline:", name, error);
    return null;
  }
};

const _estadoCacheClaves = {};

// Claves que este dispositivo cachea para lectura offline (Etapa A). Se usa
// para el tooltip de "última actualización" del indicador — "asociaciones:*"
// queda afuera porque son dinámicas por producto, no una lista fija.
const CLAVES_CACHE_PRINCIPALES = ["productos", "categorias", "unidades", "almacenes", "stock", "presentaciones"];

function esRpcFaltante(error) {
  const msg = String((error && (error.message || error.code)) || error || "");
  return msg.includes("Could not find") || msg.includes("42883");
}

function esErrorDeRed(error) {
  const msg = ((error && error.message) || "").toLowerCase();
  return !navigator.onLine
    || msg.includes("failed to fetch")
    || msg.includes("fetch failed")
    || msg.includes("networkerror")
    || msg.includes("network request failed")
    || msg.includes("load failed")
    || msg.includes("timeout")
    || msg.includes("err_internet_disconnected")
    || msg.includes("err_network");
}

let _conectividadReal = null; // null = todavía no se resolvió ninguna consulta real esta sesión

function marcarConectividadReal(estado) {
  // Any observed failure schedules queue recovery after the next confirmed backend response.
  if (estado !== "online") {
    window.__BC_BACKEND_RECOVERY_PENDING__ = true;
    if (estado === "offline") window.__BC_BACKEND_FULL_RECOVERY_PENDING__ = true;
  }
  if (_conectividadReal === estado) return;
  _conectividadReal = estado;
  actualizarIndicadorConexion();
}

// Diferencia entre:
function estaRealmenteDesconectado() {
  // Si el dispositivo no tiene conexión, estamos offline
  if (!navigator.onLine) return true;
  // Si el dispositivo tiene conexión pero el backend es inaccesible, estamos "offline" desde el punto de vista de la app
  if (_conectividadReal === "offline") return true;
  // Si el dispositivo tiene conexión y el backend respondió al menos una vez, estamos online
  if (_conectividadReal === "online") return false;
  // Estado incierto: no se ha resuelto ninguna consulta real aún, pero el dispositivo tiene conexión
  // En este caso, no consideramos que estamos desconectados (para no mostrar "Sin conexión" prematuramente)
  return false;
}

// Devuelve true si el dispositivo tiene conexión pero el backend es inaccesible
function estaBackendInaccesible() {
  return navigator.onLine && _conectividadReal === "offline";
}

// Devuelve true si el dispositivo no tiene conexión
function estaDispositivoOffline() {
  return !navigator.onLine;
}

let loadingCount = 0;

// Loading owner único. El contador queda expuesto solo para el watchdog de compatibilidad.
window.__bcLoadingCount = function () {
  return loadingCount;
};

function showLoading() {
  loadingCount++;
  if (loadingCount === 1) {
    let overlay = document.getElementById("global-loading-overlay");
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = "global-loading-overlay";
      overlay.className = "loading-overlay";
      overlay.innerHTML = "<div class=\"spinner\"></div>";
      document.body.appendChild(overlay);
    }
    overlay.style.display = "flex";
    overlay.classList.add("visible");
  }
}

function hideLoading() {
  loadingCount = Math.max(0, loadingCount - 1);
  if (loadingCount === 0) {
    const overlay = document.getElementById("global-loading-overlay");
    if (overlay) {
      overlay.classList.remove("visible");
      overlay.style.display = "none";
    }
  }
}

// Misión 4.4: fuerza cierre del overlay global (loadingCount desbalanceado).
function resetLoadingOverlay() {
  loadingCount = 0;
  const overlay = document.getElementById("global-loading-overlay");
  if (overlay) {
    overlay.classList.remove("visible");
    overlay.style.display = "none";
  }
}

// Ejecuta fn async con overlay; garantiza hide aunque falle.
async function withLoading(fn) {
  showLoading();
  try {
    return await fn();
  } finally {
    hideLoading();
  }
}

// Sondeo real al backend (no basta navigator.onLine).
async function sondearBackend() {
  if (!navigator.onLine) {
    marcarConectividadReal("offline");
    return false;
  }
  try {
    const { error } = await client.auth.getUser();
    if (error && esErrorDeRed(error)) {
      marcarConectividadReal("offline");
      return false;
    }
    marcarConectividadReal("online");
    return true;
  } catch (e) {
    if (esErrorDeRed(e)) {
      marcarConectividadReal("offline");
      return false;
    }
    marcarConectividadReal("online");
    return true;
  }
}

// ---- Caché local de lectura (IndexedDB) — estado offline/online
async function leerDeCache(clave) {
  const cache = await idbGet(clave);
  if (!cache) {
    _estadoCacheClaves[clave] = "sin-cache";
    actualizarIndicadorConexion();
    return [];
  }
  const datos = cache.datos || [];
  _estadoCacheClaves[clave] = datos.length > 0 ? "cache-con-datos" : "cache-vacia";
  actualizarIndicadorConexion();
  return datos;
}

// Mensaje de "lista vacía" que distingue el caso (a) de arriba del caso de
function mensajeListaVacia(clave, mensajeBase) {
  if (_estadoCacheClaves[clave] === "sin-cache") {
    return "Sin conexión y todavía no se guardó nada de esto en este dispositivo. Abrí esta pantalla una vez con Internet y va a quedar disponible sin conexión la próxima vez.";
  }
  return mensajeBase;
}

// Envuelve una consulta a Supabase con caché local de solo lectura:
async function withCache(clave, consultaFn) {
  if (!navigator.onLine) {
    marcarConectividadReal("offline");
    return leerDeCache(clave);
  }

  try {
    const { data, error } = await consultaFn();
    if (error) {
      if (esErrorDeRed(error)) {
        marcarConectividadReal("offline");
        return leerDeCache(clave);
      }
      console.error("[Battlecruiser] Error cargando '" + clave + "':", error);
      // Llegó una respuesta real del servidor (aunque sea un error de
      // negocio, ej. un permiso denegado): eso confirma que la conexión
      // funciona de verdad, más allá de lo que diga navigator.onLine.
      marcarConectividadReal("online");
      // No es un problema de conexión: se trata como respuesta real del
      // servidor, no como estado de caché offline.
      _estadoCacheClaves[clave] = "servidor";
      actualizarIndicadorConexion();
      return [];
    }
    marcarConectividadReal("online");
    _estadoCacheClaves[clave] = "servidor";
    await idbSet(clave, data || []);
    actualizarIndicadorConexion();
    return data || [];
  } catch (e) {
    // Algunos errores de red (ej. el fetch subyacente rechazado por el
    // Service Worker) pueden llegar como excepción en vez de {error}.
    marcarConectividadReal("offline");
    return leerDeCache(clave);
  }
}

// IndexedDB — eso lo hace guardarOperacionPendiente). "tipo" identifica qué
function crearOperacionPendiente(tipo, payload, idempotencyKeyExistente) {
  const ahora = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    tipo,
    payload,
    usuario_id: _usuarioActualId,
    creado_en: ahora,
    actualizado_en: ahora,
    estado: "PENDIENTE",
    intentos: 0,
    ultimo_intento: null,
    ultimo_error: null,
    idempotency_key: idempotencyKeyExistente || crypto.randomUUID(),
  };
}

// Guarda (crea o reemplaza) una operación completa en la cola. No bloquea
async function guardarOperacionPendiente(operacion) {
  return bcGuardarOperacionDeUsuario(operacion, usuarioIdParaCola(), false);
}

// A request already sent under an account may be ambiguous after a network
// failure. Preserve that original account's pending operation, never the next
// account's. Ordinary UI writes require the active account.
async function bcGuardarOperacionDeUsuario(operacion, owner, preservar) {
  if (!operacion || !owner || operacion.usuario_id !== owner ||
      (!preservar && usuarioIdParaCola() !== owner)) {
    console.warn("[BattleCruiser] No se guarda una operacion sin propietario valido.");
    return null;
  }
  try {
    const db = await idbAbrir();
    if (!preservar && usuarioIdParaCola() !== owner) return null;
    const stored = await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_OPS_STORE, "readwrite");
      // New operations have unique IDs; do not overwrite another existing row.
      tx.objectStore(IDB_OPS_STORE).add(operacion);
      tx.oncomplete = () => resolve(true);
      tx.onabort = () => reject(tx.error || new Error("Queue transaction aborted"));
      tx.onerror = () => reject(tx.error);
    });
    if (stored && usuarioIdParaCola() === owner) actualizarContadorColaPendiente();
    return stored ? operacion : null;
  } catch (e) {
    console.error("[BattleCruiser] No se pudo guardar la operacion pendiente:", e);
    return null;
  }
}

function usuarioIdParaCola() {
  return _usuarioActualId;
}

// Trae una operación puntual por su id, o null si no existe / si falló la
// lectura (mismo criterio que idbGet: no lanzar, avisar y devolver vacío).
async function obtenerOperacionPendiente(id) {
  const owner = usuarioIdParaCola();
  if (!owner || !id) return null;
  try {
    const db = await idbAbrir();
    if (usuarioIdParaCola() !== owner) return null;
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_OPS_STORE, "readonly");
      const req = tx.objectStore(IDB_OPS_STORE).get(id);
      req.onsuccess = () => {
        const op = req.result;
        resolve(usuarioIdParaCola() === owner && op && op.usuario_id === owner ? op : null);
      };
      req.onerror = () => reject(req.error);
    });
  } catch (e) {
    console.error("[BattleCruiser] No se pudo leer la operacion pendiente:", e);
    return null;
  }
}

// Read the exact queue row. An absent row is ambiguous because a user can
// manually remove failed work; only an explicit success marker proves sync.
async function bcConsultarEstadoOperacionPendiente(id) {
  const owner = usuarioIdParaCola();
  if (!owner || !id) return null;
  try {
    const db = await idbAbrir();
    if (usuarioIdParaCola() !== owner) return null;
    const op = await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_OPS_STORE, "readonly");
      const req = tx.objectStore(IDB_OPS_STORE).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error || new Error("Queue status read failed"));
      tx.onabort = () => reject(tx.error || new Error("Queue status transaction aborted"));
    });
    if (usuarioIdParaCola() !== owner) return null;
    if (op) {
      if (op.usuario_id !== owner) return null;
      return { found: true, estado: String(op.estado || "") };
    }
    const proof = await bcLeerConfirmacionTransferenciaSincronizada(id);
    if (usuarioIdParaCola() !== owner || !proof) return null;
    return { found: true, estado: "SINCRONIZADA", sincronizada_en: proof.sincronizada_en };
  } catch (error) {
    console.warn("[BattleCruiser] No se pudo confirmar el estado final de la operación:", id, error);
    return null;
  }
}
window.bcConsultarEstadoOperacionPendiente = bcConsultarEstadoOperacionPendiente;

// Trae TODAS las operaciones guardadas, ordenadas de la más antigua a la
async function obtenerTodasLasOperaciones() {
  const uid = usuarioIdParaCola();
  if (!uid) return [];
  try {
    const db = await idbAbrir();
    const datos = await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_OPS_STORE, "readonly");
      const req = tx.objectStore(IDB_OPS_STORE).index(IDB_OPS_IDX_USUARIO).getAll(uid);
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    return datos.sort((a, b) => (a.creado_en < b.creado_en ? -1 : a.creado_en > b.creado_en ? 1 : 0));
  } catch (e) {
    console.error("[Battlecruiser] No se pudieron leer las operaciones pendientes:", e);
    return [];
  }
}

// Trae solo las operaciones en un estado dado (ej. "PENDIENTE"), también en
// orden FIFO. Usa el índice "estado" del store en vez de traer todo y
// filtrar en JS.
async function obtenerOperacionesPorEstado(estado) {
  const uid = usuarioIdParaCola();
  if (!uid) return [];
  try {
    const db = await idbAbrir();
    const datos = await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_OPS_STORE, "readonly");
      // El índice compuesto no existe; se filtra por estado y luego por
      // usuario en memoria (el subconjunto por estado suele ser chico).
      const req = tx.objectStore(IDB_OPS_STORE).index("estado").getAll(estado);
      req.onsuccess = () => resolve((req.result || []).filter((op) => op.usuario_id === uid));
      req.onerror = () => reject(req.error);
    });
    return datos.sort((a, b) => (a.creado_en < b.creado_en ? -1 : a.creado_en > b.creado_en ? 1 : 0));
  } catch (e) {
    console.error("[Battlecruiser] No se pudieron leer las operaciones en estado '" + estado + "':", e);
    return [];
  }
}

// Actualiza una operación existente (ej. cambiar estado, sumar un intento,
async function actualizarOperacionPendiente(id, cambios) {
  const owner = usuarioIdParaCola();
  return bcMutarOperacionDeUsuario(id, owner, cambios, false, false);
}

// Only the synchronizer uses captured-owner recovery after an account change.
// UI calls bind to the active account, with owner check and mutation in one
// IndexedDB transaction; IDs, owner, original payload and idempotency never change.
async function bcMutarOperacionDeUsuario(id, owner, cambios, eliminar, recuperar) {
  if (!id || !owner) return eliminar ? false : null;
  try {
    const db = await idbAbrir();
    if (!recuperar && usuarioIdParaCola() !== owner) return eliminar ? false : null;
    const result = await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_OPS_STORE, "readwrite");
      const store = tx.objectStore(IDB_OPS_STORE);
      let outcome = eliminar ? false : null;
      const req = store.get(id);
      req.onsuccess = () => {
        const existente = req.result;
        if (!existente || existente.usuario_id !== owner || (!recuperar && usuarioIdParaCola() !== owner)) return;
        if (eliminar) {
          store.delete(id);
          outcome = true;
        } else {
          const actualizada = Object.assign({}, existente, cambios, {
            id: existente.id,
            usuario_id: existente.usuario_id,
            tipo: existente.tipo,
            payload: existente.payload,
            ui_summary: existente.ui_summary,
            idempotency_key: existente.idempotency_key,
            creado_en: existente.creado_en,
            actualizado_en: new Date().toISOString(),
          });
          store.put(actualizada);
          outcome = actualizada;
        }
      };
      tx.oncomplete = () => resolve(outcome);
      tx.onabort = () => reject(tx.error || new Error("Queue transaction aborted"));
      tx.onerror = () => reject(tx.error);
    });
    if (result) actualizarContadorColaPendiente();
    return result;
  } catch (e) {
    console.error("[BattleCruiser] No se pudo modificar la operacion pendiente:", e);
    return eliminar ? false : null;
  }
}

async function eliminarOperacionPendiente(id) {
  return bcMutarOperacionDeUsuario(id, usuarioIdParaCola(), null, true, false);
}

let _contadorColaRequestSeq = 0;

// El contador es una proyección UI, no una fuente de verdad. Varias escrituras
// fire-and-forget pueden disparar lecturas en paralelo; una respuesta antigua
// no puede sobrescribir el badge de otra sesión ni un recuento más reciente.
async function actualizarContadorColaPendiente() {
  const el = document.getElementById("cola-pendientes-badge");
  if (!el) return;
  const uid = usuarioIdParaCola();
  const requestSeq = ++_contadorColaRequestSeq;
  if (!uid) {
    el.classList.add("hidden");
    el.textContent = "";
    el.classList.remove("atencion");
    return;
  }
  try {
    const db = await idbAbrir();
    // Otro login/logout o una actualización más reciente puede haber ocurrido
    // mientras IndexedDB abría la conexión.
    if (usuarioIdParaCola() !== uid || requestSeq !== _contadorColaRequestSeq) return;

    const { pendientes, atencion } = await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_OPS_STORE, "readonly");
      // No hay índice compuesto [usuario_id, estado]: se trae por usuario_id
      // y se cuenta por estado en memoria (subconjunto pequeño por usuario).
      const req = tx.objectStore(IDB_OPS_STORE).index(IDB_OPS_IDX_USUARIO).getAll(uid);
      req.onsuccess = () => {
        const ops = req.result || [];
        const pendientes = ops.filter((o) => o.estado === "PENDIENTE" || o.estado === "SINCRONIZANDO").length;
        const atencion = ops.filter((o) => o.estado === "REQUIERE_ATENCION").length;
        resolve({ pendientes, atencion });
      };
      tx.onerror = () => reject(tx.error);
    });

    // Do not let an old read finish late and repaint another user's badge or
    // overwrite a newer count for the same user.
    if (usuarioIdParaCola() !== uid || requestSeq !== _contadorColaRequestSeq) return;

    if (pendientes === 0 && atencion === 0) {
      el.classList.add("hidden");
      el.classList.remove("atencion");
      el.textContent = "";
      const tab=document.getElementById("tab-pendientes");
      if(tab?.classList.contains("visible")) refrescarPanelPendientes();
      return;
    }
    const partes = [];
    if (pendientes > 0) {
      partes.push("🔄 " + pendientes + (pendientes === 1 ? " pendiente" : " pendientes"));
    }
    if (atencion > 0) {
      partes.push("⚠ " + atencion + (atencion === 1 ? " requiere atención" : " requieren atención"));
    }
    el.textContent = partes.join(" · ");
    el.classList.toggle("atencion", atencion > 0);
    el.classList.remove("hidden");
    var tabPendientes = document.getElementById("tab-pendientes");
    if (tabPendientes && tabPendientes.classList.contains("visible")) {
      refrescarPanelPendientes();
    }
  } catch (e) {
    console.warn("[Battlecruiser] No se pudo actualizar el contador de la cola pendiente:", e);
  }
}

// para la proyección de stock y excluye REQUIERE_ATENCION a propósito).
const ETIQUETA_TIPO_OP = {
  compra: "Compra",
  compra_multiple: "Compra múltiple",
  venta: "Venta",
  venta_jornada: "Venta de Jornada",
  venta_local_almacen: "Venta local de Almacén Casa",
  transferencia: "Transferencia",
  gasto_jornada: "Gasto de Jornada",
  reinversion_jornada: "Reinversión de Jornada",
  baja_jornada: "Baja de Jornada",
  ajuste_jornada: "Merma de Jornada",
  vale: "Vale de salida",
  producto: "Creación de producto",
  producto_actualizar: "Edición de producto",
  producto_estado: "Cambio de estado de producto",
  turno: "Apertura de turno",
  turno_cerrar: "Cierre de turno",
  cuadre: "Cuadre",
  cuadre_revisar: "Revisión de cuadre",
  responsabilidad: "Responsabilidad",
  responsabilidad_actualizar: "Actualización de responsabilidad",
  incidencia: "Incidencia",
  incidencia_resolver: "Resolución de incidencia",
  mensaje: "Mensaje",
  conversacion: "Conversación",
  almacen: "Creación de almacén",
  almacen_actualizar: "Edición de almacén",
  almacen_estado: "Cambio de estado de almacén",
};

// Resumen legible de una operación, armado a partir de su payload (los
function resumenOperacionPendiente(op) {
  const p = (op && op.payload) || {};
  switch (op && op.tipo) {
    case "compra":
    case "compra_multiple": {
      if (op.tipo === "compra_multiple") {
        const lines = Array.isArray(p.p_lineas) ? p.p_lineas : [];
        return "Entrada de stock · " + lines.length + " producto(s)";
      }
      const cant = p.p_presentacion_id
        ? (Number(p.p_cantidad_presentacion) || 0) + " presentación(es)"
        : (Number(p.p_cantidad) || 0) + " unidades";
      const costo = Number(p.p_costo_unitario);
      return "Entrada de stock · " + cant + (Number.isFinite(costo) ? " · $" + money(costo) + " c/u" : "");
    }
    case "venta_jornada":
    case "venta": {
      const lineas = Array.isArray(p.p_lineas) ? p.p_lineas : [];
      const totalUnidades = lineas.reduce((s, l) => s + (Number(l.cantidad) || 0), 0);
      return lineas.length + " línea(s) · " + totalUnidades + " unidades";
    }
    case "transferencia": {
      const lineas = Array.isArray(p.p_lineas) ? p.p_lineas : [];
      const totalUnidades = lineas.reduce((s, l) => s + (Number(l.cantidad) || 0), 0);
      return lineas.length + " línea(s) · " + totalUnidades + " unidades";
    }
    case "gasto_jornada":
      return (p.p_concepto || "Gasto") + " · " + (Number(p.p_monto) || 0).toFixed(2);
    case "reinversion_jornada":
      return (Array.isArray(p.p_lineas) ? p.p_lineas.length : 0) + " línea(s) · reinversión pendiente";
    case "baja_jornada":
      return (Array.isArray(p.p_lineas) ? p.p_lineas.length : 0) + " producto(s) · baja pendiente";
    case "ajuste_jornada":
      return (p.p_tipo || "merma") + " · " + (Number(p.p_cantidad) || 0) + " unidades";
    case "vale": {
      return (p.p_tipo || "vale") + " · " + (Number(p.p_cantidad) || 0) + " unidades";
    }
    case "venta_local_almacen":
      return "Venta local · " + (Number(p.p_cantidad) || 0) + " unidades";
    case "producto": {
      return "Nuevo producto" + (p.p_nombre ? ": " + p.p_nombre : "");
    }
    default:
      return op && op.tipo ? op.tipo : "Operación";
  }
}

// Una sola transacción IndexedDB, tres getAll indexados (los únicos estados
async function obtenerOperacionesVisiblesPanel(strict = false) {
  const uid = usuarioIdParaCola();
  if (!uid) return [];
  try {
    const db = await idbAbrir();
    const combinadas = await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_OPS_STORE, "readonly");
      const idx = tx.objectStore(IDB_OPS_STORE).index("estado");
      const reqPendiente = idx.getAll("PENDIENTE");
      const reqSincronizando = idx.getAll("SINCRONIZANDO");
      const reqAtencion = idx.getAll("REQUIERE_ATENCION");
      tx.oncomplete = () => {
        // Filtrar por usuario en memoria (subconjunto por estado es chico).
        const todas = (reqPendiente.result || [])
          .concat(reqSincronizando.result || [])
          .concat(reqAtencion.result || []);
        resolve(todas.filter((op) => op.usuario_id === uid));
      };
      tx.onerror = () => reject(tx.error);
    });
    return combinadas.sort((a, b) => (a.creado_en < b.creado_en ? -1 : a.creado_en > b.creado_en ? 1 : 0));
  } catch (e) {
    console.error("[Battlecruiser] No se pudieron leer las operaciones visibles del panel:", e);
    if (strict) throw e;
    return [];
  }
}

// Texto corto para el estado (coincide con los estados reales de la cola).
function etiquetaEstadoPanel(estado) {
  switch (estado) {
    case "PENDIENTE": return "🟡 Pendiente de sincronización";
    case "SINCRONIZANDO": return "🔄 Sincronizando…";
    case "REQUIERE_ATENCION": return "🔴 Requiere atención";
    default: return estado || "?";
  }
}

// Receipt display metadata is local-only: the RPC payload and idempotency key
// remain unchanged. Resolve legacy rows by authorized catalog names, never IDs.
function bcPendingName(value, fallback) {
  const s = typeof value === "string" ? value.trim().slice(0,250) : "";
  return s && !/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(s) ? s : fallback;
}
function bcPendingCatalogName(key,id,fallback) {
  const list = typeof _cache !== "undefined" && Array.isArray(_cache[key]) ? _cache[key] : [];
  const row = list.find(x => String(x.id) === String(id));
  return bcPendingName(row?.nombre,fallback);
}
function bcTransferDisplay(op) {
  const p = op.payload || {}, meta = op.ui_summary || {};
  return {
    fecha: op.creado_en,
    origen: bcPendingName(meta.origen,bcPendingCatalogName("almacenes",p.p_origen_id,"Almacén no identificado")),
    almacen: bcPendingName(meta.destino,bcPendingCatalogName("almacenes",p.p_destino_id,"Almacén no identificado")),
    recibe: p.p_recibido_por ? bcPendingName(meta.recibe,"Receptor no disponible en la copia local") : "Sin asignar",
    lineas: (Array.isArray(p.p_lineas) ? p.p_lineas : []).map((l,i) => ({
      nombre: bcPendingName(meta.productos?.[i],bcPendingCatalogName("productos",l.producto_id,"Producto no identificado")),
      cantidad: Number(l.cantidad) || 0
    }))
  };
}
async function bcPendingHydrateReceivers(ops,owner) {
  if(!owner||usuarioIdParaCola()!==owner||!ops.some(op=>op.tipo==="transferencia"&&op.payload?.p_recibido_por&&!op.ui_summary?.recibe))return ops;
  let saved;try{saved=await window.bcOfflineReadRpcSnapshot?.("listar_receptores_transferencia",{});}catch(_){return ops;}
  if(usuarioIdParaCola()!==owner||!saved?.found||!Array.isArray(saved.data))return ops;
  return ops.map(op=>{
    if(op.tipo!=="transferencia"||op.ui_summary?.recibe||!op.payload?.p_recibido_por)return op;
    const person=saved.data.find(u=>String(u.id)===String(op.payload.p_recibido_por));
    return person?.nombre?Object.assign({},op,{ui_summary:Object.assign({},op.ui_summary,{recibe:person.nombre})}):op;
  });
}
function bcTransferReceiptText(data, pending) {
  const fecha = new Date(data.fecha);
  const dia = Number.isFinite(fecha.getTime()) ? fecha.toLocaleDateString("es-ES",{day:"numeric",month:"long"}) : "Fecha no disponible";
  const hora = Number.isFinite(fecha.getTime()) ? fecha.toLocaleTimeString("es-ES",{hour:"2-digit",minute:"2-digit"}) : "";
  const recibe = bcPendingName(data.recibe,"Sin asignar").replace(/^@+/,"");
  const qty = n => new Intl.NumberFormat("es-ES",{maximumFractionDigits:3}).format(Number(n)||0);
  const salePrice = value => {
    if (value == null || value === "" || !Number.isFinite(Number(value))) return "Precio de venta: no configurado";
    return "Precio de venta: " + new Intl.NumberFormat("es-ES",{minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(value)) + " CUP";
  };
  return [
    "📜 Entradas · " + bcPendingName(data.almacen,"Almacén no identificado") + " 📜",
    "Fecha: *" + dia + (hora ? " · "+hora : "") + "*",
    "Recibe: *@⁨" + recibe + "⁩*",
    ...(pending ? ["🟡 Pendiente de sincronización con BattleCruiser"] : []),
    "",
    ...(Array.isArray(data.lineas)?data.lineas:[]).map(item=>"- "+qty(item.cantidad)+" "+bcPendingName(item.nombre,"Producto no identificado")+" · "+salePrice(item.precio_venta))
  ].join("\n");
}
function bcTransferWhatsAppUrl(text) {
  // A real anchor click lets the permanent Android WebView dispatch ACTION_VIEW
  // with hasGesture=true, without requiring a network redirect to wa.me.
  return (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent||"") ? "whatsapp://send?text=" : "https://web.whatsapp.com/send?text=") + encodeURIComponent(text);
}
function bcRenderTransferShare(host,text,buttonId) {
  if(!host || !text) return;
  host.replaceChildren();
  const link=document.createElement("a");
  link.className="bc-pending-share mov-transfer-share-btn";
  if(buttonId) link.id=buttonId;
  link.href=bcTransferWhatsAppUrl(text);
  if(!/Android|iPhone|iPad|iPod/i.test(navigator.userAgent||"")) {link.target="_blank";link.rel="noopener noreferrer";}
  link.textContent="Compartir por WhatsApp";
  const copy=document.createElement("button");copy.type="button";copy.className="bc-pending-copy";copy.textContent="Copiar mensaje";
  const status=document.createElement("small");status.className="bc-pending-copy-status";status.setAttribute("role","status");
  copy.addEventListener("click",async()=>{
    try {
      if(navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else {
        const area=document.createElement("textarea");area.value=text;area.style.position="fixed";area.style.opacity="0";host.appendChild(area);area.select();
        let copied=false;try{copied=document.execCommand("copy");}finally{area.remove();}
        if(!copied)throw new Error("clipboard unavailable");
      }
      status.textContent="Mensaje copiado.";
    }catch(_){status.textContent="Selecciona y copia el mensaje.";const area=document.createElement("textarea");area.readOnly=true;area.value=text;host.appendChild(area);area.select();}
  });
  host.append(link,copy,status);
}
function bcPendingErrorText(op) {
  if(op.estado!=="REQUIERE_ATENCION")return "";
  const raw=String(op.ultimo_error||"").toLowerCase();
  if(/permiso|permission|denied|42501|autoriz/.test(raw))return "El servidor no autorizó la operación. Revisa tus permisos.";
  if(/stock|existencia|insuficiente/.test(raw))return "Stock insuficiente en el almacén de origen. Comprueba las existencias confirmadas antes de reintentar.";
  if(/receptor|recibido|usuario inactivo/.test(raw))return "Revisa la persona que recibe y su estado.";
  return "No se pudo confirmar la operación. Revísala antes de reintentar.";
}
let _pendientesPanelSeq = 0;
let _pendienteDetalleId = null;
let _pendienteDetalleOwner = null;

function renderizarPanelPendientes(operaciones) {
  const lista = document.getElementById("lista-pendientes");
  if (!lista) return;
  if (!Array.isArray(operaciones)) {
    lista.innerHTML='<p class="bc-pending-empty">No se pudo leer la cola local. Vuelve a consultar.</p>';
    return;
  }
  if (!operaciones.length) {
    lista.innerHTML = '<p class="bc-pending-empty">No hay operaciones pendientes en este dispositivo.</p>';
    return;
  }
  lista.innerHTML = '<div class="bc-pending-summary"><strong>'+operaciones.length+'</strong> '+(operaciones.length===1?"operación por sincronizar":"operaciones por sincronizar")+'</div>';
  operaciones.forEach(op => {
    const div=document.createElement("div");
    div.className="lista-item pendiente-item bc-pending-card estado-"+String(op.estado||"").toLowerCase();
    div.dataset.id=op.id;
    const tipo=ETIQUETA_TIPO_OP[op.tipo]||"Operación";
    const fecha=op.creado_en?fechaHoraCompleta(op.creado_en):"";
    const tr=op.tipo==="transferencia"?bcTransferDisplay(op):null;
    const resume=tr?tr.origen+" → "+tr.almacen:resumenOperacionPendiente(op);
    const meta=tr?tr.lineas.length+(tr.lineas.length===1?" producto":" productos")+(tr.recibe!=="Sin asignar"?" · "+tr.recibe:""):"";
    const err=bcPendingErrorText(op);
    div.innerHTML='<button type="button" class="bc-pending-open" aria-label="Ver detalle de '+escHtml(tipo)+'">'+
      '<span class="bc-pending-card-head"><strong>'+escHtml(tipo)+'</strong><span class="bc-pending-pill estado-'+escHtml(String(op.estado||"").toLowerCase())+'">'+escHtml(etiquetaEstadoPanel(op.estado))+'</span></span>'+
      '<span class="bc-pending-route">'+escHtml(resume)+'</span>'+
      (meta?'<span class="bc-pending-sub">'+escHtml(meta)+'</span>':'')+
      '<span class="bc-pending-card-foot"><span>'+escHtml(fecha)+'</span><span>Ver detalles ›</span></span>'+
      (err?'<span class="bc-pending-error">'+escHtml(err)+'</span>':'')+'</button>'+
      (op.estado==="REQUIERE_ATENCION"?'<div class="pendiente-acciones bc-pending-actions"><button type="button" class="pendiente-accion-rapida pendiente-reintentar-btn" data-id="'+escHtml(op.id)+'">Reintentar</button><button type="button" class="pendiente-accion-rapida pendiente-eliminar-btn" data-id="'+escHtml(op.id)+'">Eliminar</button></div>':'');
    lista.appendChild(div);
  });
}

// Orquesta: lee la cola (una sola transacción), pinta el panel y actualiza el
async function refrescarPanelPendientes() {
  const owner=usuarioIdParaCola(), seq=++_pendientesPanelSeq;
  let operaciones;
  try { operaciones=await obtenerOperacionesVisiblesPanel(true); if(Array.isArray(operaciones))operaciones=await bcPendingHydrateReceivers(operaciones,owner); } catch (_) { operaciones=null; }
  if(seq!==_pendientesPanelSeq || usuarioIdParaCola()!==owner)return;
  if(_pendienteDetalleOwner!==owner) cerrarDetalleOperacion();
  renderizarPanelPendientes(operaciones);
  if(!operaciones){cerrarDetalleOperacion();return;}
  if(_pendienteDetalleId){const selected=operaciones.find(op=>op.id===_pendienteDetalleId);if(selected)mostrarDetalleOperacion(selected);else cerrarDetalleOperacion();}

  const badgeTab = document.getElementById("pendientes-tab-badge");
  if (badgeTab) {
    const pendientes = operaciones.filter((o) => o.estado === "PENDIENTE" || o.estado === "SINCRONIZANDO").length;
    const atencion = operaciones.filter((o) => o.estado === "REQUIERE_ATENCION").length;
    const total = pendientes + atencion;
    if (total === 0) {
      badgeTab.classList.add("hidden");
      badgeTab.classList.remove("atencion");
      badgeTab.textContent = "";
    } else {
      badgeTab.textContent = String(total);
      badgeTab.classList.toggle("atencion", atencion > 0);
      badgeTab.classList.remove("hidden");
    }
  }
  // No crea una segunda fuente: lee la misma cola (ya leida arriba) y
  // deriva el estado operacional. Sin await para no acoplar al panel.
  if (typeof refrescarCentroControl === "function") refrescarCentroControl();
}

function resolverNombreProducto(id) {
  if (!id) return "\u2014";
  const p = _cache.productos.find((x) => x.id === id);
  if (p && p.nombre) return p.nombre;
  return id.length > 12 ? id.slice(0, 12) + "\u2026" : id;
}

// Resuelve un id de almacen a su nombre legible usando _cache.almacenes.
function resolverNombreAlmacen(id) {
  if (!id) return "\u2014";
  const a = _cache.almacenes.find((x) => x.id === id);
  if (a && a.nombre) return a.nombre;
  return id.length > 12 ? id.slice(0, 12) + "\u2026" : id;
}

// Acorta cualquier id (categoria, presentacion, idempotency_key) para que
// quepa en pantalla. Para IDs que no se resuelven a nombre (categoria,
// presentacion) se muestra el id acortado, nunca un nombre inventado.
function idCorto(id) {
  if (!id) return "\u2014";
  const s = String(id);
  return s.length > 12 ? s.slice(0, 12) + "\u2026" : s;
}

// Escapa texto para insertarlo seguro en innerHTML.
function escHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// Construye el HTML del detalle de una operacion, segun su tipo y su
function detalleOperacionPendiente(op) {
  const p=op.payload||{}, tipo=ETIQUETA_TIPO_OP[op.tipo]||"Operación";
  const estado=etiquetaEstadoPanel(op.estado);
  const fecha=op.creado_en?fechaHoraCompleta(op.creado_en):"—";
  const row=(label,value)=>'<div class="bc-pending-row"><span>'+escHtml(label)+'</span><strong>'+escHtml(value)+'</strong></div>';
  const prod=id=>bcPendingCatalogName("productos",id,"Producto no identificado");
  const alm=id=>bcPendingCatalogName("almacenes",id,"Almacén no identificado");
  const amount=n=>new Intl.NumberFormat("es-ES",{maximumFractionDigits:3}).format(Number(n)||0);
  const lines=(rows)=>'<div class="bc-pending-products"><h4>Productos <span>'+rows.length+'</span></h4>'+rows.map(l=>row(l.nombre,amount(l.cantidad)+" unidades")).join("")+'</div>';
  const moneyText=n=>Number.isFinite(Number(n))?"$"+money(n):"—";
  let body="";
  switch(op.tipo){
    case "transferencia":{
      const tr=bcTransferDisplay(op);
      body='<div class="bc-pending-transfer-route"><div><small>Origen</small><strong>'+escHtml(tr.origen)+'</strong></div><span aria-hidden="true">→</span><div><small>Destino</small><strong>'+escHtml(tr.almacen)+'</strong></div></div>'+
      row("Recibe",tr.recibe)+lines(tr.lineas);break;
    }
    case "producto":
      body=row("Nombre",p.p_nombre||"—")+row("Unidad",p.p_unidad||"—")+row("Precio normal",moneyText(p.p_precio_normal));
      if(p.p_precio_mayorista!=null&&p.p_precio_mayorista!=="")body+=row("Precio mayorista",moneyText(p.p_precio_mayorista));break;
    case "compra":
      body=row("Producto",prod(p.p_producto_id))+row("Almacén",alm(p.p_almacen_id))+row(p.p_presentacion_id?"Cantidad de presentaciones":"Cantidad",amount(p.p_presentacion_id?p.p_cantidad_presentacion:p.p_cantidad))+row("Costo unitario",moneyText(p.p_costo_unitario));break;
    case "venta":case "venta_jornada":case "compra_multiple":case "reinversion_jornada":case "baja_jornada":
      if(p.p_almacen_id)body+=row("Almacén",alm(p.p_almacen_id));
      if(p.p_metodo_pago)body+=row("Forma de pago",p.p_metodo_pago);
      body+=lines((Array.isArray(p.p_lineas)?p.p_lineas:[]).map(l=>({nombre:prod(l.producto_id),cantidad:l.cantidad??l.cantidad_base})));break;
    case "gasto_jornada":
      body=row("Concepto",p.p_concepto||"Gasto")+row("Monto",moneyText(p.p_monto));break;
    case "vale":case "ajuste_jornada":
      body=row("Tipo",p.p_tipo||"—")+row("Producto",prod(p.p_producto_id))+(p.p_almacen_id?row("Almacén",alm(p.p_almacen_id)):"")+row("Cantidad",amount(p.p_cantidad));break;
    default: body=row("Resumen",resumenOperacionPendiente(op));
  }
  const attention=op.estado==="REQUIERE_ATENCION";
  const hint=attention?bcPendingErrorText(op):op.estado==="SINCRONIZANDO"?"La operación se está enviando.":"Guardada en este dispositivo. Se sincronizará al recuperar la conexión y validar la sesión.";
  return '<div class="bc-pending-detail-head"><div><h3>'+escHtml(tipo)+'</h3><span class="bc-pending-sub">'+escHtml(fecha)+'</span></div><button type="button" class="detalle-cerrar-btn bc-pending-close" id="pendiente-detalle-cerrar" aria-label="Cerrar detalle">×</button></div>'+
    '<span class="bc-pending-pill estado-'+escHtml(String(op.estado||"").toLowerCase())+'">'+escHtml(estado)+'</span>'+
    '<div class="bc-pending-detail-body">'+body+'</div>'+
    '<p class="bc-pending-note">'+(attention?'<strong>Motivo de atención</strong><br>':'')+escHtml(hint)+'</p>'+
    (attention&&Number(op.intentos)>0?'<p class="bc-pending-sub">Intentos: '+Number(op.intentos)+'</p>':'')+
    (attention&&op.ultimo_error?'<details class="bc-pending-technical"><summary>Motivo técnico devuelto por el servidor</summary><pre>'+escHtml(String(op.ultimo_error))+'</pre></details>':'')+
    (op.tipo==="transferencia"&&!attention?'<div class="bc-pending-share-row" data-bc-pending-share></div>':'')+
    (attention?'<div class="detalle-acciones bc-pending-actions"><button type="button" class="pendiente-accion-btn pendiente-reintentar-btn" data-id="'+escHtml(op.id)+'">Reintentar</button><button type="button" class="pendiente-accion-btn pendiente-eliminar-btn" data-id="'+escHtml(op.id)+'">Eliminar operación</button></div>':'');
}

// Muestra el detalle de una operacion en #pendiente-detalle.
function mostrarDetalleOperacion(op) {
  const cont = document.getElementById("pendiente-detalle");
  if (!cont) return;
  if(!op || !usuarioIdParaCola() || op.usuario_id!==usuarioIdParaCola())return;
  _pendienteDetalleId=op.id;_pendienteDetalleOwner=op.usuario_id;
  cont.innerHTML = detalleOperacionPendiente(op);
  cont.classList.remove("hidden");
  const share=cont.querySelector("[data-bc-pending-share]");
  if(share)bcRenderTransferShare(share,bcTransferReceiptText(bcTransferDisplay(op),true));
  const cerrar = document.getElementById("pendiente-detalle-cerrar");
  if (cerrar) cerrar.addEventListener("click", cerrarDetalleOperacion);
}

function cerrarDetalleOperacion() {
  _pendienteDetalleId=null;_pendienteDetalleOwner=null;
  const cont = document.getElementById("pendiente-detalle");
  if (cont) {
    cont.classList.add("hidden");
    cont.innerHTML = "";
  }
}

// Reintentar una operacion en REQUIERE_ATENCION: la baja a PENDIENTE usando
let _reintentandoPanel = false; // anti doble accion rapida sobre el mismo boton
async function reintentarOperacionPendiente(id, btn) {
  const failure=message=>({ok:false,state:null,message});
  if (_reintentandoPanel || _sincronizando) {
    const message="Ya hay una sincronización en curso. Espera a que termine.";
    setMsg("msg-pendientes",message,false);
    return failure(message);
  }
  const op = await obtenerOperacionPendiente(id);
  if (!op) {
    const message="La operación ya no existe en la cola local.";
    setMsg("msg-pendientes",message,false);
    await refrescarPanelPendientes();
    return failure(message);
  }
  if (op.estado !== "REQUIERE_ATENCION") {
    const message="No requiere reintento: la operación ya está sincronizándose o dejó de estar en estado de atención.";
    setMsg("msg-pendientes",message,false);
    return failure(message);
  }
  if (!navigator.onLine) {
    const message="No hay conexión. La operación se conserva y no se ha vuelto a enviar.";
    setMsg("msg-pendientes",message,false);
    return failure(message);
  }
  _reintentandoPanel = true;
  if (btn) { btn.disabled = true; }
  try {
    const actualizada = await actualizarOperacionPendiente(id, { estado: "PENDIENTE" });
    if (!actualizada) {
      const message="No se pudo preparar el reintento. La operación original se conserva.";
      setMsg("msg-pendientes",message,false);
      return failure(message);
    }
    cerrarDetalleOperacion();
    await refrescarPanelPendientes();
    // Reutiliza el sincronizador canónico y la misma clave de idempotencia.
    await sincronizarCola();
    await refrescarPanelPendientes();
    const finalState=typeof bcConsultarEstadoOperacionPendiente==="function"
      ?await bcConsultarEstadoOperacionPendiente(id):null;
    if(finalState&&finalState.estado==="SINCRONIZADA"){
      const result={ok:true,state:"SINCRONIZADA",message:"La operación se sincronizó correctamente."};
      setMsg("msg-pendientes",result.message,true);
      return result;
    }
    if(finalState&&finalState.estado==="REQUIERE_ATENCION"){
      const current=await obtenerOperacionPendiente(id);
      const reason=typeof bcPendingErrorText==="function"?bcPendingErrorText(current):"Revisa el motivo del rechazo antes de volver a intentarlo.";
      const result={ok:false,state:"REQUIERE_ATENCION",message:"El servidor volvió a rechazar la operación. "+reason};
      setMsg("msg-pendientes",result.message,false);
      return result;
    }
    if(finalState&&finalState.estado==="PENDIENTE"){
      const result={ok:false,state:"PENDIENTE",message:"La operación sigue pendiente de sincronización. No se ha confirmado su registro en el servidor."};
      setMsg("msg-pendientes",result.message,false);
      return result;
    }
    if(finalState&&finalState.estado==="SINCRONIZANDO"){
      const result={ok:false,state:"SINCRONIZANDO",message:"La operación continúa sincronizándose. Todavía no hay confirmación final."};
      setMsg("msg-pendientes",result.message,false);
      return result;
    }
    const result={ok:false,state:null,message:"El sincronizador terminó, pero no se pudo confirmar el resultado. Revisa Pendientes antes de volver a intentarlo."};
    setMsg("msg-pendientes",result.message,false);
    return result;
  } catch (e) {
    const message="No se pudo completar el reintento: "+String(e&&e.message||e);
    setMsg("msg-pendientes",message,false);
    return failure(message);
  } finally {
    _reintentandoPanel = false;
    if (btn) { btn.disabled = false; }
  }
}

// Eliminar una operacion en REQUIERE_ATENCION: confirmacion real y luego
async function eliminarOperacionPendienteConfirmada(id, btn) {
  const op = await obtenerOperacionPendiente(id);
  if (!op) {
    setMsg("msg-pendientes", "La operaci\u00f3n ya no existe.", false);
    await refrescarPanelPendientes();
    return;
  }
  if (op.estado === "SINCRONIZANDO") {
    // Proteccion: no eliminar mientras se esta sincronizando (regla 10).
    setMsg("msg-pendientes", "La operaci\u00f3n se est\u00e1 sincronizando ahora mismo. Esper\u00e1 a que termine.", false);
    return;
  }
  if (!window.confirm("\u00bfEliminar esta operaci\u00f3n pendiente?\nEsta acci\u00f3n impedir\u00e1 que vuelva a intentarse autom\u00e1ticamente.")) {
    return;
  }
  if (btn) btn.disabled = true;
  const ok = await eliminarOperacionPendiente(id);
  if (!ok) {
    setMsg("msg-pendientes", "No se pudo eliminar la operaci\u00f3n.", false);
    if (btn) btn.disabled = false;
    return;
  }
  cerrarDetalleOperacion();
  await actualizarContadorColaPendiente();
  // refrescarPanelPendientes() no se llama explicito aca:
  // actualizarContadorColaPendiente ya refresca el panel si esta
  // visible; si no lo esta, el hook del tab lo refresca al abrirse.
  setMsg("msg-pendientes", "Operaci\u00f3n eliminada.", true);
}

// Botón "Reintentar sincronización": reutiliza directamente sincronizarCola()
// (que ya se protege sola contra llamadas simultáneas con _sincronizando y
// recorre la cola en FIFO). No crea ningún reintento paralelo propio.
safeInit("panel-pendientes", () => {
  const btn = document.getElementById("pendientes-refrescar-btn");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    if (!navigator.onLine) {
      await refrescarPanelPendientes();
      setMsg("msg-pendientes", "Sin conexión. Las operaciones se enviarán cuando se recupere Internet y se valide la sesión.", false);
      return;
    }
    btn.disabled = true;
    const textoOriginal = btn.textContent;
    btn.textContent = "Sincronizando…";
    try {
      await sincronizarCola();
      await refrescarPanelPendientes();
      setMsg("msg-pendientes", "Sincronización completada.", true);
    } catch (e) {
      setMsg("msg-pendientes", "No se pudo completar la sincronización.", false);
    } finally {
      btn.disabled = false;
      btn.textContent = textoOriginal;
    }
  });

  // listener por contenedor, no uno por item (los items se recrean en
  // cada refrescarPanelPendientes). data-id identifica la operacion.
  const listaPendientes = document.getElementById("lista-pendientes");
  if (listaPendientes) {
    listaPendientes.addEventListener("click", async (e) => {
      // Click en un boton de accion: Reintentar / Eliminar.
      const btnReintentar = e.target.closest(".pendiente-reintentar-btn");
      if (btnReintentar) {
        e.stopPropagation();
        await reintentarOperacionPendiente(btnReintentar.dataset.id, btnReintentar);
        return;
      }
      const btnEliminar = e.target.closest(".pendiente-eliminar-btn");
      if (btnEliminar) {
        e.stopPropagation();
        await eliminarOperacionPendienteConfirmada(btnEliminar.dataset.id, btnEliminar);
        return;
      }
      // Click en el item (no en un boton): abrir el detalle.
      const item = e.target.closest(".pendiente-item");
      if (item && item.dataset.id) {
        const owner=usuarioIdParaCola();
        const op = await obtenerOperacionPendiente(item.dataset.id);
        if (op && usuarioIdParaCola()===owner) {
          const enriched=await bcPendingHydrateReceivers([op],owner);
          if(usuarioIdParaCola()===owner)mostrarDetalleOperacion(enriched[0]);
        }
        else { setMsg("msg-pendientes", "La operaci\u00f3n ya no existe.", false); await refrescarPanelPendientes(); }
      }
    });
  }

  // detalle y el boton de cerrar). El detalle se reescribe en cada apertura,
  // asi que delegar evita rebindear.
  const detalle = document.getElementById("pendiente-detalle");
  window.addEventListener("bc:operational-context-ready",()=>{
    if(_pendienteDetalleOwner!==usuarioIdParaCola())cerrarDetalleOperacion();
    if(document.getElementById("tab-pendientes")?.classList.contains("visible"))refrescarPanelPendientes();
  });
  if (detalle) {
    detalle.addEventListener("click", async (e) => {
      const btnReintentar = e.target.closest(".pendiente-reintentar-btn");
      if (btnReintentar) {
        await reintentarOperacionPendiente(btnReintentar.dataset.id, btnReintentar);
        return;
      }
      const btnEliminar = e.target.closest(".pendiente-eliminar-btn");
      if (btnEliminar) {
        await eliminarOperacionPendienteConfirmada(btnEliminar.dataset.id, btnEliminar);
        return;
      }
    });
  }
});

let _operacionesPendientesCache = [];

async function refrescarOperacionesPendientesCache() {
  const uid = usuarioIdParaCola();
  if (!uid) { _operacionesPendientesCache = []; return; }
  try {
    const db = await idbAbrir();
    const combinadas = await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_OPS_STORE, "readonly");
      const idx = tx.objectStore(IDB_OPS_STORE).index("estado");
      const reqPendiente = idx.getAll("PENDIENTE");
      const reqSincronizando = idx.getAll("SINCRONIZANDO");
      tx.oncomplete = () => {
        // Filtrar por usuario en memoria: el subconjunto por estado es chico.
        const todas = (reqPendiente.result || []).concat(reqSincronizando.result || []);
        resolve(todas.filter((op) => op.usuario_id === uid));
      };
      tx.onerror = () => reject(tx.error);
    });
    combinadas.sort((a, b) => (a.creado_en < b.creado_en ? -1 : a.creado_en > b.creado_en ? 1 : 0));
    _operacionesPendientesCache = combinadas;
  } catch (e) {
    console.error("[Battlecruiser] No se pudieron leer las operaciones pendientes:", e);
    _operacionesPendientesCache = [];
  }
}

// Cuánto sumar/restar al stock real de un producto en un almacén según las
function ajustePendiente(producto_id, almacen_id) {
  let ajuste = 0;
  let noCalculable = false;
  _operacionesPendientesCache.forEach((op) => {
    const p = op.payload || {};
    if (op.tipo === "compra" && p.p_producto_id === producto_id && p.p_almacen_id === almacen_id) {
      if (p.p_presentacion_id) {
        const factor = factorPresentacionConocido(producto_id, p.p_presentacion_id);
        if (factor === null) {
          noCalculable = true;
        } else {
          ajuste += (Number(p.p_cantidad_presentacion) || 0) * factor;
        }
      } else {
        ajuste += Number(p.p_cantidad) || 0;
      }
    } else if (op.tipo === "vale" && p.p_producto_id === producto_id && p.p_almacen_id === almacen_id) {
      ajuste -= Number(p.p_cantidad) || 0;
    } else if ((op.tipo === "venta" || op.tipo === "venta_jornada") && p.p_almacen_id === almacen_id) {
      (p.p_lineas || []).forEach((l) => {
        if (l.producto_id === producto_id) ajuste -= Number(l.cantidad) || 0;
      });
    } else if (op.tipo === "transferencia") {
      (p.p_lineas || []).forEach((l) => {
        if (l.producto_id !== producto_id) return;
        if (p.p_origen_id === almacen_id) ajuste -= Number(l.cantidad) || 0;
        if (p.p_destino_id === almacen_id) ajuste += Number(l.cantidad) || 0;
      });
    }
  });
  return { ajuste, noCalculable };
}

//                                                la cola ni se reintenta sola).
const RPC_POR_TIPO = {
  compra: "registrar_compra",
  compra_multiple: "registrar_compra_multiple",
  venta: "registrar_venta",
  venta_jornada: "bc7_registrar_venta_jornada",
  transferencia: "registrar_transferencia",
  gasto_jornada: "bc7_registrar_gasto_jornada",
  reinversion_jornada: "bc7_registrar_reinversion_jornada",
  baja_jornada: "bc7_registrar_bajas_multiple_jornada",
  ajuste_jornada: "bc7_registrar_ajuste_jornada",
  vale: "registrar_vale_salida",
  venta_local_almacen: "bc_registrar_venta_local_almacen",
  // que compra/venta/transferencia/vale, en vez de un INSERT directo aparte.
  producto: "crear_producto",
  producto_actualizar: "actualizar_producto",
  producto_estado: "cambiar_estado_producto",
  // B7: operaciones de turnos/cuadres/responsabilidades/incidencias
  // pasan por la misma cola offline (idempotencia, FIFO, reintento).
  turno: "abrir_turno",
  turno_cerrar: "cerrar_turno",
  cuadre: "registrar_cuadre",
  cuadre_revisar: "revisar_cuadre",
  responsabilidad: "crear_responsabilidad",
  responsabilidad_actualizar: "actualizar_responsabilidad",
  incidencia: "crear_incidencia",
  incidencia_resolver: "resolver_incidencia",
  // B8: envío de mensajes y creación de conversaciones pasan por la misma cola offline.
  mensaje: "enviar_mensaje",
  conversacion: "crear_conversacion",
  // almacenes pasan por la misma cola offline genérica que producto
  // (idempotencia, FIFO, reintento). Los RPC ya existen en producción.
  almacen: "crear_almacen",
  almacen_actualizar: "editar_almacen",
  almacen_estado: "activar_desactivar_almacen",
};

function tipoAuditableFrontend(tipo) {
  switch (tipo) {
    case "producto":
    case "producto_actualizar":
    case "producto_estado":
    case "compra":
    case "venta":
    case "venta_jornada":
    case "transferencia":
    case "vale":
    case "venta_local_almacen":
    case "gasto_jornada":
    case "reinversion_jornada":
    case "baja_jornada":
    case "ajuste_jornada":
      // Estos RPC registran su procedencia/auditoría en el backend de Jornada.
      return false;
    default:
      // turno, cuadre, responsabilidad, incidencia, mensaje, conversacion, etc.
      return true;
  }
}

// Aviso común de cambios de datos entre módulos y pestañas de esta PWA.
// No almacena datos ni crea una segunda caché/cola: solo comunica qué vistas deben releer.
const BC_DATA_DOMAINS_BY_OPERATION = {
  producto: ['products', 'inventory'],
  producto_actualizar: ['products', 'inventory'],
  producto_estado: ['products', 'inventory'],
  compra: ['stock', 'inventory', 'movements'],
  venta: ['stock', 'inventory', 'movements', 'sales'],
  venta_jornada: ['stock', 'inventory', 'movements', 'sales'],
  transferencia: ['stock', 'inventory', 'movements', 'transfers'],
  gasto_jornada: ['turnos', 'finance', 'movements'],
  reinversion_jornada: ['turnos', 'finance', 'stock', 'inventory', 'movements'],
  baja_jornada: ['turnos', 'stock', 'inventory', 'movements'],
  ajuste_jornada: ['turnos', 'stock', 'inventory', 'movements'],
  vale: ['stock', 'inventory', 'movements', 'vales'],
  venta_local_almacen: ['stock', 'inventory', 'movements', 'sales'],
  almacen: ['warehouses', 'stock', 'inventory'],
  almacen_actualizar: ['warehouses', 'stock', 'inventory'],
  almacen_estado: ['warehouses', 'stock', 'inventory'],
  stock_minimum: ['stock', 'inventory', 'movements']
};
let _bcDataChannel = null;
function emitirCambioDatos(detail, remote) {
  if (!detail || !Array.isArray(detail.domains) || !detail.domains.length) return;
  const payload = {
    domains: Array.from(new Set(detail.domains.filter(Boolean))),
    operation: detail.operation || null,
    offline: !!detail.offline,
    timestamp: Number(detail.timestamp) || Date.now(),
    remote: !!remote
  };
  window.dispatchEvent(new CustomEvent('bc:data-changed', { detail: payload }));
  if (!remote && _bcDataChannel) {
    try { _bcDataChannel.postMessage(payload); } catch (error) {
      console.warn('[BattleCruiser] No se pudo compartir el aviso entre pestañas:', error);
    }
  }
}
function bcNotificarCambioDatos(operationOrDomains, offline) {
  const operation = typeof operationOrDomains === 'string' ? operationOrDomains : null;
  const domains = Array.isArray(operationOrDomains)
    ? operationOrDomains
    : (BC_DATA_DOMAINS_BY_OPERATION[operation] || []);
  emitirCambioDatos({ domains, operation, offline: !!offline, timestamp: Date.now() }, false);
}
window.bcNotificarCambioDatos = bcNotificarCambioDatos;
window.__BC_DATA_EVENTS_READY__ = true;
try {
  if (typeof BroadcastChannel === 'function') {
    _bcDataChannel = new BroadcastChannel('battlecruiser:data-changed');
    _bcDataChannel.onmessage = event => emitirCambioDatos(event && event.data, true);
  }
} catch (error) {
  _bcDataChannel = null;
  console.warn('[BattleCruiser] BroadcastChannel no disponible; se mantienen los eventos de esta pestaña.', error);
}

async function ejecutarOperacion(tipo, payload, uiSummary) {
  if (typeof sincronizarUsuarioIdParaOperaciones === "function") sincronizarUsuarioIdParaOperaciones();
  const owner = usuarioIdParaCola();
  const changed = { ok: false, error: { message: "La sesion cambio. Comprueba la operacion desde tu cuenta original." } };
  if (!owner) return { ok: false, error: { message: "Inicia sesion antes de registrar operaciones." } };
  if (typeof usuarioPuedeOperar === "function") {
    const puede = await usuarioPuedeOperar({ localQueue: true, transferLocal: tipo === "transferencia" });
    if (usuarioIdParaCola() !== owner) return changed;
    if (!puede) return { ok: false, error: { message: "Tu usuario est\u00e1 inactivo o no est\u00e1 habilitado para operar. Contacta al administrador." } };
  }
  const idempotency_key = String(payload && payload.p_idempotency_key || crypto.randomUUID());
  const rpcNombre = RPC_POR_TIPO[tipo];
  if (!rpcNombre) return { ok: false, error: { message: "Tipo de operacion no reconocido." } };
  const pendiente = crearOperacionPendiente(tipo, payload, idempotency_key);
  if (pendiente.usuario_id !== owner) return changed;
  if (["baja_jornada","ajuste_jornada"].includes(tipo) && uiSummary?.waitForInitial===true) pendiente.waitForInitial=true;
  if(tipo==="transferencia" && uiSummary && typeof uiSummary==="object") {
    const clean=s=>typeof s==="string"?s.slice(0,250):"";
    pendiente.ui_summary={origen:clean(uiSummary.origen),destino:clean(uiSummary.destino),recibe:clean(uiSummary.recibe),productos:(Array.isArray(payload.p_lineas)?payload.p_lineas:[]).map((_,i)=>clean(uiSummary.productos?.[i]))};
  }

  async function encolar(preservar = false) {
    const operacion = preservar
      ? await bcGuardarOperacionDeUsuario(pendiente, owner, true)
      : await guardarOperacionPendiente(pendiente);
    if (!operacion) {
      return { ok: false, offline: false, error: { message: "No se pudo guardar en este dispositivo. Comprueba el espacio disponible y vuelve a intentarlo." } };
    }
    if (usuarioIdParaCola() !== owner) return changed;
    await refrescarOperacionesPendientesCache();
    if (usuarioIdParaCola() !== owner) return changed;
    // Even the first failed data request can leave an operation to replay.
    // This does not require a full workspace refresh on the next health check.
    window.__BC_BACKEND_RECOVERY_PENDING__ = true;
    bcNotificarCambioDatos(tipo, true);
    if (typeof window.__bcRefrescarProyeccionUiTrasOffline === "function") window.__bcRefrescarProyeccionUiTrasOffline();
    if(typeof document!=="undefined"&&document.getElementById("tab-pendientes")?.classList.contains("visible")) refrescarPanelPendientes();
    return { ok: true, offline: true, operacion };
  }

  if (window.__BC_PREVIEW_READ_ONLY__ === true) return encolar();
  if (!navigator.onLine || window.__BC_OFFLINE_AUTH__ === true) {
    marcarConectividadReal("offline");
    return encolar();
  }

  if (pendiente.waitForInitial) return encolar();
  if (tipo === "transferencia") {
    const saved = await encolar();
    if (saved.ok) {
      setTimeout(() => {
        if (usuarioIdParaCola() === owner) {
          bcAutoSyncQueue("transferencia").catch(error => console.warn("Transferencia pendiente", error));
        }
      }, 0);
    }
    return saved;
  }

  try {
    if (usuarioIdParaCola() !== owner) return changed;
    const send = () => client.rpc(rpcNombre, Object.assign({}, payload, { p_idempotency_key: idempotency_key }));
    const { data, error } = typeof window.withNetworkTimeout === "function"
      ? await window.withNetworkTimeout(send, window.BC_NETWORK_TIMEOUT_MS, "ejecutarOperacion:" + tipo)
      : await send();

    if (!error) {
      if (usuarioIdParaCola() !== owner) return changed;
      if (tipoAuditableFrontend(tipo) && typeof registrarAuditoria === "function") {
        const entidadId = typeof data === "string" ? data : String((data && data.id) || "");
        registrarAuditoria(tipo, "Operacion " + (ETIQUETA_TIPO_OP[tipo] || tipo) + " ejecutada online.", "exito", entidadId, idempotency_key, null);
      }
      marcarConectividadReal("online");
      bcNotificarCambioDatos(tipo, false);
      return { ok: true, offline: false, data };
    }

    if (esErrorDeRed(error)) {
      marcarConectividadReal("offline");
      return encolar(true);
    }

    if (usuarioIdParaCola() !== owner) return changed;
    marcarConectividadReal("online");
    if (tipoAuditableFrontend(tipo) && typeof registrarAuditoria === "function") {
      registrarAuditoria(tipo, "Operacion " + (ETIQUETA_TIPO_OP[tipo] || tipo) + " rechazada: " + (error.message || "error de negocio"), "requiere_atencion", null, idempotency_key, null);
    }
    return { ok: false, error };
  } catch (e) {
    if (!esErrorDeRed(e)) return { ok: false, error: e };
    marcarConectividadReal("offline");
    return encolar(true);
  }
}

async function recuperarOperacionesAtrapadasBajoBloqueo() {
  try {
    const owner=usuarioIdParaCola();
    if(!owner)return;
    const atrapadas = await obtenerOperacionesPorEstado("SINCRONIZANDO");
    for (const op of atrapadas) {
      if(usuarioIdParaCola()!==owner)return false;
      if(op.usuario_id!==owner)continue;
      const updated=await actualizarOperacionPendiente(op.id, {
        estado: "PENDIENTE",
        ultimo_error: "Reintentada al iniciar la app: quedó a medias en una sincronización de una sesión anterior.",
      });
      if(!updated)return false;
    }
    if (atrapadas.length > 0) {
      console.warn("[Battlecruiser] " + atrapadas.length + " operación(es) recuperada(s) de SINCRONIZANDO a PENDIENTE al iniciar.");
    }
    return usuarioIdParaCola()===owner;
  } catch (e) {
    console.error("[Battlecruiser] No se pudo revisar operaciones atrapadas en SINCRONIZANDO:", e);
    return false;
  }
}

//   - marcarRefrescoPendiente(categoria): anota en un Set qué categorias de
let _refrescosPendientes = null;

function marcarRefrescoPendiente(categoria) {
  if (!_refrescosPendientes) return; // sin sincronizacion en curso: ignorar
  _refrescosPendientes.add(categoria);
}

// Anota que refrescos hacen falta segun el tipo/resultado de la operacion
function reconciliarTrasOperacion(tipo, resultado) {
  if (resultado === "exito" && typeof bcNotificarCambioDatos === "function") bcNotificarCambioDatos(tipo, false);
  switch (tipo) {
    case "producto":
      // Producto nuevo: tras exito hay que traer los productos reales. No
      // mueve stock por si mismo. Tras error de negocio no hay producto real.
      if (resultado === "exito") marcarRefrescoPendiente("productos");
      break;
    case "producto_actualizar":
    case "producto_estado":
      // que refrescar la lista/selects de productos tras éxito.
      if (resultado === "exito") marcarRefrescoPendiente("productos");
      break;
    case "compra":
    case "compra_multiple":
      marcarRefrescoPendiente("stock");
      break;
    case "venta":
    case "venta_jornada":
      marcarRefrescoPendiente("stock");
      marcarRefrescoPendiente("ventas");
      break;
    case "transferencia":
      marcarRefrescoPendiente("stock");
      marcarRefrescoPendiente("transferencias");
      break;
    case "vale":
      marcarRefrescoPendiente("stock");
      marcarRefrescoPendiente("vales");
      break;
    case "turno":
    case "turno_cerrar":
      // B7: refrescar turno actual y listas de turnos/operación.
      marcarRefrescoPendiente("turnos");
      break;
    case "cuadre":
    case "cuadre_revisar":
      // B7: refrescar cuadres y operación.
      marcarRefrescoPendiente("cuadres");
      break;
    case "responsabilidad":
    case "responsabilidad_actualizar":
      // B7: refrescar responsabilidades.
      marcarRefrescoPendiente("responsabilidades");
      break;
    case "incidencia":
    case "incidencia_resolver":
      // B7: refrescar incidencias.
      marcarRefrescoPendiente("incidencias");
      break;
    case "mensaje":
      // B8: refrescar mensajes de la conversación actual y la lista.
      marcarRefrescoPendiente("comunicacion");
      break;
    case "conversacion":
      // B8: refrescar la lista de conversaciones.
      marcarRefrescoPendiente("conversaciones");
      break;
    case "almacen":
    case "almacen_actualizar":
    case "almacen_estado":
      // sí mismas, pero "stock" ya cubre almacenes (refrescarStockYSelects
      // trae productos+almacenes+stock), así que reusamos esa categoría.
      if (resultado === "exito") marcarRefrescoPendiente("stock");
      break;
    default:
      marcarRefrescoPendiente("stock");
  }
}

// Ejecuta una sola vez cada refresco marcado, al final de la sincronizacion.
async function consolidarRefrescosPendientes() {
  if (!_refrescosPendientes) return;
  const cats = _refrescosPendientes;
  _refrescosPendientes = null; // liberar antes de ejecutar por si una llamada
  // anidada vuelve a sincronizar (no deberia, pero por seguridad).
  if (!appShell || !appShell.classList.contains("visible")) return;
  try {
    if (cats.has("stock")) {
      // refrescarStockYSelects trae productos + almacenes + stock (cubriendo
      // tambien la categoria "productos" si estuviera marcada).
      await refrescarStockYSelects();
    } else if (cats.has("productos")) {
      // Solo productos (ej. operacion de crear producto exitosa, sin stock).
      await refrescarProductos();
    }
    // Historiales: uno por categoria marcada (cada uno es 1 consulta).
    if (cats.has("transferencias")) await refrescarTransferencias();
    if (cats.has("vales")) await refrescarVales();
    if (cats.has("ventas")) await refrescarVentas();
    // B7: turnos/cuadres/responsabilidades/incidencias.
    if (cats.has("turnos")) {
      if (typeof refrescarTurnoActual === "function") refrescarTurnoActual();
      if (typeof refrescarListaTurnos === "function") refrescarListaTurnos();
    }
    if (cats.has("cuadres")) {
      if (typeof refrescarListaCuadres === "function") refrescarListaCuadres();
      if (typeof refrescarOperacion === "function") refrescarOperacion();
    }
    if (cats.has("responsabilidades")) {
      if (typeof refrescarListaResponsabilidades === "function") refrescarListaResponsabilidades();
    }
    if (cats.has("incidencias")) {
      if (typeof refrescarListaIncidencias === "function") refrescarListaIncidencias();
    }
    // B8: comunicacion y conversaciones.
    if (cats.has("comunicacion")) {
      if (typeof refrescarListaConversaciones === "function") refrescarListaConversaciones();
      if (typeof actualizarBadgeNoLeidos === "function") actualizarBadgeNoLeidos();
      // T7.1: refrescar chat abierto tras sync offline (quita ⏳ Pendiente).
      if (typeof _comConvActual !== "undefined" && _comConvActual && typeof refrescarMensajes === "function") {
        refrescarMensajes(_comConvActual);
      }
    }
    if (cats.has("conversaciones")) {
      if (typeof refrescarListaConversaciones === "function") refrescarListaConversaciones();
      if (typeof actualizarBadgeNoLeidos === "function") actualizarBadgeNoLeidos();
    }
  } catch (e) {
    // Una reconciliacion fallida no debe romper el estado: ya se logueo el
    // warning; la UI mostrara lo ultimo que tenga en _cache.
    console.warn("[Battlecruiser] Consolidacion de refrescos fallo:", e);
  }
}

// The old localStorage marker is advisory only: Android can kill a page without
// running finally. Web Locks are automatically released on document death.
// On older browsers an atomic IndexedDB lease expires and is renewed while active.
const BC_SYNC_LOCK_NAME = "battlecruiser-sync-v2";
const BC_SYNC_LEASE_KEY = "__bc_sync_lease_v2";
const BC_SYNC_LEASE_MS = 120000;
async function bcSyncLease(token, mode) {
  const db = await idbAbrir();
  return new Promise((resolve,reject)=>{
    const tx = db.transaction(IDB_STORE,"readwrite");
    const store = tx.objectStore(IDB_STORE);
    const req = store.get(BC_SYNC_LEASE_KEY);
    let granted=false;
    req.onsuccess=()=>{
      const lease=req.result?.datos,now=Date.now();
      if(mode==="acquire"){
        if(lease && lease.token!==token && Number(lease.expiresAt)>now)return;
      }else if(!lease||lease.token!==token)return;
      if(mode==="release")store.delete(BC_SYNC_LEASE_KEY);
      else store.put({clave:BC_SYNC_LEASE_KEY,datos:{token,expiresAt:now+BC_SYNC_LEASE_MS},actualizado:new Date(now).toISOString()});
      granted=true;
    };
    tx.oncomplete=()=>resolve(granted);
    tx.onerror=()=>reject(tx.error||new Error("Sync lease transaction failed"));
    tx.onabort=()=>reject(tx.error||new Error("Sync lease transaction aborted"));
  });
}
async function bcConBloqueoSincronizacion(work) {
  if(navigator.locks&&typeof navigator.locks.request==="function"){
    return navigator.locks.request(BC_SYNC_LOCK_NAME,{mode:"exclusive",ifAvailable:true},
      lock=>lock?work(async()=>true):false);
  }
  const token=crypto.randomUUID();
  // A closed or temporarily unavailable IndexedDB must not cause an unhandled
  // rejection during boot/reconnect, and must never authorize an unlocked drain.
  try {
    if(!(await bcSyncLease(token,"acquire")))return false;
  } catch (error) {
    console.warn("[BattleCruiser] No se pudo adquirir el bloqueo local de sincronización; la cola se conserva.",error);
    return false;
  }
  let lost=false;
  const renew=async()=>{
    if(lost)return false;
    try{if(!(await bcSyncLease(token,"renew")))lost=true;}catch(_){lost=true;}
    return !lost;
  };
  const timer=setInterval(()=>{renew().catch(()=>{lost=true;});},15000);
  try{return await work(renew);}
  finally{clearInterval(timer);try{await bcSyncLease(token,"release");}catch(_){}}
}
let bcRecoveryInProgress=0;
async function recuperarOperacionesAtrapadas() {
  const owner=usuarioIdParaCola();
  if(!owner)return false;
  // Each explicit recovery gets its own scan: a prior scan can have taken
  // its snapshot before a later stranded row was written.
  bcRecoveryInProgress++;
  try{
    for(const delay of [0,80,200,400]){
      if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
      if(usuarioIdParaCola()!==owner)return false;
      const result=await bcConBloqueoSincronizacion(async()=>{
        if(usuarioIdParaCola()!==owner)return false;
        return recuperarOperacionesAtrapadasBajoBloqueo();
      });
      if(result!==false)return result;
    }
    return false;
  }finally{bcRecoveryInProgress--;}
}
// Legacy marker remains visible to old tabs but no longer blocks new releases forever.
let _sincronizando = false;
function sincronizandoGlobal(activo) {
  try {
    if (activo) localStorage.setItem('battlecruiser-sincronizando', '1');
    else localStorage.removeItem('battlecruiser-sincronizando');
  } catch (_) {}
}

async function procesarColaSincronizacion() {
  const owner=usuarioIdParaCola();
  const allowed=()=>owner&&usuarioIdParaCola()===owner&&navigator.onLine&&window.__BC_PREVIEW_READ_ONLY__!==true&&window.__BC_OFFLINE_AUTH__!==true;
  if(!allowed())return;
  // Startup recovery or another tab may briefly hold the exclusive lock.
  // Retry boundedly without bypassing the lock or changing the queued payload.
  for(const delay of [0,80,200,400]){
    if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
    if(!allowed())return;
    const result=await bcConBloqueoSincronizacion(procesarColaBajoBloqueo);
    if(result!==false)return result;
  }
  return false;
}
async function procesarColaBajoBloqueo(leaseValid) {
  // Preview operations are never replayed against LIVE.
  if (window.__BC_PREVIEW_READ_ONLY__ === true || window.__BC_OFFLINE_AUTH__ === true) return;
  if (_sincronizando) return;
  // Bind one drain pass to the user who started it. An IndexedDB await can
  // outlive logout/login, so filtering only the initial queue snapshot is not
  // enough to prevent a different user from submitting the previous user's op.
  const usuarioIdSincronizacion = usuarioIdParaCola();
  if (!usuarioIdSincronizacion) return;
  const errorCambioUsuario = "La sesión cambió durante la sincronización; la operación se conserva pendiente para reintento idempotente.";
  _sincronizando = true;
  sincronizandoGlobal(true);
  _refrescosPendientes = new Set();
  actualizarIndicadorConexion("sincronizando");
  try {
    // FIFO and one at a time. Abort a stale snapshot if identity changed while
    // IndexedDB was being read.
    if(await recuperarOperacionesAtrapadasBajoBloqueo()===false)return;
    const operaciones = await obtenerOperacionesPorEstado("PENDIENTE");
    if (usuarioIdParaCola() !== usuarioIdSincronizacion) return;

    for (const op of operaciones) {
      if (!navigator.onLine || window.__BC_OFFLINE_AUTH__ === true || window.__BC_PREVIEW_READ_ONLY__ === true || !(await leaseValid())) break;
      if (usuarioIdParaCola() !== usuarioIdSincronizacion) break;
      // Fail closed if the stored owner does not match the identity bound to
      // this pass, even if a future query/index regression returns a foreign op.
      if (!op || op.usuario_id !== usuarioIdSincronizacion) continue;

      if(op.waitForInitial && ["baja_jornada","ajuste_jornada"].includes(op.tipo)){
        try{
          const check=await client.rpc("bc7_obtener_inventario_jornada",{p_turno_sesion_id:op.payload.p_turno_sesion_id});
          if(usuarioIdParaCola()!==usuarioIdSincronizacion || !(await leaseValid()))break;
          if(!check.error && !check.data?.cortes?.INICIAL)continue;
          if(check.error && esErrorDeRed(check.error))break;
        }catch(_){break;}
      }
      const claimed = await actualizarOperacionPendiente(op.id, {
        estado: "SINCRONIZANDO",
        intentos: (op.intentos || 0) + 1,
        ultimo_intento: new Date().toISOString(),
      });
      if (!claimed) break;

      // The IndexedDB write above is asynchronous: re-check identity immediately
      // before the RPC, and restore PENDIENTE instead of sending under a new
      // login if the account changed while that write was in flight.
      if (usuarioIdParaCola() !== usuarioIdSincronizacion) {
        await bcMutarOperacionDeUsuario(op.id, usuarioIdSincronizacion, {
          estado: "PENDIENTE",
          ultimo_error: errorCambioUsuario,
        }, false, true);
        break;
      }

      let error = null;
      let data = null;
      try {
        // Keep this guard adjacent to the backend call; do not dispatch a
        // previous user's payload after logout/login has changed the context.
        if (usuarioIdParaCola() !== usuarioIdSincronizacion || op.usuario_id !== usuarioIdSincronizacion) {
          await bcMutarOperacionDeUsuario(op.id, usuarioIdSincronizacion, {
            estado: "PENDIENTE",
            ultimo_error: errorCambioUsuario,
          }, false, true);
          break;
        }
        if(!(await leaseValid())) break;
        if(usuarioIdParaCola()!==usuarioIdSincronizacion || op.usuario_id!==usuarioIdSincronizacion || !navigator.onLine || window.__BC_OFFLINE_AUTH__===true || window.__BC_PREVIEW_READ_ONLY__===true) break;
        const enviarPendiente = () => client.rpc(
          RPC_POR_TIPO[op.tipo],
          Object.assign({}, op.payload, { p_idempotency_key: op.idempotency_key })
        );
        // A queued RPC must settle too: timeouts release the sync lease and keep
        // the original idempotent operation available for the next recovery pass.
        const respuesta = typeof window.withNetworkTimeout === "function"
          ? await window.withNetworkTimeout(enviarPendiente, window.BC_NETWORK_TIMEOUT_MS, "sincronizarCola:" + op.tipo)
          : await enviarPendiente();
        error = respuesta.error;
        data = respuesta.data;
      } catch (e) {
        error = e;
      }

      if(!(await leaseValid()))break;
      // If an identity transition happened while the RPC was in flight, keep
      // the item for a later idempotent retry. Do not run audit/cache follow-ups
      // or remove it from the queue under the new user's context.
      if (usuarioIdParaCola() !== usuarioIdSincronizacion) {
        await bcMutarOperacionDeUsuario(op.id, usuarioIdSincronizacion, {
          estado: "PENDIENTE",
          ultimo_error: errorCambioUsuario,
        }, false, true);
        break;
      }

      if (!error) {
        await actualizarOperacionPendiente(op.id, { estado: "SINCRONIZADA" });
        if (usuarioIdParaCola() !== usuarioIdSincronizacion) {
          await bcMutarOperacionDeUsuario(op.id, usuarioIdSincronizacion, {
            estado: "PENDIENTE",
            ultimo_error: errorCambioUsuario,
          }, false, true);
          break;
        }
        let transferSyncProofSaved = true;
        if (op.tipo === "transferencia") {
          transferSyncProofSaved = await bcRegistrarConfirmacionTransferenciaSincronizada(op, data);
          if (usuarioIdParaCola() !== usuarioIdSincronizacion) {
            await bcMutarOperacionDeUsuario(op.id, usuarioIdSincronizacion, {
              estado: "PENDIENTE",
              ultimo_error: errorCambioUsuario,
            }, false, true);
            break;
          }
        }
        // B4: registrar auditoría de la sincronización exitosa (trazabilidad
        if (tipoAuditableFrontend(op.tipo) && typeof registrarAuditoria === "function") {
          const entidadId = typeof data === "string" ? data : String((data && data.id) || op.id || "");
          registrarAuditoria(op.tipo, "Operación " + (ETIQUETA_TIPO_OP[op.tipo] || op.tipo) + " sincronizada (era offline).", "exito", entidadId, op.idempotency_key, null);
        }
        marcarConectividadReal("online");
        // Keep the confirmed SINCRONIZADA row if proof persistence failed;
        // it remains a positive source of truth for the receipt status.
        if (op.tipo !== "transferencia" || transferSyncProofSaved) {
          await eliminarOperacionPendiente(op.id);
        }
        await refrescarOperacionesPendientesCache();
        await reconciliarTrasOperacion(op.tipo, "exito");
        continue;
      }

      if (esErrorDeRed(error)) {
        // Internet — no sigue reintentando ahora mismo.
        await actualizarOperacionPendiente(op.id, {
          estado: "PENDIENTE",
          ultimo_error: error.message || String(error),
        });
        await refrescarOperacionesPendientesCache();
        break;
      }

      // para revisar a mano, pero la cola sigue con las siguientes.
      if (tipoAuditableFrontend(op.tipo) && typeof registrarAuditoria === "function") {
        registrarAuditoria(op.tipo, "Operación " + (ETIQUETA_TIPO_OP[op.tipo] || op.tipo) + " requiere atención: " + (error.message || "error de negocio"), "requiere_atencion", op.id, op.idempotency_key, null);
      }
      await actualizarOperacionPendiente(op.id, {
        estado: "REQUIERE_ATENCION",
        ultimo_error: error.message || String(error),
      });
      if (usuarioIdParaCola() !== usuarioIdSincronizacion) break;
      await refrescarOperacionesPendientesCache();
      await reconciliarTrasOperacion(op.tipo, "negocio");
    }
  } finally {
    _sincronizando = false;
    sincronizandoGlobal(false);
    await actualizarContadorColaPendiente();
    await consolidarRefrescosPendientes();
    actualizarIndicadorConexion();
  }
}


let _sincronizacionEnCurso = null;
let _sincronizacionSolicitada = false;

// No perder una solicitud de sincronización concurrente. Si el login o el
// listener de conectividad ya estaba drenando la cola cuando se guardó una
// operación nueva, el llamador espera el pase actual y fuerza un pase adicional
// para incluir la operación que pudo quedar fuera de la instantánea FIFO.
// Preferences may limit background syncing for ordinary work, but a persisted
// transfer is stock-critical and must always be drained once its owner and the
// backend are available. Preserve the queue's FIFO, lock, and idempotency rules.
function bcAutoSyncAllowed(reason) {
  let prefs={};
  try { prefs=JSON.parse(localStorage.getItem("bc-ui-preferences-v2")||"{}")||{}; } catch(_) {}
  if (!navigator.onLine || prefs.syncAuto===false) return false;
  if (reason==="open" && prefs.syncOnOpen===false) return false;
  if (prefs.syncWifiOnly===true) {
    const network=navigator.connection||navigator.mozConnection||navigator.webkitConnection;
    if (!network || String(network.type||"").toLowerCase()!=="wifi") return false;
  }
  return true;
}
async function bcAutoSyncQueue(reason) {
  if (!navigator.onLine || window.__BC_PREVIEW_READ_ONLY__===true || window.__BC_OFFLINE_AUTH__===true) return false;
  const owner=usuarioIdParaCola();
  if (!owner) return false;
  const pending=await obtenerOperacionesPorEstado("PENDIENTE");
  if (usuarioIdParaCola()!==owner) return false;
  const syncing=await obtenerOperacionesPorEstado("SINCRONIZANDO");
  if (usuarioIdParaCola()!==owner) return false;
  const hasPendingTransfer=pending.concat(syncing).some(op =>
    op && op.usuario_id===owner && op.tipo==="transferencia"
  );
  if (!hasPendingTransfer && !bcAutoSyncAllowed(reason)) return false;
  try {
    return await sincronizarCola();
  } finally {
    if (hasPendingTransfer && typeof window.bcProgramarReintentoTransferencias === "function") {
      window.bcProgramarReintentoTransferencias();
    }
  }
}
window.bcAutoSyncQueue=bcAutoSyncQueue;

function sincronizarCola() {
  if (_sincronizacionEnCurso) {
    _sincronizacionSolicitada = true;
    return _sincronizacionEnCurso;
  }

  const ejecucion = procesarColaSincronizacion();
  let promesa = null;
  promesa = ejecucion.finally(async () => {
    if (_sincronizacionEnCurso === promesa) _sincronizacionEnCurso = null;
    if (_sincronizacionSolicitada) {
      _sincronizacionSolicitada = false;
      await sincronizarCola();
    }
  });
  _sincronizacionEnCurso = promesa;
  return promesa;
}

function resumenEstadoCache() {
  const valores = Object.values(_estadoCacheClaves);
  return {
    conDatos: valores.filter((v) => v === "cache-con-datos").length,
    sinCache: valores.filter((v) => v === "sin-cache").length,
    vacia: valores.filter((v) => v === "cache-vacia").length,
  };
}

function actualizarIndicadorConexion(estadoForzado) {
  const nodos = [
    { linea: document.getElementById("conn-status"), texto: document.getElementById("conn-text") },
    { linea: document.getElementById("conn-status-app"), texto: document.getElementById("conn-text-app") },
  ];

  let clase = "";
  let texto = "🟢 Conectado";
  let mostrarTooltip = false;
  if (estadoForzado === "sincronizando") {
    clase = "reconectando";
    texto = "🔄 Sincronizando…";
  } else if (estadoForzado === "reconectando") {
    clase = "reconectando";
    texto = "🔄 Reconectando…";
  } else if (estaDispositivoOffline()) {
    // A. Dispositivo sin conexión
    clase = "offline";
    const { conDatos, sinCache } = resumenEstadoCache();
    if (conDatos > 0) {
      texto = "🔴 Sin conexión — usando caché";
      mostrarTooltip = true;
    } else if (sinCache > 0) {
      texto = "🔴 Sin conexión — sin datos guardados";
    } else {
      texto = "🔴 Sin conexión";
    }
  } else if (estaBackendInaccesible()) {
    // B. Dispositivo conectado pero backend inaccesible
    clase = "offline";
    const { conDatos: conDatosB, sinCache: sinCacheB } = resumenEstadoCache();
    if (conDatosB > 0) {
      texto = "⚡ Backend inaccesible — usando caché";
      mostrarTooltip = true;
    } else if (sinCacheB > 0) {
      texto = "⚡ Backend inaccesible — sin datos guardados";
    } else {
      texto = "⚡ Backend inaccesible";
    }
  } else if (_conectividadReal === null && navigator.onLine) {
    // D. Todavía comprobando
    clase = "reconectando";
    texto = "⏳ Comprobando conexión...";
  }

  nodos.forEach(({ linea, texto: textoEl }) => {
    if (!linea) return;
    linea.classList.remove("offline", "reconectando");
    if (clase) linea.classList.add(clase);
    if (textoEl) textoEl.textContent = texto;
  });

  if (mostrarTooltip) {
    marcarTituloUltimaActualizacion(nodos);
  } else {
    nodos.forEach(({ linea }) => { if (linea) linea.removeAttribute("title"); });
  }
}

// Detalle fino opcional: al pasar el mouse/tocar el indicador offline, la
async function marcarTituloUltimaActualizacion(nodos) {
  const registros = await Promise.all(CLAVES_CACHE_PRINCIPALES.map((c) => idbGet(c)));
  const conFecha = registros.filter((r) => r && r.actualizado);
  if (conFecha.length === 0) return;
  const masReciente = conFecha.reduce((a, b) => (new Date(b.actualizado) > new Date(a.actualizado) ? b : a));
  const hora = new Date(masReciente.actualizado).toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
  const texto = "Datos guardados el " + fechaCorta(masReciente.actualizado) + " a las " + hora;
  nodos.forEach(({ linea }) => { if (linea) linea.title = texto; });
}

safeInit("estado-conexion", () => {
  var recuperacionBackendEnCurso = null;
  function recuperarColaTrasRespuestaConfirmada() {
    if (recuperacionBackendEnCurso) return recuperacionBackendEnCurso;
    var tarea = (async function () {
      await recuperarOperacionesAtrapadas();
      await bcAutoSyncQueue("reconnect");
      if (window.__BC_BACKEND_FULL_RECOVERY_PENDING__ && appShell.classList.contains("visible")) {
        window.__BC_BACKEND_FULL_RECOVERY_PENDING__ = false;
        try { await refrescarTrasReconexion(); }
        catch (error) {
          window.__BC_BACKEND_FULL_RECOVERY_PENDING__ = true;
          window.__BC_BACKEND_RECOVERY_PENDING__ = true;
          throw error;
        }
      } else actualizarIndicadorConexion();
      return true;
    })();
    var compartida = tarea.finally(function () {
      if (recuperacionBackendEnCurso === compartida) recuperacionBackendEnCurso = null;
    });
    recuperacionBackendEnCurso = compartida;
    return compartida;
  }
  async function alReconectar() {
    // navigator.onLine is only a hint: require a real Auth HTTP response before queue sync.
    var backendDisponible = await sondearBackend();
    if (!backendDisponible) { actualizarIndicadorConexion(); return false; }
    return recuperarColaTrasRespuestaConfirmada();
  }
  // Recovery also works when Android resumes without emitting the browser "online" event.
  window.addEventListener("bc:backend-reconnected", function () {
    if (window.__BC_BACKEND_PROBE__ && window.__BC_BACKEND_PROBE__.status === "online") {
      recuperarColaTrasRespuestaConfirmada().catch(function () { actualizarIndicadorConexion(); });
    }
  });
  window.addEventListener("online", function () {
    alReconectar().catch(function () { actualizarIndicadorConexion(); });
  });
  window.addEventListener("offline", () => marcarConectividadReal("offline"));

  // Do not depend on a browser "online" event: an app can start or resume while
  // the device is already online. Re-check this user's transfer queue after the
  // operational context is ready, whenever the app returns to the foreground,
  // and periodically while it remains open.
  var contextoOperativoListo=false;
  var revisionTransferenciasEnCurso=null;
  var reintentoTransferenciasTimer=null;
  function cancelarReintentoTransferencias() {
    if(reintentoTransferenciasTimer!==null) {
      window.clearTimeout(reintentoTransferenciasTimer);
      reintentoTransferenciasTimer=null;
    }
  }
  function programarReintentoTransferencias() {
    if(reintentoTransferenciasTimer!==null || !contextoOperativoListo || !navigator.onLine ||
       window.__BC_PREVIEW_READ_ONLY__===true || window.__BC_OFFLINE_AUTH__===true ||
       !appShell || !appShell.classList.contains("visible") || document.visibilityState==="hidden") return;
    reintentoTransferenciasTimer=window.setTimeout(function() {
      reintentoTransferenciasTimer=null;
      solicitarRevisionTransferencias();
    },30000);
  }
  window.bcProgramarReintentoTransferencias=programarReintentoTransferencias;
  function revisarTransferenciasPendientes() {
    if (!contextoOperativoListo || !navigator.onLine ||
        window.__BC_PREVIEW_READ_ONLY__===true || window.__BC_OFFLINE_AUTH__===true ||
        !appShell || !appShell.classList.contains("visible") ||
        document.visibilityState==="hidden") return Promise.resolve(false);
    if (revisionTransferenciasEnCurso) return revisionTransferenciasEnCurso;
    var tarea=(async function() {
      var owner=usuarioIdParaCola();
      if(!owner)return false;
      var estados=await Promise.all([
        obtenerOperacionesPorEstado("PENDIENTE"),
        obtenerOperacionesPorEstado("SINCRONIZANDO")
      ]);
      if(usuarioIdParaCola()!==owner)return false;
      var operaciones=estados[0].concat(estados[1]);
      var hayTransferencia=operaciones.some(function(op) {
        return op && op.usuario_id===owner && op.tipo==="transferencia";
      });
      if(!hayTransferencia) {
        cancelarReintentoTransferencias();
        return false;
      }
      // navigator.onLine alone is not proof; require a real authenticated backend response.
      var disponible=await sondearBackend();
      if(!disponible || usuarioIdParaCola()!==owner) {
        programarReintentoTransferencias();
        return false;
      }
      return recuperarColaTrasRespuestaConfirmada();
    })();
    var compartida=tarea.finally(function() {
      if(revisionTransferenciasEnCurso===compartida)revisionTransferenciasEnCurso=null;
    });
    revisionTransferenciasEnCurso=compartida;
    return compartida;
  }
  function solicitarRevisionTransferencias() {
    revisarTransferenciasPendientes().catch(function(error) {
      programarReintentoTransferencias();
      console.warn("[BattleCruiser] No se pudo completar la recuperación automática de transferencias.",error);
    });
  }
  window.addEventListener("bc:operational-context-ready",function() {
    contextoOperativoListo=true;
    solicitarRevisionTransferencias();
  });
  window.addEventListener("focus",solicitarRevisionTransferencias);
  window.addEventListener("pageshow",solicitarRevisionTransferencias);
  document.addEventListener("visibilitychange",function() {
    if(document.visibilityState==="visible")solicitarRevisionTransferencias();
    else cancelarReintentoTransferencias();
  });
  window.addEventListener("offline",cancelarReintentoTransferencias);

  // At boot, verify reachability and recover any transfer saved before this session.
  if (navigator.onLine) {
    sondearBackend().then(function(disponible) {
      if(disponible && contextoOperativoListo)solicitarRevisionTransferencias();
    }).catch(function() { actualizarIndicadorConexion(); });
  }
  actualizarIndicadorConexion();
});;
