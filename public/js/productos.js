// ==== Battlecruiser · js/productos.js ====
// Categorías, almacenes (carga básica), productos (CRUD, imagen), y formulario de compra.
// (Módulo extraído de app.js — Misión de modularización. Mismo scope global, se carga como <script> clásico.)

function fmtQtyProducto(v) { return typeof window.numberFmt === 'function' ? window.numberFmt(v) : String(v == null ? 0 : v); }

function fillSelect(select, rows, valueKey, labelFn, keepFirst) {
  // Several legacy/offscreen modules share this helper; their optional controls may not exist in the active DOM.
  if (!select) return;
  const first = keepFirst ? select.querySelector("option") : null;
  select.innerHTML = "";
  if (first) select.appendChild(first);
  rows.forEach((row) => {
    const opt = document.createElement("option");
    opt.value = row[valueKey];
    opt.textContent = labelFn(row);
    select.appendChild(opt);
  });
}

async function cargarCategorias() {
  return withCache("categorias", () => client.from("categorias").select("id, nombre").eq("activo", true).order("nombre"));
}
async function refrescarSelectorCategoriasProducto() {
  const select=document.getElementById("prod-categoria"); if(!select)return [];
  const {data,error}=await client.from("categorias").select("id, nombre").eq("activo",true).order("nombre");
  if(error)throw error; const rows=Array.isArray(data)?data:[]; fillSelect(select,rows,"id",row=>row.nombre,true); return rows;
}
window.refrescarSelectorCategoriasProducto=refrescarSelectorCategoriasProducto;

async function cargarAlmacenes() {
  return withCache("almacenes", () => client.from("almacenes").select("id, nombre, tipo, activo").order("nombre"));
}

async function cargarProductos() {
  return withCache("productos", async () => {
    // Cargar productos sin la relación categorias para evitar error con columna eliminada
    const extended = await client.from("productos")
      .select("id, nombre, unidad, precio_normal, precio_mayorista, activo, imagen_url, categoria_id, presentacion_id, inventario_mixto, producto_padre_id, variante_nombre, archivado_at, archivado_por, motivo_archivo, presentaciones(nombre)")
      .order("nombre");
    if (!extended.error) {
      // Cargar categorias por separado y unirlas manualmente
      const categoriasData = await client.from("categorias").select("id, nombre").eq("activo", true);
      const categoriasMap = {};
      if (categoriasData.data && Array.isArray(categoriasData.data)) {
        categoriasData.data.forEach(cat => {
          categoriasMap[cat.id] = cat;
        });
      }
      // Añadir el nombre de la categoria a cada producto
      const productosConCategorias = (extended.data || []).map(p => {
        const categoria = p.categoria_id && categoriasMap[p.categoria_id] ? { nombre: categoriasMap[p.categoria_id].nombre } : null;
        return { ...p, categorias: categoria };
      });
      return { data: productosConCategorias, error: null };
    }
    const errorText = String(extended.error.message || extended.error.code || extended.error).toLowerCase();
    // PR preview and pre-migration deployments keep the original catalog usable.
    if (!/inventario_mixto|producto_padre_id|variante_nombre|archivado_at|archivado_por|motivo_archivo|column .* does not exist|schema cache/i.test(errorText)) return extended;
    // Fallback sin columnas nuevas
    const fallback = await client.from("productos")
      .select("id, nombre, unidad, precio_normal, precio_mayorista, activo, imagen_url, categoria_id, presentacion_id, presentaciones(nombre)")
      .order("nombre");
    if (!fallback.error) {
      const categoriasData = await client.from("categorias").select("id, nombre").eq("activo", true);
      const categoriasMap = {};
      if (categoriasData.data && Array.isArray(categoriasData.data)) {
        categoriasData.data.forEach(cat => {
          categoriasMap[cat.id] = cat;
        });
      }
      const productosConCategorias = (fallback.data || []).map(p => {
        const categoria = p.categoria_id && categoriasMap[p.categoria_id] ? { nombre: categoriasMap[p.categoria_id].nombre } : null;
        return { ...p, categorias: categoria };
      });
      return { data: productosConCategorias, error: null };
    }
    return fallback;
  });
}

// A mixed parent is catalog-only; operational pickers select one of its child variants.
function productosPrincipales(rows) {
  return (Array.isArray(rows) ? rows : (_cache.productos || [])).filter((p) => !p.producto_padre_id);
}

function productosOperativos(rows) {
  const all = Array.isArray(rows) ? rows : (_cache.productos || []);
  const byId = new Map(all.map((p) => [String(p.id), p]));
  return all.filter((p) => {
    if (!p || p.activo === false || p.archivado_at) return false;
    if (!p.producto_padre_id) return !p.inventario_mixto;
    const parent = byId.get(String(p.producto_padre_id));
    return !!(parent && parent.activo !== false && !parent.archivado_at && parent.inventario_mixto);
  });
}

function productoEsVariante(p) {
  return !!(p && p.producto_padre_id);
}

function productosEnCacheActual() {
  return typeof _cache !== "undefined" && Array.isArray(_cache.productos) ? _cache.productos : [];
}

async function ejecutarProductoMixtoSinCola(editandoId, payload) {
  if (typeof usuarioPuedeOperar === "function" && !(await usuarioPuedeOperar())) {
    return { ok: false, error: { message: "Tu usuario está inactivo. Contacta al administrador." } };
  }
  if (typeof sincronizarUsuarioIdParaOperaciones === "function") sincronizarUsuarioIdParaOperaciones();
  const rpc = editandoId ? "actualizar_producto" : "crear_producto";
  const args = Object.assign({}, payload, { p_idempotency_key: crypto.randomUUID() });
  try {
    const run = () => client.rpc(rpc, args);
    const result = typeof withNetworkTimeout === "function"
      ? await withNetworkTimeout(run, 15000, "guardar producto con inventario mixto")
      : await run();
    if (result.error) {
      if (typeof esErrorDeRed === "function" && esErrorDeRed(result.error)) {
        if (typeof marcarConectividadReal === "function") marcarConectividadReal("offline");
        return { ok: false, error: { message: "No se pudo confirmar la conexión con Supabase. El producto mixto no se guardó ni se encoló." } };
      }
      if (typeof marcarConectividadReal === "function") marcarConectividadReal("online");
      return { ok: false, error: result.error };
    }
    if (typeof marcarConectividadReal === "function") marcarConectividadReal("online");
    if (typeof window.bcNotificarCambioDatos === "function") {
      window.bcNotificarCambioDatos(editandoId ? "producto_actualizar" : "producto", false);
    }
    return { ok: true, offline: false, data: result.data };
  } catch (error) {
    if (typeof marcarConectividadReal === "function") marcarConectividadReal("offline");
    return { ok: false, error: { message: "No se pudo confirmar el guardado con el servidor. El producto mixto no se guardó ni se encoló." } };
  }
}


const PROD_IMAGEN_TIPOS_VALIDOS = ["image/jpeg", "image/png", "image/jpg"];
const PROD_IMAGEN_TAMANO_ORIGINAL_MAX = 15 * 1024 * 1024;
const PROD_IMAGEN_LADO_MAX = 512;
let _productoImagenProcesada = null;
let _productoImagenPreviewObjectUrl = null;

function validarArchivoImagenProducto(file) {
  if (!file) return null;
  if (!PROD_IMAGEN_TIPOS_VALIDOS.includes(file.type)) return "Formato no permitido. Usa JPG o PNG.";
  if (file.size > PROD_IMAGEN_TAMANO_ORIGINAL_MAX) return "La imagen original supera el máximo de 15MB.";
  return null;
}

function extensionImagen(file) {
  return file && file.type === "image/png" ? "png" : "jpg";
}

function revocarPreviewImagenProducto() {
  if (_productoImagenPreviewObjectUrl && typeof URL.revokeObjectURL === "function") {
    try { URL.revokeObjectURL(_productoImagenPreviewObjectUrl); } catch (e) {}
  }
  _productoImagenPreviewObjectUrl = null;
}

function prepararImagenProductoCuadrada(file) {
  return new Promise((resolve, reject) => {
    const sourceUrl = URL.createObjectURL(file);
    const image = new Image();
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      if (typeof URL.revokeObjectURL === "function") {
        try { URL.revokeObjectURL(sourceUrl); } catch (e) {}
      }
    };
    image.onerror = () => { cleanup(); reject(new Error("No se pudo leer la imagen seleccionada.")); };
    image.onload = () => {
      try {
        const width = Number(image.naturalWidth || image.width);
        const height = Number(image.naturalHeight || image.height);
        if (!(width > 0 && height > 0)) throw new Error("La imagen no tiene dimensiones válidas.");
        const cropSide = Math.min(width, height);
        const outputSide = Math.min(cropSide, PROD_IMAGEN_LADO_MAX);
        const left = Math.floor((width - cropSide) / 2);
        const top = Math.floor((height - cropSide) / 2);
        const canvas = document.createElement("canvas");
        canvas.width = outputSide;
        canvas.height = outputSide;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Este navegador no puede preparar la imagen.");
        context.drawImage(image, left, top, cropSide, cropSide, 0, 0, outputSide, outputSide);
        window.__BC_PRODUCT_IMAGE_DIMENSIONS__ = { width: outputSide, height: outputSide, cropLeft: left, cropTop: top, cropSide: cropSide };
        canvas.toBlob((blob) => {
          cleanup();
          if (!blob) { reject(new Error("No se pudo comprimir la imagen.")); return; }
          const baseName = String(file.name || "producto").replace(/\.[^.]+$/, "") || "producto";
          try {
            resolve(new File([blob], baseName + ".jpg", {
              type: "image/jpeg",
              lastModified: Date.now()
            }));
          } catch (e) {
            reject(new Error("Este navegador no pudo preparar el archivo de imagen."));
          }
        }, "image/jpeg", 0.84);
      } catch (error) {
        cleanup();
        reject(error);
      }
    };
    image.src = sourceUrl;
  });
}

async function subirImagenProducto(productoId, file) {
  const nombreArchivo = `${productoId}/${Date.now()}.${extensionImagen(file)}`;
  const { error: errorSubida } = await client.storage
    .from("productos")
    .upload(nombreArchivo, file, { upsert: true, contentType: file.type });
  if (errorSubida) return { ok: false, error: errorSubida };
  const { data: urlData } = client.storage.from("productos").getPublicUrl(nombreArchivo);
  const { error: errorRpc } = await client.rpc("actualizar_imagen_producto", {
    p_producto_id: productoId,
    p_imagen_url: urlData.publicUrl,
  });
  if (errorRpc) return { ok: false, error: errorRpc };
  return { ok: true, url: urlData.publicUrl };
}

async function quitarImagenProducto(productoId) {
  const { error } = await client.rpc("actualizar_imagen_producto", {
    p_producto_id: productoId,
    p_imagen_url: null,
  });
  return { ok: !error, error };
}

safeInit("prod-imagen-input", () => {
  const input = document.getElementById("prod-imagen-input");
  const wrap = document.getElementById("prod-imagen-preview-wrap");
  const img = document.getElementById("prod-imagen-preview");
  const pickButton = document.getElementById("prod-imagen-elegir");
  const fileName = document.getElementById("prod-imagen-nombre");
  if (!input || !wrap || !img) return;

  if (pickButton) pickButton.addEventListener("click", () => input.click());
  input.addEventListener("change", async () => {
    const file = input.files && input.files[0];
    _productoImagenProcesada = null;
    window.__BC_PRODUCT_IMAGE_FILE__ = null;
    input.dataset.processing = "false";
    revocarPreviewImagenProducto();
    setMsg("msg-prod-imagen", "", true);
    if (!file) { wrap.classList.add("hidden"); return; }
    const error = validarArchivoImagenProducto(file);
    if (error) {
      setMsg("msg-prod-imagen", error, false);
      input.value = "";
      wrap.classList.add("hidden");
      if (fileName) fileName.textContent = "Sin imagen";
      return;
    }

    input.dataset.processing = "true";
    if (pickButton) pickButton.disabled = true;
    if (fileName) fileName.textContent = "Preparando imagen…";
    try {
      const processed = await prepararImagenProductoCuadrada(file);
      _productoImagenProcesada = processed;
      window.__BC_PRODUCT_IMAGE_FILE__ = processed;
      _productoImagenPreviewObjectUrl = URL.createObjectURL(processed);
      img.src = _productoImagenPreviewObjectUrl;
      img.dataset.guardada = "false";
      wrap.classList.remove("hidden");
      if (fileName) fileName.textContent = processed.name + " · " + Math.max(1, Math.round(processed.size / 1024)) + " KB";
      setMsg("msg-prod-imagen", "Imagen recortada a formato cuadrado y optimizada (máximo 512 × 512).", true);
    } catch (errorProcesamiento) {
      setMsg("msg-prod-imagen", errorProcesamiento && errorProcesamiento.message
        ? errorProcesamiento.message : "No se pudo preparar la imagen.", false);
      input.value = "";
      wrap.classList.add("hidden");
      if (fileName) fileName.textContent = "Sin imagen";
    } finally {
      input.dataset.processing = "false";
      if (pickButton) pickButton.disabled = false;
    }
  });

  const removeButton = document.getElementById("prod-imagen-quitar");
  if (removeButton) removeButton.addEventListener("click", async () => {
    const editandoId = document.getElementById("prod-editando-id").value || null;
    input.value = "";
    input.dataset.processing = "false";
    _productoImagenProcesada = null;
    revocarPreviewImagenProducto();
    wrap.classList.add("hidden");
    if (fileName) fileName.textContent = "Sin imagen";
    if (editandoId && img.dataset.guardada === "true") {
      if (estaRealmenteDesconectado()) {
        setMsg("msg-prod-imagen", "Necesitas conexión para quitar la imagen guardada.", false);
        return;
      }
      const resultado = await quitarImagenProducto(editandoId);
      if (!resultado.ok) {
      submitBtn.disabled = false;
        setMsg("msg-prod-imagen", "No se pudo quitar la imagen.", false);
        return;
      }
      img.dataset.guardada = "false";
      setMsg("msg-prod-imagen", "Imagen quitada.", true);
      await refrescarProductos();
    }
  });
});

let _productosBusqueda = "";

function stockTotalProducto(productoId) {
  const product = (_cache.productos || []).find((p) => String(p.id) === String(productoId));
  const ids = product && product.inventario_mixto
    ? (_cache.productos || []).filter((p) => String(p.producto_padre_id) === String(productoId)).map((p) => String(p.id))
    : [String(productoId)];
  return (_cache.stock || [])
    .filter((s) => ids.includes(String(s.producto_id)))
    .reduce((acc, s) => acc + (Number(s.cantidad) || 0), 0);
}

function renderProductosLista() {
  const lista = document.getElementById("lista-productos");
  if (!lista) return;
  const todas = productosPrincipales(_cache.productos || []);
  const archivados = todas.filter((p) => !!p.archivado_at);
  const disponibles = todas.filter((p) => !p.archivado_at);
  const termino = _productosBusqueda.trim().toLowerCase();
  const filtradas = termino
    ? disponibles.filter((p) => {
        const nom = (p.nombre || "").toLowerCase();
        const cat = p.categorias && p.categorias.nombre ? p.categorias.nombre.toLowerCase() : "";
        const uni = (p.unidad || "").toLowerCase();
        return nom.includes(termino) || cat.includes(termino) || uni.includes(termino);
      })
    : disponibles;
  lista.innerHTML = "";
  const puedeEditar = tienePermiso("productos", "editar");
  if (!filtradas.length) {
    const empty = document.createElement("p");
    empty.className = "lista-estado";
    empty.textContent = "No encontramos productos activos que coincidan con la búsqueda.";
    const verTodos = document.createElement("button");
    verTodos.type = "button";
    verTodos.className = "mov-ver-todas-btn";
    verTodos.dataset.tipo = "productos";
    verTodos.textContent = "Ver todos";
    empty.appendChild(verTodos);
    lista.appendChild(empty);
  }
  filtradas.forEach((p) => {
    const div = document.createElement("div");
    div.className = "lista-item lista-item-accion" + (p.activo === false ? " lista-item-inactivo" : "");
    div.setAttribute("data-ctx-tipo", "producto");
    div.setAttribute("data-ctx-id", p.id || "");
    div.setAttribute("role", "button");
    div.setAttribute("tabindex", "0");
    const estadoTxt = p.activo === false ? '<span class="muted">· Inactivo</span>' : "";
    let botones = "";
    if (puedeEditar) {
      botones = '<span class="lista-item-acciones">' +
        '<button type="button" class="btn-editar-producto" data-id="' + escHtml(p.id) + '">Editar</button>' +
        (p.activo !== false ? '<button type="button" class="btn-editar-producto btn-configurar-sabores" data-id="' + escHtml(p.id) + '">' + (p.inventario_mixto ? 'Editar sabores' : 'Configurar sabores') + '</button>' : '') +
        '<button type="button" class="btn-toggle-producto" data-id="' + escHtml(p.id) + '" data-activo="' + (p.activo !== false) + '">' + (p.activo === false ? 'Activar' : 'Desactivar') + '</button>' +
        (p.activo !== false ? '<button type="button" class="btn-editar-producto btn-archivar-producto" data-id="' + escHtml(p.id) + '">Archivar</button>' : '') +
        '</span>';
    }
    const miniatura = p.imagen_url
      ? '<img src="' + escHtml(p.imagen_url) + '" alt="" class="producto-thumb" loading="lazy">'
      : '<span class="producto-thumb producto-thumb-vacia" aria-hidden="true"></span>';
    const unidadTxt = p.unidad ? escHtml(p.unidad) : "—";
    const stockTot = stockTotalProducto(p.id);
    div.innerHTML = miniatura + '<span>' + escHtml(p.nombre) + ' <span class="muted">' +
      (p.categorias ? '· ' + escHtml(p.categorias.nombre) : '') + ' · Base: ' + unidadTxt +
      (p.presentacion_id && p.presentaciones ? ' · Mayorista: ' + escHtml(p.presentaciones.nombre) : '') +
      '</span> ' + estadoTxt + '</span><span class="muted">Normal $' + money(p.precio_normal) +
      ' · Mayorista $' + money(p.precio_mayorista) + ' · Stock ' + fmtQtyProducto(stockTot) +
      '</span>' + botones;
    if (p.inventario_mixto) div.innerHTML += '<small class="producto-mixto-tag">Inventario por sabores</small>';
    lista.appendChild(div);
  });
  if (archivados.length) {
    const details = document.createElement("details");
    details.className = "productos-archivados";
    const summary = document.createElement("summary");
    summary.textContent = "Productos archivados · " + archivados.length + " (historial conservado)";
    details.appendChild(summary);
    const archivedList = document.createElement("div");
    archivedList.className = "productos-archivados-lista";
    archivados.filter((p) => !termino || String(p.nombre || "").toLowerCase().includes(termino)).forEach((p) => {
      const row = document.createElement("div");
      row.className = "lista-item lista-item-inactivo";
      const copy = document.createElement("span");
      const title = document.createElement("b");
      title.textContent = p.nombre || "Producto";
      copy.appendChild(title);
      const status = document.createElement("span");
      status.className = "muted";
      status.textContent = p.archivado_at ? " · Archivado " + new Date(p.archivado_at).toLocaleDateString("es-ES") : " · Archivado";
      copy.appendChild(status);
      if (p.motivo_archivo) {
        const reason = document.createElement("small");
        reason.className = "muted";
        reason.textContent = "Motivo: " + p.motivo_archivo;
        copy.appendChild(reason);
      }
      row.appendChild(copy);
      if (puedeEditar) {
        const actions = document.createElement("span");
        actions.className = "lista-item-acciones";
        const restore = document.createElement("button");
        restore.type = "button";
        restore.className = "btn-editar-producto btn-restaurar-producto";
        restore.dataset.id = p.id;
        restore.textContent = "Restaurar";
        actions.appendChild(restore);
        row.appendChild(actions);
      }
      archivedList.appendChild(row);
    });
    details.appendChild(archivedList);
    lista.appendChild(details);
  }
  actualizarContador("productos-contador", filtradas.length, disponibles.length);
}

async function refrescarProductos() {
  setLoading("lista-productos", "Cargando productos…");
  const [productos, categorias, almacenes] = await Promise.all([
    cargarProductos(), cargarCategorias(), cargarAlmacenes(),
  ]);
  _cache.productos = productos;
  _cache.categorias = categorias;
  renderResumen();

  fillSelect(document.getElementById("prod-categoria"), categorias, "id", (c) => c.nombre, true);
  fillSelect(document.getElementById("compra-producto"), productosOperativos(productos), "id", (p) => p.nombre);
  fillSelect(document.getElementById("compra-almacen"), almacenes, "id", (a) => a.nombre);

  const compraProductoSelect = document.getElementById("compra-producto");
  if (compraProductoSelect) actualizarSelectorCompraPresentacion(compraProductoSelect.value);

  const ppProductoSelect = document.getElementById("pp-producto-select");
  if (ppProductoSelect) {
    const seleccionPPActual = ppProductoSelect.value;
    const productosConfigurables = productosPrincipales(productos).filter((p) => !p.archivado_at);
    fillSelect(ppProductoSelect, productosConfigurables, "id", (p) => p.nombre, true);
    if (seleccionPPActual && productosConfigurables.some((p) => p.id === seleccionPPActual)) {
      ppProductoSelect.value = seleccionPPActual;
    }
  }

  renderProductosLista();
  if(typeof window.__BCM75_apply === "function")window.__BCM75_apply();

  return { productos, almacenes };
}

safeInit("lista-productos", () => {
  document.getElementById("lista-productos").addEventListener("click", async (e) => {
    const btnVerTodas = e.target.closest(".mov-ver-todas-btn");
    if (btnVerTodas && btnVerTodas.dataset.tipo === "productos") {
      _productosBusqueda = "";
      const inputBuscar = document.getElementById("productos-buscar");
      if (inputBuscar) inputBuscar.value = "";
      renderProductosLista();
      return;
    }
    const btnConfigurarSabores = e.target.closest(".btn-configurar-sabores");
    if (btnConfigurarSabores) {
      await window.bcAbrirConfiguracionSabores(btnConfigurarSabores.dataset.id);
      return;
    }
    const btnEditar = e.target.closest(".btn-editar-producto:not(.btn-archivar-producto):not(.btn-restaurar-producto)");
    if (btnEditar) {
      const producto = (_cache.productos || []).find((p) => p.id === btnEditar.dataset.id);
      if (producto) iniciarEdicionProducto(producto);
      return;
    }
    const btnArchive = e.target.closest(".btn-archivar-producto");
    if (btnArchive) {
      const id = btnArchive.dataset.id;
      const reason = window.prompt("Motivo para archivar este producto. Su historial se conservará:", "Temporalmente no disponible en el mercado.");
      if (!reason || reason.trim().length < 5) return;
      if (!window.confirm("Se archivará y desaparecerá de los selectores de operación. No se borrarán ventas, compras ni movimientos. Solo se permite sin existencias y sin una jornada abierta que lo esté contando. ¿Continuar?")) return;
      btnArchive.disabled = true;
      const response = await client.rpc("bc_producto_archivar", { p_producto_id: id, p_motivo: reason.trim() });
      btnArchive.disabled = false;
      if (response.error) {
        setMsg("msg-productos", response.error.message || "No se pudo archivar el producto.", false);
        return;
      }
      if (typeof window.bcNotificarCambioDatos === "function") window.bcNotificarCambioDatos("producto", false);
      setMsg("msg-productos", "Producto archivado. Se conserva su historial y puede restaurarse.", true);
      await refrescarProductos();
      return;
    }
    const btnRestore = e.target.closest(".btn-restaurar-producto");
    if (btnRestore) {
      const id = btnRestore.dataset.id;
      const reason = window.prompt("Motivo para restaurar este producto:", "Vuelve a estar disponible en el mercado.");
      if (!reason || reason.trim().length < 5) return;
      if (!window.confirm("El producto volverá al catálogo y a los selectores operativos. Su historial anterior se conserva. ¿Continuar?")) return;
      btnRestore.disabled = true;
      const response = await client.rpc("bc_producto_restaurar", { p_producto_id: id, p_motivo: reason.trim() });
      btnRestore.disabled = false;
      if (response.error) {
        setMsg("msg-productos", response.error.message || "No se pudo restaurar el producto.", false);
        return;
      }
      if (typeof window.bcNotificarCambioDatos === "function") window.bcNotificarCambioDatos("producto", false);
      setMsg("msg-productos", "Producto restaurado y disponible para operar.", true);
      await refrescarProductos();
      return;
    }
    const btnToggle = e.target.closest(".btn-toggle-producto");
    if (btnToggle) {
      const id = btnToggle.dataset.id;
      const activoActual = btnToggle.dataset.activo === "true";
      btnToggle.disabled = true;
      const resultado = await ejecutarOperacion("producto_estado", {
        p_producto_id: id,
        p_activo: !activoActual,
      });
      btnToggle.disabled = false;
      if (!resultado.ok) {
        setMsg("msg-productos", (resultado.error && resultado.error.message) || "No se pudo cambiar el estado del producto.", false);
        return;
      }
      setMsg("msg-productos", resultado.offline
        ? "Cambio de estado guardado, se sincronizará cuando vuelva la conexión."
        : (activoActual ? "Producto desactivado." : "Producto activado."), true);
      if (!resultado.offline) await refrescarProductos();
    }
  });
});

// Mantener el selector y las etiquetas de categoría sincronizados entre módulos.
if (!window.__BC_PRODUCT_CATEGORY_EVENTS__) {
  window.__BC_PRODUCT_CATEGORY_EVENTS__ = true;
  let categoryRefreshTimer = null;
  window.addEventListener("bc:data-changed", (event) => {
    const domains = event.detail && event.detail.domains || [];
    if (event.detail && event.detail.offline) return;
    const categoryChanged = domains.includes("categories");
    const productOrStockChanged = domains.includes("products") || domains.includes("stock");
    const productTab = document.getElementById("tab-productos");
    const productViewVisible = !!(productTab && productTab.classList.contains("visible"));
    if (!categoryChanged && !(event.detail && event.detail.remote && productViewVisible && productOrStockChanged)) return;
    clearTimeout(categoryRefreshTimer);
    categoryRefreshTimer = setTimeout(async () => {
      try {
        if (domains.includes("stock") && productViewVisible && typeof window.refrescarStockYSelects === "function") {
          await window.refrescarStockYSelects();
        } else if (typeof refrescarProductos === "function") await refrescarProductos();
        else if (typeof refrescarSelectorCategoriasProducto === "function") await refrescarSelectorCategoriasProducto();
      } catch (error) { console.warn("[BattleCruiser] No se pudo actualizar el catálogo de productos/categorías:", error); }
    }, 100);
  });
}
safeInit("productos-buscar", () => {
  const input = document.getElementById("productos-buscar");
  if (!input) return;
  input.addEventListener("input", () => {
    _productosBusqueda = input.value || "";
    renderProductosLista();
  });
});

function renderEditorVariantesProducto(variantes) {
  const list = document.getElementById("prod-variantes-lista");
  if (!list) return;
  list.innerHTML = "";
  (Array.isArray(variantes) ? variantes : []).forEach((variant) => agregarFilaVarianteProducto(variant.id || "", variant.variante_nombre || variant.nombre || ""));
}

function agregarFilaVarianteProducto(id, nombre) {
  const list = document.getElementById("prod-variantes-lista");
  if (!list) return;
  const row = document.createElement("div");
  row.className = "prod-variante-row";
  if (id) row.dataset.varianteId = id;
  const input = document.createElement("input");
  input.type = "text";
  input.className = "prod-variante-nombre";
  input.maxLength = 80;
  input.required = true;
  input.placeholder = "Nombre del sabor (ej. Manzana)";
  input.value = nombre || "";
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "cc-accion prod-variante-quitar";
  remove.textContent = "Quitar";
  remove.setAttribute("aria-label", "Quitar esta variante");
  row.append(input, remove);
  list.appendChild(row);
}

function sincronizarEditorVariantesProducto() {
  const toggle = document.getElementById("prod-inventario-mixto");
  const editor = document.getElementById("prod-variantes-editor");
  if (!toggle || !editor) return;
  editor.hidden = !toggle.checked;
  editor.classList.toggle("hidden", !toggle.checked);
}

safeInit("prod-inventario-mixto", () => {
  const toggle = document.getElementById("prod-inventario-mixto");
  const add = document.getElementById("prod-variante-agregar");
  const list = document.getElementById("prod-variantes-lista");
  if (!toggle || !add || !list) return;
  toggle.addEventListener("change", async () => { sincronizarEditorVariantesProducto(); const id = document.getElementById("prod-editando-id")?.value || ""; if (toggle.checked && id && (!_productoMixtoSnapshot || String(_productoMixtoSnapshot.producto_id) !== String(id))) await cargarSnapshotAsignacionMixtaProducto(id); else renderPanelAsignacionMixtaProducto(); });
  add.addEventListener("click", () => {
    agregarFilaVarianteProducto("", "");
    const inputs = list.querySelectorAll(".prod-variante-nombre");
    if (inputs.length) inputs[inputs.length - 1].focus();
    renderPanelAsignacionMixtaProducto();
  });
  list.addEventListener("click", (e) => {
    const remove = e.target.closest(".prod-variante-quitar");
    if (remove) { remove.closest(".prod-variante-row").remove(); renderPanelAsignacionMixtaProducto(); }
  });
  list.addEventListener("change", (e) => { if (e.target && e.target.classList.contains("prod-variante-nombre")) renderPanelAsignacionMixtaProducto(); });
  sincronizarEditorVariantesProducto();
});

function obtenerVariantesFormularioProducto() {
  const list = document.getElementById("prod-variantes-lista");
  if (!list) return [];
  return Array.from(list.querySelectorAll(".prod-variante-row")).map((row) => ({
    id: row.dataset.varianteId || null,
    nombre: (row.querySelector(".prod-variante-nombre")?.value || "").trim()
  }));
}


let _productoMixtoSnapshot = null;
let _bcMixedConfigReturnTab = null;

async function cargarSnapshotAsignacionMixtaProducto(productoId) {
  const panel = document.getElementById("prod-variantes-asignacion");
  if (panel) {
    panel.hidden = false;
    panel.classList.remove("hidden");
    panel.innerHTML = '<p class="bc-mixed-assignment-loading">Consultando existencias y capas FIFO por almacén…</p>';
  }
  try {
    const result = await client.rpc("bc_obtener_snapshot_conversion_mixta", { p_producto_id: productoId });
    if (result.error) throw result.error;
    _productoMixtoSnapshot = result.data || null;
    if (!_productoMixtoSnapshot || String(_productoMixtoSnapshot.producto_id) !== String(productoId)) {
      throw new Error("Supabase no devolvió el estado de inventario esperado.");
    }
    renderPanelAsignacionMixtaProducto();
    return _productoMixtoSnapshot;
  } catch (error) {
    _productoMixtoSnapshot = null;
    if (panel) {
      panel.hidden = false;
      panel.classList.remove("hidden");
      panel.innerHTML = '<div class="bc-mixed-assignment-error-wrap"><p class="bc-mixed-assignment-error">No se pudo consultar el inventario actual. No guardes la conversión hasta poder revisar los saldos y lotes de cada almacén.</p><button type="button" class="cc-accion" data-mixed-cancel-configuration>Volver a Inventario</button></div>';
    }
    setMsg("msg-productos", "No se pudo preparar la conversión de sabores: " + explicarError(error, "consultar inventario"), false);
    return null;
  }
}

function capturarCamposAsignacionMixtaProducto() {
  const panel = document.getElementById("prod-variantes-asignacion");
  const state = new Map();
  if (!panel) return state;
  panel.querySelectorAll("[data-mixed-quantity],[data-mixed-minimum]").forEach((input) => {
    const key = [input.dataset.warehouseId || "", input.dataset.variantIndex || "", input.hasAttribute("data-mixed-quantity") ? "cantidad" : "minimo"].join("|");
    state.set(key, input.value);
  });
  return state;
}

function renderPanelAsignacionMixtaProducto() {
  const stablePanel = document.getElementById("prod-variantes-asignacion");
  if (stablePanel && !stablePanel.dataset.bcReturnHandler) {
    stablePanel.dataset.bcReturnHandler = "1";
    stablePanel.addEventListener("click", event => {
      if (event.target.closest("[data-mixed-cancel-configuration]")) {
        event.preventDefault();
        window.bcSalirConfiguracionSabores();
      }
    });
  }
  const panel = document.getElementById("prod-variantes-asignacion");
  const toggle = document.getElementById("prod-inventario-mixto");
  if (!panel) return;
  if (!toggle || !toggle.checked) {
    panel.hidden = true;
    panel.classList.add("hidden");
    panel.innerHTML = "";
    return;
  }
  const snapshot = _productoMixtoSnapshot;
  if (!snapshot) {
    panel.hidden = false;
    panel.classList.remove("hidden");
    panel.innerHTML = '<div class="bc-mixed-assignment-error-wrap"><p class="bc-mixed-assignment-error">Aún no se ha podido verificar el inventario actual. Vuelve a abrir el producto o actualiza los catálogos.</p><button type="button" class="cc-accion" data-mixed-cancel-configuration>Volver a Inventario</button></div>';
    return;
  }
  const previous = capturarCamposAsignacionMixtaProducto();
  const variants = obtenerVariantesFormularioProducto().filter((v) => v.nombre);
  const warehouses = Array.isArray(snapshot.almacenes) ? snapshot.almacenes : [];
  const mixed = !!snapshot.inventario_mixto;
  const needsConfirmation = !mixed && warehouses.some((w) => Number(w.stock_generico || 0) > 0 || Number(w.cantidad_fifo_generica || 0) > 0);
  const escape = (value) => typeof escHtml === "function"
    ? escHtml(String(value == null ? "" : value))
    : String(value == null ? "" : value).replace(/[&<>"']/g, ch => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[ch]));
  if (!variants.length) {
    panel.hidden = false;
    panel.classList.remove("hidden");
    panel.innerHTML = '<div class="bc-mixed-assignment-heading"><strong>Distribución y mínimos por almacén</strong><p>Primero agrega al menos un sabor.</p></div>';
    return;
  }
  if (!warehouses.length) {
    panel.hidden = false;
    panel.classList.remove("hidden");
    panel.innerHTML = '<div class="bc-mixed-assignment-error-wrap"><p class="bc-mixed-assignment-error">No hay almacenes activos ni asignaciones históricas que se puedan configurar.</p><button type="button" class="cc-accion" data-mixed-cancel-configuration>Volver a Inventario</button></div>';
    return;
  }

  const html = warehouses.map((warehouse) => {
    const warehouseId = String(warehouse.almacen_id || "");
    const genericStock = Number(warehouse.stock_generico || 0);
    const fifoQty = Number(warehouse.cantidad_fifo_generica || 0);
    const lotCount = Number(warehouse.lotes_abiertos_genericos || 0);
    const coherent = mixed || warehouse.coherente_fifo !== false;
    const oldVariants = Array.isArray(warehouse.variantes) ? warehouse.variantes : [];
    const flavorRows = variants.map((variant, index) => {
      const existing = oldVariants.find((candidate) =>
        (variant.id && String(candidate.producto_id) === String(variant.id)) ||
        (!variant.id && String(candidate.nombre || "").trim().toLocaleLowerCase() === variant.nombre.toLocaleLowerCase())
      );
      const oldQuantity = Number(existing && existing.cantidad || 0);
      const qtyKey = [warehouseId,index,"cantidad"].join("|");
      const minKey = [warehouseId,index,"minimo"].join("|");
      const qtyValue = mixed ? String(oldQuantity) : (previous.has(qtyKey) ? previous.get(qtyKey) : (genericStock === 0 ? "0" : ""));
      const oldMinimum = Number(existing && existing.minimo || 0);
      const minimumValue = previous.has(minKey) ? previous.get(minKey) : (mixed && oldMinimum > 0 ? String(oldMinimum) : "");
      return '<div class="bc-mixed-assignment-flavor" data-variant-index="' + index + '">' +
        '<strong>' + escape(variant.nombre) + '</strong>' +
        '<label>Unidades asignadas' +
          '<input type="number" min="0" step="any" inputmode="decimal" required data-mixed-quantity data-warehouse-id="' + escape(warehouseId) + '" data-variant-index="' + index + '" value="' + escape(qtyValue) + '"' + (mixed ? ' readonly aria-readonly="true"' : '') + '>' +
        '</label>' +
        '<label>Mínimo obligatorio' +
          '<input type="number" min="0.001" step="any" inputmode="decimal" required data-mixed-minimum data-warehouse-id="' + escape(warehouseId) + '" data-variant-index="' + index + '" value="' + escape(minimumValue) + '" placeholder="Mayor que 0">' +
        '</label>' +
      '</div>';
    }).join("");
    const genericInfo = mixed
      ? '<p class="bc-mixed-assignment-meta">Cantidades actuales protegidas · mínimos editables.</p>'
      : '<p class="bc-mixed-assignment-meta">Stock: <strong>' + fmtQtyProducto(genericStock) + '</strong> · FIFO: ' + fmtQtyProducto(fifoQty) + ' (' + fmtQtyProducto(lotCount) + ' capas)</p>';
    const integrity = coherent
      ? ""
      : '<p class="bc-mixed-assignment-error">El stock físico y las cantidades restantes de los lotes FIFO no coinciden. Este almacén debe reconciliarse antes de convertir.</p>';
    return '<section class="bc-mixed-assignment-warehouse" data-warehouse-card data-warehouse-id="' + escape(warehouseId) + '" data-required-quantity="' + escape(genericStock) + '" data-mixed="' + (mixed ? "true" : "false") + '">' +
      '<div class="bc-mixed-assignment-warehouse-heading"><strong>' + escape(warehouse.almacen || "Almacén") + '</strong><span>' + (warehouse.activo ? "Activo" : "Histórico") + '</span></div>' +
      genericInfo + integrity +
      '<div class="bc-mixed-assignment-flavors">' + flavorRows + '</div>' +
      '<div class="bc-mixed-assignment-total" data-allocation-feedback></div>' +
    '</section>';
  }).join("");

  panel.hidden = false;
  panel.classList.remove("hidden");
  panel.innerHTML = '<div class="bc-mixed-assignment-heading"><strong>Inventario por sabores</strong>' +
    '<p>Completa las unidades reales y el mínimo de cada sabor en cada almacén.</p></div>' +
    '<details class="bc-mixed-assignment-help"><summary>Ver más...</summary>' +
    '<div class="bc-mixed-assignment-help-content">' +
      '<p>Configura un mínimo mayor que cero para cada sabor en cada almacén. El producto no tendrá un mínimo general: el mínimo compuesto será la suma de los mínimos de sus sabores.</p>' +
      '<div class="bc-mixed-assignment-note"><strong>Conservación de costos y FIFO</strong><p>Cuando exista stock genérico, tú defines cuántas unidades reales corresponden a cada sabor. El sistema distribuirá proporcionalmente cada capa de compra entre los sabores, conservará sus costos, fecha y orden FIFO, y mantendrá el registro de la compra original. No se inventará ninguna cantidad.</p></div>' +
      '<p class="bc-mixed-assignment-footnote">La conversión y sus capas FIFO se guardan en una sola transacción. Si una comprobación no coincide, nada se convierte.</p>' +
    '</div></details>' +
    html +
    '<p class="bc-mixed-assignment-save-feedback" data-mixed-save-feedback role="status" aria-live="polite"></p>' +
    (needsConfirmation
      ? '<label class="bc-mixed-assignment-confirm"><input type="checkbox" data-confirm-mixed-conversion required aria-describedby="bc-mixed-conversion-help">' +
          '<span><strong>Confirmación obligatoria</strong><small id="bc-mixed-conversion-help">Confirmo que las unidades indicadas son el conteo físico real. Esto autoriza a repartir el stock genérico y sus lotes FIFO entre los sabores.</small></span></label>'
      : '') +
    '<div class="bc-mixed-assignment-actions">' +
      '<button type="button" class="cc-accion" data-mixed-save-configuration>Guardar inventario por sabores</button>' +
      '<button type="button" class="cc-accion" data-mixed-cancel-configuration>Volver a Inventario</button>' +
    '</div>';
  actualizarTotalesPanelAsignacionMixta();
}

function actualizarTotalesPanelAsignacionMixta() {
  const panel = document.getElementById("prod-variantes-asignacion");
  if (!panel) return;
  panel.querySelectorAll("[data-warehouse-card]").forEach((card) => {
    if (card.dataset.mixed === "true") return;
    const expected = Number(card.dataset.requiredQuantity || 0);
    let total = 0;
    let valid = true;
    card.querySelectorAll("[data-mixed-quantity]").forEach((input) => {
      if (input.value.trim() === "" || !Number.isFinite(Number(input.value)) || Number(input.value) < 0) valid = false;
      else total += Number(input.value);
    });
    const output = card.querySelector("[data-allocation-feedback]");
    if (!output) return;
    const difference = Math.abs(total - expected);
    output.textContent = valid && difference <= 0.000001
      ? "Asignación completa: " + fmtQtyProducto(total) + " / " + fmtQtyProducto(expected)
      : "Pendiente: asigna " + fmtQtyProducto(expected) + " unidades en total. Llevas " + (valid ? fmtQtyProducto(total) : "cantidades incompletas") + ".";
    output.classList.toggle("is-valid", valid && difference <= 0.000001);
    output.classList.toggle("is-invalid", !valid || difference > 0.000001);
  });
}

function mostrarFeedbackAsignacionMixta(message, success) {
  const panel = document.getElementById("prod-variantes-asignacion");
  if (!panel) return;
  let feedback = panel.querySelector("[data-mixed-save-feedback]");
  if (!feedback) {
    feedback = document.createElement("p");
    feedback.className = "bc-mixed-assignment-save-feedback";
    feedback.dataset.mixedSaveFeedback = "";
    feedback.setAttribute("role", "status");
    feedback.setAttribute("aria-live", "polite");
    const actions = panel.querySelector(".bc-mixed-assignment-actions");
    if (actions) panel.insertBefore(feedback, actions);
    else panel.appendChild(feedback);
  }
  feedback.textContent = message || "";
  feedback.classList.toggle("is-error", !!message && !success);
  feedback.classList.toggle("is-success", !!message && !!success);
  if (message && !success) {
    const confirmation = panel.querySelector("[data-confirm-mixed-conversion]");
    if (/confirma/i.test(message) && confirmation && !confirmation.checked) {
      confirmation.focus({ preventScroll: true });
      if (typeof confirmation.scrollIntoView === "function") confirmation.scrollIntoView({ block: "nearest", behavior: "smooth" });
    } else if (typeof feedback.scrollIntoView === "function") {
      feedback.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }
}

safeInit("prod-variantes-asignacion", () => {
  const panel = document.getElementById("prod-variantes-asignacion");
  if (!panel) return;
  panel.addEventListener("input", actualizarTotalesPanelAsignacionMixta);
  panel.addEventListener("click", async function (event) {
    const save = event.target.closest("[data-mixed-save-configuration]");
    if (save) {
      event.preventDefault();
      if (save.disabled) return;
      save.disabled = true;
      const original = save.textContent;
      save.textContent = "Guardando...";
      mostrarFeedbackAsignacionMixta("Guardando y verificando en Supabase…", true);
      try {
        await window.bcGuardarConfiguracionSabores();
      } catch (error) {
        const detail = explicarError(error, "guardar inventario por sabores");
        mostrarFeedbackAsignacionMixta("No se guardó: " + detail + " · Los datos siguen en pantalla.", false);
        setMsg("msg-productos", "No se guardó la configuración. Tus datos siguen en pantalla: " + detail, false);
      } finally {
        if (save.isConnected) {
          save.disabled = false;
          save.textContent = original;
        }
      }
      return;
    }
    const cancel = event.target.closest("[data-mixed-cancel-configuration]");
    if (cancel) {
      event.preventDefault();
      if (!window.confirm("¿Salir sin guardar la configuración de sabores? Los cambios pendientes se perderán.")) return;
      cancelarEdicionProducto();
      restaurarTabConfiguracionSabores();
    }
  });
});

async function rpcMixtoConReintento(nombre, parametros) {
  const ejecutar = () => client.rpc(nombre, parametros);
  let resultado = await ejecutar().catch(error => ({ error }));
  if (!resultado.error) return resultado;
  const error = resultado.error;
  const status = Number(error.status || error.code || 0);
  const detail = String(error.message || error.details || error || "");
  const authRejected = status === 401 || /jwt.*(expired|invalid)|missing.*authorization|no authorization header/i.test(detail);
  if (authRejected && client.auth && typeof client.auth.refreshSession === "function") {
    const refreshed = await client.auth.refreshSession().catch(refreshError => ({ error: refreshError }));
    if (refreshed && !refreshed.error && refreshed.data && refreshed.data.session &&
        refreshed.data.session.user && refreshed.data.session.access_token) {
      resultado = await ejecutar().catch(retryError => ({ error: retryError }));
      if (!resultado.error) return resultado;
    }
  } else if (status === 429 || status >= 500 || /failed to fetch|networkerror|timeout/i.test(detail)) {
    // The configuration RPC is repeat-safe: it locks the parent and applies
    // the exact submitted variant/warehouse values. Retry once after a short
    // pause to survive transient gateway/auth throttling without duplicating stock.
    await new Promise(resolve => window.setTimeout(resolve, 700));
    resultado = await ejecutar().catch(retryError => ({ error: retryError }));
    if (!resultado.error) return resultado;
  }
  return resultado;
}

function prepararAsignacionesMixtasProducto(variants) {
  const snapshot = _productoMixtoSnapshot;
  const panel = document.getElementById("prod-variantes-asignacion");
  if (!snapshot || !panel) return { ok: false, error: "No se ha podido verificar el inventario de este producto." };
  const mixed = !!snapshot.inventario_mixto;
  const requiresConfirmation = !mixed && (snapshot.almacenes || []).some((w) =>
    Number(w.stock_generico || 0) > 0 || Number(w.cantidad_fifo_generica || 0) > 0
  );
  if (requiresConfirmation && !panel.querySelector("[data-confirm-mixed-conversion]")?.checked) {
    return { ok: false, error: "Confirma que las cantidades por sabor corresponden al inventario real antes de convertir." };
  }
  const assignments = [];
  for (const warehouse of (snapshot.almacenes || [])) {
    const warehouseId = String(warehouse.almacen_id || "");
    if (!warehouse.coherente_fifo && !mixed) {
      return { ok: false, error: "El stock y los lotes FIFO no coinciden en " + (warehouse.almacen || "un almacén") + ". Reconcílialos antes de convertir." };
    }
    const flavorRows = [];
    let sum = 0;
    for (let index=0; index<variants.length; index++) {
      const qtyInput = panel.querySelector('[data-mixed-quantity][data-warehouse-id="' + warehouseId + '"][data-variant-index="' + index + '"]');
      const minimumInput = panel.querySelector('[data-mixed-minimum][data-warehouse-id="' + warehouseId + '"][data-variant-index="' + index + '"]');
      if (!qtyInput || !minimumInput || qtyInput.value.trim() === "" || minimumInput.value.trim() === "") {
        return { ok: false, error: "Completa las unidades y el mínimo de " + variants[index].nombre + " en " + (warehouse.almacen || "cada almacén") + "." };
      }
      const quantity = Number(qtyInput.value);
      const minimum = Number(minimumInput.value);
      if (!Number.isFinite(quantity) || quantity < 0) return { ok: false, error: "La cantidad de " + variants[index].nombre + " no es válida." };
      if (!Number.isFinite(minimum) || minimum <= 0) return { ok: false, error: "El mínimo de " + variants[index].nombre + " debe ser mayor que cero." };
      sum += quantity;
      flavorRows.push({ nombre: variants[index].nombre, cantidad: quantity, minimo: minimum });
    }
    if (!mixed && Math.abs(sum - Number(warehouse.stock_generico || 0)) > 0.000001) {
      return { ok: false, error: "En " + (warehouse.almacen || "un almacén") + ", las cantidades de los sabores deben sumar exactamente " + fmtQtyProducto(warehouse.stock_generico || 0) + "." };
    }
    assignments.push({ almacen_id: warehouseId, variantes: flavorRows });
  }
  return { ok: true, data: assignments };
}

function restaurarTabConfiguracionSabores() {
  const target = _bcMixedConfigReturnTab;
  _bcMixedConfigReturnTab = null;
  if (!target || target === "productos") return;
  const button = document.querySelector('.tab-btn[data-tab="' + target + '"]');
  if (button) button.click();
}
window.bcSalirConfiguracionSabores = function () {
  cancelarEdicionProducto();
  if (typeof window.__BCM26_closeProductModal === "function") window.__BCM26_closeProductModal(false);
  const form = document.getElementById("form-producto");
  if (form) form.classList.remove("bc-mixed-config-mode");
  restaurarTabConfiguracionSabores();
};

window.bcGuardarConfiguracionSabores = async function (productId) {
  const targetId = productId || document.getElementById("prod-editando-id")?.value;
  if (!targetId) throw new Error("No se pudo identificar el producto que vas a configurar.");
  if (!_productoMixtoSnapshot) {
    const loaded = await cargarSnapshotAsignacionMixtaProducto(targetId);
    if (!loaded) throw new Error("No se pudo consultar el inventario actual. Tus datos no se enviaron; revisa la conexión e inténtalo de nuevo.");
  }
  if (String(_productoMixtoSnapshot.producto_id) !== String(targetId)) {
    throw new Error("El inventario cargado pertenece a otro producto. Cierra esta ventana y vuelve a abrir la configuración desde Inventario.");
  }
  if (!navigator.onLine) throw new Error("Necesitas conexión para guardar el inventario por sabores. No se aplicó ningún cambio.");
  const toggle = document.getElementById("prod-inventario-mixto");
  if (toggle) toggle.checked = true;
  const variants = obtenerVariantesFormularioProducto().filter(v => v.nombre);
  const names = variants.map(v => v.nombre.toLocaleLowerCase());
  if (!variants.length || variants.some(v => !v.nombre || v.nombre.length > 80) ||
      new Set(names).size !== names.length) {
    throw new Error("Añade al menos un sabor y utiliza nombres únicos de hasta 80 caracteres.");
  }
  const prepared = prepararAsignacionesMixtasProducto(variants);
  if (!prepared.ok) {
    mostrarFeedbackAsignacionMixta(prepared.error, false);
    throw new Error(prepared.error);
  }
  const result = await rpcMixtoConReintento("configurar_producto_inventario_mixto_con_asignaciones", {
    p_producto_id: targetId,
    p_habilitar: true,
    p_variantes: variants,
    p_asignaciones: prepared.data
  });
  if (result.error) throw result.error;

  const verified = await rpcMixtoConReintento("bc_obtener_snapshot_conversion_mixta", {
    p_producto_id: targetId
  });
  if (verified.error) throw new Error("El servidor aceptó el guardado, pero no se pudo verificar la lectura posterior: " + explicarError(verified.error, "verificar inventario"));
  const snapshot = verified.data;
  if (!snapshot || String(snapshot.producto_id) !== String(targetId) || snapshot.inventario_mixto !== true) {
    throw new Error("El servidor no confirmó el inventario por sabores. No se marca como guardado.");
  }
  const warehouses = Array.isArray(snapshot.almacenes) ? snapshot.almacenes : [];
  for (const assignment of prepared.data) {
    const warehouse = warehouses.find(w => String(w.almacen_id) === String(assignment.almacen_id));
    if (!warehouse) throw new Error("La verificación no encontró uno de los almacenes configurados.");
    for (const flavor of assignment.variantes) {
      const actual = (warehouse.variantes || []).find(v =>
        String(v.nombre || "").trim().toLocaleLowerCase() === flavor.nombre.toLocaleLowerCase()
      );
      if (!actual || Math.abs(Number(actual.minimo || 0) - Number(flavor.minimo)) > 0.000001) {
        throw new Error("No se pudo confirmar el mínimo guardado para " + flavor.nombre + " en " + warehouse.almacen + ".");
      }
      if (Math.abs(Number(actual.cantidad || 0) - Number(flavor.cantidad)) > 0.000001) {
        throw new Error("No se pudo confirmar la cantidad guardada para " + flavor.nombre + " en " + warehouse.almacen + ".");
      }
    }
  }

  _productoMixtoSnapshot = snapshot;
  mostrarFeedbackAsignacionMixta("✓ Guardado y verificado en Supabase.", true);
  setMsg("msg-productos", "✓ Inventario por sabores guardado y verificado en el servidor.", true);
  cancelarEdicionProducto();
  if (typeof window.__BCM26_closeProductModal === "function") window.__BCM26_closeProductModal(false);
  const compactForm = document.getElementById("form-producto");
  if (compactForm) compactForm.classList.remove("bc-mixed-config-mode");
  if (typeof refrescarProductos === "function") await refrescarProductos();
  if (typeof window.bcNotificarCambioDatos === "function") window.bcNotificarCambioDatos("producto", false);
  restaurarTabConfiguracionSabores();
  return true;
};

async function iniciarEdicionProducto(p) {
  if (!p || !p.id) return;
  const productId = String(p.id);
  const cachedProducts = typeof _cache !== "undefined" && Array.isArray(_cache.productos) ? _cache.productos : [];
  const cachedParent = cachedProducts.find(row => String(row.id) === productId) || p;
  let product = Object.assign({}, cachedParent, p);
  let currentVariants = cachedProducts.filter(v =>
    String(v.producto_padre_id) === String(p.id) && v.activo !== false
  );
  let serverReadSucceeded = false;

  // The product cache may be stale or partial. Reload the saved parent and children
  // before showing the toggle, so an existing family never appears unconfigured.
  try {
    const api = (typeof client !== "undefined" && client) || window.client || null;
    if (navigator.onLine && api && typeof api.from === "function") {
      const [parentResult, variantsResult, categoriasResult] = await Promise.all([
        api.from("productos")
          .select("id, nombre, unidad, precio_normal, precio_mayorista, activo, imagen_url, categoria_id, presentacion_id, inventario_mixto, producto_padre_id, variante_nombre, presentaciones(nombre)")
          .eq("id", productId)
          .maybeSingle(),
        api.from("productos")
          .select("id, nombre, activo, producto_padre_id, variante_nombre, unidad, precio_normal, precio_mayorista")
          .eq("producto_padre_id", productId)
          .eq("activo", true)
          .order("variante_nombre"),
        api.from("categorias").select("id, nombre").eq("activo", true)
      ]);
      if (parentResult && parentResult.error) throw parentResult.error;
      if (variantsResult && variantsResult.error) throw variantsResult.error;
      // Añadir categoria al producto padre
      if (parentResult.data && parentResult.data.categoria_id) {
        const categoriasMap = {};
        if (categoriasResult.data && Array.isArray(categoriasResult.data)) {
          categoriasResult.data.forEach(cat => { categoriasMap[cat.id] = cat; });
        }
        parentResult.data.categorias = parentResult.data.categoria_id && categoriasMap[parentResult.data.categoria_id] ? { nombre: categoriasMap[parentResult.data.categoria_id].nombre } : null;
      }
      if (parentResult && parentResult.data) product = Object.assign({}, product, parentResult.data);
      currentVariants = variantsResult && Array.isArray(variantsResult.data) ? variantsResult.data : [];
      serverReadSucceeded = true;

      // Refresh only this family inside the catalog cache; unrelated products stay untouched.
      const refreshedCatalog = cachedProducts.filter(row =>
        String(row.id) !== productId && String(row.producto_padre_id) !== productId
      );
      refreshedCatalog.push(product);
      currentVariants.forEach(row => refreshedCatalog.push(row));
      _cache.productos = refreshedCatalog;
    }
  } catch (error) {
    console.warn("[BattleCruiser] No se pudo refrescar la familia desde Supabase; se conserva la caché disponible:", error);
  }

  const familyConfigured = !!(product.inventario_mixto || cachedParent.inventario_mixto || p.inventario_mixto || currentVariants.length);
  const familyDataUnavailable = familyConfigured && currentVariants.length === 0;

  document.getElementById("prod-editando-id").value = productId;
  document.getElementById("prod-nombre").value = product.nombre || "";
  const mixedToggle = document.getElementById("prod-inventario-mixto");
  if (mixedToggle) {
    mixedToggle.checked = familyConfigured;
    // Existing families may only be modified in the explicit flavour editor.
    mixedToggle.disabled = familyConfigured;
    mixedToggle.dataset.bcSavedMixed = familyConfigured ? "1" : "0";
    mixedToggle.dataset.bcVariantsReady = currentVariants.length ? "1" : "0";
    mixedToggle.title = familyConfigured
      ? "Familia ya configurada. Usa «Editar sabores» para modificar sus variantes."
      : "";
  }
  renderEditorVariantesProducto(currentVariants);
  sincronizarEditorVariantesProducto();
  const toggleNote = document.querySelector("#prod-inventario-mixto-settings .prod-inventario-mixto-toggle small");
  if (toggleNote && familyConfigured) {
    toggleNote.textContent = "Configuración guardada. Usa «Editar sabores» para modificar los nombres y la distribución.";
  } else if (toggleNote) {
    toggleNote.textContent = "Activa el control por sabores para este producto.";
  }

  document.getElementById("prod-unidad").value = product.unidad || "unidad";
  document.getElementById("prod-precio-normal").value = product.precio_normal != null ? product.precio_normal : "";
  document.getElementById("prod-precio-mayorista").value = product.precio_mayorista != null ? product.precio_mayorista : "";
  const formatoNameInput = document.getElementById("prod-formato-venta");
  const formatoFactorInput = document.getElementById("prod-formato-factor");
  const joinedPresentation = Array.isArray(product.presentaciones) ? product.presentaciones[0] : product.presentaciones;
  if (formatoNameInput) formatoNameInput.value = joinedPresentation && joinedPresentation.nombre ? joinedPresentation.nombre : "";
  if (formatoFactorInput) formatoFactorInput.value = "";
  if (product.presentacion_id && typeof cargarAsociacionesProducto === "function") {
    try {
      const associations = await cargarAsociacionesProducto(productId);
      const wholesale = (Array.isArray(associations) ? associations : []).find((row) =>
        String(row.presentacion_id) === String(product.presentacion_id) && row.activo !== false
      );
      if (wholesale) {
        if (formatoNameInput && wholesale.presentaciones && wholesale.presentaciones.nombre) formatoNameInput.value = wholesale.presentaciones.nombre;
        if (formatoFactorInput && Number(wholesale.factor) > 0) formatoFactorInput.value = String(wholesale.factor);
      }
    } catch (error) {
      console.warn("[BattleCruiser] No se pudo cargar el formato mayorista del producto:", error);
    }
  }
  const categoriaSelect = document.getElementById("prod-categoria");
  if (categoriaSelect) {
    if (product.categorias) {
      const opcion = Array.from(categoriaSelect.options).find((o) => o.textContent === product.categorias.nombre);
      if (opcion) categoriaSelect.value = opcion.value;
      else categoriaSelect.value = "";
    } else {
      categoriaSelect.value = "";
    }
  }
  const submitBtn = document.getElementById("prod-submit-btn");
  if (submitBtn) {
    submitBtn.textContent = "Guardar cambios";
    submitBtn.disabled = familyDataUnavailable;
    submitBtn.title = familyDataUnavailable
      ? "No se cargaron los sabores guardados. Actualiza la PWA antes de guardar."
      : "";
  }
  const cancelarBtn = document.getElementById("prod-cancelar-edicion");
  if (cancelarBtn) cancelarBtn.classList.remove("hidden");
  const preview = document.getElementById("prod-imagen-preview");
  const wrap = document.getElementById("prod-imagen-preview-wrap");
  document.getElementById("prod-imagen-input").value = "";
  if (product.imagen_url) {
    preview.src = product.imagen_url;
    preview.dataset.guardada = "true";
    wrap.classList.remove("hidden");
  } else {
    preview.removeAttribute("src");
    preview.dataset.guardada = "false";
    wrap.classList.add("hidden");
  }
  setMsg("msg-prod-imagen", "", true);
  if (familyDataUnavailable) {
    setMsg("msg-productos", serverReadSucceeded
      ? "El producto figura como familia por sabores, pero el servidor no devolvió sus variantes. No se permitirá guardar una configuración vacía."
      : "No se pudieron leer los sabores guardados. Actualiza el catálogo y vuelve a abrir el producto; no guardes cambios todavía.", false);
  }
  if (mixedToggle && mixedToggle.checked) await cargarSnapshotAsignacionMixtaProducto(productId);
  else { _productoMixtoSnapshot = null; renderPanelAsignacionMixtaProducto(); }
  document.getElementById("form-producto").scrollIntoView({ behavior: "smooth", block: "center" });
}

window.bcAbrirConfiguracionSabores = async function (productId, options) {
  const activeTab = document.querySelector(".tab-btn[data-tab].active")?.dataset.tab
    || document.querySelector(".tab-panel.visible")?.id?.replace(/^tab-/, "")
    || "productos";
  _bcMixedConfigReturnTab = options && options.returnTo ? String(options.returnTo) : activeTab;
  const form = document.getElementById("form-producto");
  if (form) form.classList.add("bc-mixed-config-mode");
  const productTab = document.querySelector('.tab-btn[data-tab="productos"]');
  const productPanel = document.getElementById("tab-productos");
  if (productTab && productPanel && !productPanel.classList.contains("visible")) productTab.click();

  const producto = (_cache.productos || []).find((p) => String(p.id) === String(productId));
  if (!producto) {
    if (form && _bcMixedConfigReturnTab) form.classList.remove("bc-mixed-config-mode");
    setMsg("msg-productos", "No se encontró el producto en el catálogo. Actualiza Inventario e inténtalo de nuevo.", false);
    restaurarTabConfiguracionSabores();
    return false;
  }

  // Open the actual modal first so the visible exit exists before async product details load.
  const editIdField = document.getElementById("prod-editando-id");
  if (editIdField) editIdField.value = producto.id;
  if (typeof window.__BCM26_openProductModal === "function") window.__BCM26_openProductModal();
  const modalTitle = document.getElementById("bc-product-modal-title");
  if (modalTitle) modalTitle.textContent = "Configurar sabores y mínimos";
  if (typeof window.__BCM26_setCommercialOptionsExpanded === "function") window.__BCM26_setCommercialOptionsExpanded(true);
  if (_bcMixedConfigReturnTab) {
    const submit = document.getElementById("prod-submit-btn");
    const cancel = document.getElementById("bc-product-modal-cancel");
    if (submit) submit.hidden = true;
    if (cancel) {
      cancel.hidden = false;
      cancel.textContent = _bcMixedConfigReturnTab === "inventario" ? "Volver a Inventario" : "Cerrar configuración";
    }
  }
  await iniciarEdicionProducto(producto);
  if (!_bcMixedConfigReturnTab || !form?.classList.contains("bc-mixed-config-mode")) return false;
  const toggle = document.getElementById("prod-inventario-mixto");
  const list = document.getElementById("prod-variantes-lista");
  if (toggle && toggle.dataset.bcSavedMixed === "1" && toggle.dataset.bcVariantsReady !== "1") {
    setMsg("msg-productos", "La familia ya está configurada, pero no se pudieron cargar sus sabores guardados. No se abrirá un editor vacío ni se permitirá sobrescribirla. Actualiza y reintenta.", false);
    return false;
  }
  if (toggle && !toggle.checked) toggle.checked = true;
  if (list && !list.querySelector(".prod-variante-row")) agregarFilaVarianteProducto("", "");
  sincronizarEditorVariantesProducto();

  let snapshotReady = !!(_productoMixtoSnapshot && String(_productoMixtoSnapshot.producto_id) === String(producto.id));
  if (!snapshotReady) {
    try {
      const snapshot = await cargarSnapshotAsignacionMixtaProducto(producto.id);
      snapshotReady = !!(snapshot && _productoMixtoSnapshot && String(_productoMixtoSnapshot.producto_id) === String(producto.id));
    } catch (error) {
      console.warn("[BattleCruiser] No se pudo leer el snapshot para configurar sabores:", error);
      snapshotReady = false;
    }
  }
  if (!snapshotReady) {
    // Show the read error without stranding the user in the compact editor.
    renderPanelAsignacionMixtaProducto();
    setMsg("msg-productos", "No se pudo leer el stock actual. No se ha convertido ni modificado inventario. Puedes volver a Inventario y reintentar.", false);
    return false;
  }
  setMsg("msg-productos", "Configuración lista. Completa los almacenes y guarda el inventario por sabores.", true);
  const fallbackCancel = document.getElementById("prod-cancelar-edicion");
  if (_bcMixedConfigReturnTab && fallbackCancel) {
    fallbackCancel.hidden = true;
    fallbackCancel.classList.add("hidden");
  }
  renderPanelAsignacionMixtaProducto();
  const section = document.getElementById("prod-inventario-mixto-settings");
  if (section) section.scrollIntoView({ behavior: "smooth", block: "center" });
  return true;
};

function cancelarEdicionProducto() {
  const form = document.getElementById("form-producto");
  if (form) form.classList.remove("bc-mixed-config-mode");
  document.getElementById("form-producto").reset();
  document.getElementById("prod-editando-id").value = "";
  const unidadInput = document.getElementById("prod-unidad");
  const formatoNameInput = document.getElementById("prod-formato-venta");
  const formatoFactorInput = document.getElementById("prod-formato-factor");
  if (unidadInput) unidadInput.value = "unidad";
  if (formatoNameInput) formatoNameInput.value = "";
  if (formatoFactorInput) formatoFactorInput.value = "";
  const mixedToggle = document.getElementById("prod-inventario-mixto");
  if (mixedToggle) {
    mixedToggle.checked = false;
    mixedToggle.disabled = false;
    delete mixedToggle.dataset.bcSavedMixed;
    delete mixedToggle.dataset.bcVariantsReady;
    mixedToggle.removeAttribute("title");
  }
  renderEditorVariantesProducto([]);
  _productoMixtoSnapshot = null;
  renderPanelAsignacionMixtaProducto();
  sincronizarEditorVariantesProducto();
  const submitBtn = document.getElementById("prod-submit-btn");
  if (submitBtn) { submitBtn.hidden = false; submitBtn.disabled = false; submitBtn.removeAttribute("title"); submitBtn.textContent = "Agregar producto"; }
  const cancelarBtn = document.getElementById("prod-cancelar-edicion");
  if (cancelarBtn) { cancelarBtn.hidden = false; cancelarBtn.classList.add("hidden"); }
  document.getElementById("prod-imagen-preview-wrap").classList.add("hidden");
  document.getElementById("prod-imagen-preview").removeAttribute("src");
  document.getElementById("prod-imagen-preview").dataset.guardada = "false";
  setMsg("msg-prod-imagen", "", true);
}

safeInit("prod-cancelar-edicion", () => {
  document.getElementById("prod-cancelar-edicion").addEventListener("click", () => {
    cancelarEdicionProducto();
    restaurarTabConfiguracionSabores();
  });
});

safeInit("form-producto", () => {
  document.getElementById("form-producto").addEventListener("submit", async (e) => {
    e.preventDefault();
    const nombre = document.getElementById("prod-nombre").value.trim();
    const categoria_id = document.getElementById("prod-categoria").value || null;
    const editandoId = document.getElementById("prod-editando-id").value || null;
    const unidad = editandoId
      ? (document.getElementById("prod-unidad").value.trim() || "unidad")
      : "unidad";
    const precio_normal = parseFloat(document.getElementById("prod-precio-normal").value);
    const precioMayoristaRaw = editandoId ? document.getElementById("prod-precio-mayorista").value.trim() : "";
    const precio_mayorista = precioMayoristaRaw === "" ? null : parseFloat(precioMayoristaRaw);
    const formatoMayorista = editandoId ? document.getElementById("prod-formato-venta").value.trim() : "";
    const formatoFactorRaw = editandoId ? document.getElementById("prod-formato-factor").value.trim() : "";
    const formatoFactor = formatoFactorRaw === "" ? null : Number(formatoFactorRaw);
    const submitBtn = e.target.querySelector("button[type='submit']");

    if (!categoria_id) { setMsg("msg-productos","Selecciona una categoría para guardar el producto.",false); document.getElementById("prod-categoria").focus(); return; }
    if (!(precio_normal > 0)) {
      setMsg("msg-productos", "El precio normal debe ser mayor a 0.", false);
      return;
    }
    if (precio_mayorista !== null && !(precio_mayorista > 0)) {
      setMsg("msg-productos", "El precio mayorista debe ser mayor a 0.", false);
      return;
    }
    if ((formatoMayorista && formatoFactorRaw === "") || (!formatoMayorista && formatoFactorRaw !== "")) {
      setMsg("msg-productos", "El formato de venta necesita nombre y unidades equivalentes.", false);
      return;
    }
    if (formatoMayorista && (!Number.isInteger(formatoFactor) || formatoFactor <= 0)) {
      setMsg("msg-productos", "Las unidades por formato deben ser un entero mayor a cero (ej. 24).", false);
      return;
    }
    if (formatoMayorista && precio_mayorista === null) {
      setMsg("msg-productos", "Para vender por ese formato, indica también el precio mayorista.", false);
      return;
    }
    if (formatoMayorista && unidad && formatoMayorista.toLocaleLowerCase() === unidad.toLocaleLowerCase()) {
      setMsg("msg-productos", "El formato debe tener un nombre distinto de la unidad base.", false);
      return;
    }

    const mixedToggle = document.getElementById("prod-inventario-mixto");
    const mixedEnabled = !!(editandoId && mixedToggle && mixedToggle.checked);
    const variants = obtenerVariantesFormularioProducto();
    const cachedProducts = typeof _cache !== "undefined" && Array.isArray(_cache.productos) ? _cache.productos : [];
    const previousProduct = editandoId
      ? cachedProducts.find((p) => String(p.id) === String(editandoId))
      : null;
    const needsMixedConfig = mixedEnabled || !!(previousProduct && previousProduct.inventario_mixto);
    if (mixedEnabled) {
      const names = variants.map((v) => v.nombre.toLocaleLowerCase());
      if (!variants.length || variants.some((v) => !v.nombre || v.nombre.length > 80)
          || new Set(names).size !== names.length) {
        setMsg("msg-productos", "Añade al menos un sabor y utiliza nombres únicos (máximo 80 caracteres).", false);
        return;
      }
    }
    let asignacionesMixtas = [];
    if (mixedEnabled) {
      const prepared = prepararAsignacionesMixtasProducto(variants);
      if (!prepared.ok) { setMsg("msg-productos", prepared.error, false); return; }
      asignacionesMixtas = prepared.data;
    }
    if ((needsMixedConfig || formatoMayorista || (previousProduct && previousProduct.presentacion_id)) && !navigator.onLine) {
      setMsg("msg-productos", needsMixedConfig
        ? "Necesitas conexión para configurar el inventario por sabores. El producto no se ha guardado."
        : "Necesitas conexión para configurar el formato mayorista. El producto no se ha guardado.", false);
      return;
    }
    const archivoImagenInput = document.getElementById("prod-imagen-input");
    const archivoImagen = editandoId
      ? (_productoImagenProcesada || (archivoImagenInput.files && archivoImagenInput.files[0]))
      : null;
    if (archivoImagen) {
      const errorArchivo = validarArchivoImagenProducto(archivoImagen);
      if (errorArchivo) {
        setMsg("msg-prod-imagen", errorArchivo, false);
        return;
      }
    }
    submitBtn.disabled = true;
    const payload = editandoId ? {
      p_producto_id: editandoId,
      p_nombre: nombre,
      p_categoria_id: categoria_id,
      p_unidad: unidad,
      p_precio_normal: precio_normal,
      p_precio_mayorista: precio_mayorista,
    } : {
      p_nombre: nombre,
      p_categoria_id: categoria_id,
      p_unidad: unidad,
      p_precio_normal: precio_normal,
      p_precio_mayorista: precio_mayorista,
    };
    let resultado;
    if (needsMixedConfig) {
      resultado = await ejecutarProductoMixtoSinCola(editandoId, payload);
    } else if (navigator.onLine) {
      const catalog = await client.rpc("bc_guardar_producto_catalogo", {
        p_producto_id: editandoId,
        p_nombre: nombre,
        p_categoria_id: categoria_id,
        p_unidad: unidad || "unidad",
        p_precio_normal: precio_normal,
        p_precio_mayorista: precio_mayorista,
        p_presentacion_normal: unidad || "unidad",
        p_factor_normal: 1,
        p_presentacion_mayorista: formatoMayorista || null,
        p_factor_mayorista: formatoMayorista ? formatoFactor : null,
        p_idempotency_key: crypto.randomUUID()
      }).catch(error => ({ error }));
      resultado = catalog.error ? { ok: false, error: catalog.error } : { ok: true, offline: false, data: catalog.data };
    } else {
      resultado = await ejecutarOperacion(editandoId ? "producto_actualizar" : "producto", payload);
    }

    if (!resultado.ok) {
      setMsg("msg-productos", "No se pudo " + (editandoId ? "editar" : "crear") + ": " + explicarError(resultado.error, editandoId ? "editar producto" : "crear producto"), false);
      return;
    }
    const estabaEditando = !!editandoId;
    if (resultado.offline) {
      submitBtn.disabled = false;
      setMsg("msg-productos", "✓ Guardado localmente — se sincronizará al recuperar conexión."
        + (archivoImagen ? " La imagen no se pudo subir sin conexión: agrégala editando el producto una vez sincronizado." : ""), true);
      return;
    }
    const productoIdReal = editandoId || resultado.data;
    if (needsMixedConfig && productoIdReal) {
      const config = await rpcMixtoConReintento("configurar_producto_inventario_mixto_con_asignaciones", {
        p_producto_id: productoIdReal,
        p_habilitar: mixedEnabled,
        p_variantes: mixedEnabled ? variants : [],
        p_asignaciones: mixedEnabled ? asignacionesMixtas : []
      });
      if (config.error) {
        submitBtn.disabled = false;
        setMsg("msg-productos", "Los datos básicos del producto se guardaron, pero el inventario por sabores NO se aplicó. No se alteró la conversión ni el FIFO: " + explicarError(config.error, "configurar inventario mixto"), false);
        return;
      }
      if (mixedEnabled) {
        const verify = await rpcMixtoConReintento("bc_obtener_snapshot_conversion_mixta", {
          p_producto_id: productoIdReal
        });
        if (verify.error || !verify.data || verify.data.inventario_mixto !== true) {
          submitBtn.disabled = false;
          setMsg("msg-productos", "No se pudo confirmar la configuración de sabores en la lectura posterior. No la damos por guardada.", false);
          return;
        }
      }
    }
    if (needsMixedConfig && productoIdReal) {
      const formatConfig = await client.rpc("bc_guardar_producto_catalogo", {
        p_producto_id: productoIdReal,
        p_nombre: nombre,
        p_categoria_id: categoria_id,
        p_unidad: unidad || "unidad",
        p_precio_normal: precio_normal,
        p_precio_mayorista: precio_mayorista,
        p_presentacion_normal: unidad || "unidad",
        p_factor_normal: 1,
        p_presentacion_mayorista: formatoMayorista || null,
        p_factor_mayorista: formatoMayorista ? formatoFactor : null,
        p_idempotency_key: crypto.randomUUID()
      }).catch(error => ({ error }));
      if (formatConfig.error) {
        submitBtn.disabled = false;
        setMsg("msg-productos", "El producto se guardó, pero no se pudo aplicar el formato de venta: " + explicarError(formatConfig.error, "guardar formato mayorista"), false);
        await refrescarProductos();
        return;
      }
    }
    submitBtn.disabled = false;
    cancelarEdicionProducto();
    if (archivoImagen && productoIdReal) {
      const resultadoImagen = await subirImagenProducto(productoIdReal, archivoImagen);
      if (!resultadoImagen.ok) {
        setMsg("msg-productos", (estabaEditando ? "Producto actualizado, " : "Producto creado, ")
          + "pero no se pudo subir la imagen: " + explicarError(resultadoImagen.error, "subir imagen"), false);
        await refrescarProductos();
        return;
      }
    }
    setMsg("msg-productos", estabaEditando ? "Producto actualizado." : "Producto creado.", true);
    await refrescarProductos();
    if (typeof window.bcNotificarCambioDatos === "function") {
      window.bcNotificarCambioDatos(estabaEditando ? "producto_actualizar" : "producto", false);
    }
    const inventoryProjectionChange={
      reason:estabaEditando?'producto_actualizar':'producto',
      productIds:productoIdReal?[String(productoIdReal)]:[],
      warehouseIds:[]
    };
    if(typeof window.bcPublishInventoryProjectionChange==='function'){
      window.bcPublishInventoryProjectionChange(inventoryProjectionChange);
    }else{
      try{window.dispatchEvent(new CustomEvent('bc:inventory-projection-changed',{detail:inventoryProjectionChange}));}catch(_){}
      try{if(typeof BroadcastChannel==='function'){const channel=new BroadcastChannel('bc-inventory-projection');channel.postMessage(inventoryProjectionChange);channel.close();}}catch(_){}
    }
    restaurarTabConfiguracionSabores();
  });
});

let _compraAsociacionesCache = [];

async function actualizarSelectorCompraPresentacion(producto_id) {
  const select = document.getElementById("compra-presentacion");
  if (!select) return;

  if (!producto_id) {
    _compraAsociacionesCache = [];
    fillSelect(select, [], "presentacion_id", () => "", true);
    actualizarModoCompra();
    return;
  }

  const asociaciones = await cargarAsociacionesProducto(producto_id);
  _compraAsociacionesCache = asociaciones.filter((pp) => pp.activo);
  fillSelect(
    select, _compraAsociacionesCache, "presentacion_id",
    (pp) => `${pp.presentaciones.nombre} × ${formatFactor(pp.factor)}`, true
  );
  actualizarModoCompra();
}

function presentacionCompraActual() {
  const select = document.getElementById("compra-presentacion");
  if (!select || !select.value) return null;
  return _compraAsociacionesCache.find((pp) => pp.presentacion_id === select.value) || null;
}

function actualizarModoCompra() {
  const cantidadInput = document.getElementById("compra-cantidad");
  const costoInput = document.getElementById("compra-costo");
  if (!cantidadInput || !costoInput) return;

  const pp = presentacionCompraActual();
  if (pp) {
    cantidadInput.placeholder = "Cantidad de " + pp.presentaciones.nombre.toLowerCase();
    cantidadInput.step = "1";
    cantidadInput.min = "1";
  } else {
    cantidadInput.placeholder = "Cantidad de unidades base";
    cantidadInput.step = "0.01";
    cantidadInput.min = "0.01";
  }
  costoInput.placeholder = pp ? "Costo por " + pp.presentaciones.nombre.toLowerCase() : "Costo unitario";

  actualizarResumenCompra();
}

function actualizarResumenCompra() {
  const resumen = document.getElementById("compra-resumen");
  if (!resumen) return;

  const pp = presentacionCompraActual();
  if (!pp) {
    resumen.classList.add("hidden");
    return;
  }

  const cantidad = parseFloat(document.getElementById("compra-cantidad").value);
  const costo = parseFloat(document.getElementById("compra-costo").value);
  const cantidadValida = Number.isInteger(cantidad) && cantidad > 0;
  const costoValido = costo > 0;

  document.getElementById("compra-resumen-cantidad").textContent = cantidadValida
    ? fmtQtyProducto(cantidad) + " × " + pp.presentaciones.nombre + " (1 " + pp.presentaciones.nombre + " = " + formatFactor(pp.factor) + " unidades)"
    : "—";
  document.getElementById("compra-resumen-equivalente").textContent = cantidadValida
    ? fmtQtyProducto(cantidad * pp.factor) + " unidades base"
    : "—";
  document.getElementById("compra-resumen-costo").textContent = costoValido
    ? "$" + money(costo) + " por " + pp.presentaciones.nombre
    : "—";
  document.getElementById("compra-resumen-total").textContent = cantidadValida && costoValido
    ? "$" + money(cantidad * costo)
    : "—";

  resumen.classList.remove("hidden");
}

safeInit("form-compra", () => {
  const productoSelect = document.getElementById("compra-producto");
  const presentacionSelect = document.getElementById("compra-presentacion");
  const cantidadInput = document.getElementById("compra-cantidad");
  const costoInput = document.getElementById("compra-costo");

  productoSelect.addEventListener("change", () => {
    actualizarSelectorCompraPresentacion(productoSelect.value);
  });
  presentacionSelect.addEventListener("change", actualizarModoCompra);
  cantidadInput.addEventListener("input", actualizarResumenCompra);
  costoInput.addEventListener("input", actualizarResumenCompra);

  document.getElementById("form-compra").addEventListener("submit", async (e) => {
    e.preventDefault();
    const producto_id = productoSelect.value;
    const almacen_id = document.getElementById("compra-almacen").value;
    const cantidad = parseFloat(cantidadInput.value);
    const costo_unitario = parseFloat(costoInput.value);
    const pp = presentacionCompraActual();
    const submitBtn = e.target.querySelector("button[type='submit']");

    if (!(costo_unitario > 0)) {
      setMsg("msg-productos", "El costo debe ser mayor a 0.", false);
      return;
    }
    if (pp) {
      if (!Number.isInteger(cantidad) || cantidad < 1) {
        setMsg("msg-productos", "La cantidad de " + pp.presentaciones.nombre.toLowerCase() + " debe ser un número entero mayor a 0.", false);
        return;
      }
    } else if (!(cantidad > 0)) {
      setMsg("msg-productos", "La cantidad debe ser mayor a 0.", false);
      return;
    }

    submitBtn.disabled = true;
    const resultado = await ejecutarOperacion("compra", {
      p_producto_id: producto_id, p_almacen_id: almacen_id,
      p_cantidad: cantidad, p_costo_unitario: costo_unitario,
      p_presentacion_id: pp ? pp.presentacion_id : null,
      p_cantidad_presentacion: pp ? cantidad : null,
    });
    submitBtn.disabled = false;

    if (!resultado.ok) {
      setMsg("msg-productos", "No se pudo registrar la compra: " + explicarError(resultado.error, "registrar compra"), false);
      return;
    }
    e.target.reset();
    document.getElementById("compra-resumen").classList.add("hidden");
    if (resultado.offline) {
      setMsg("msg-productos", "✓ Guardada localmente — se sincronizará al recuperar conexión.", true);
      return;
    }
    setMsg("msg-productos", "Compra registrada, stock actualizado.", true);
    await refrescarStockYSelects();
  });
});
