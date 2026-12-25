// BattleCruiser F8.3 — Confirmar catálogo directo antes de llenar el selector.
(function () {
  "use strict";
  if (window.__BC_F8_TRF_SELECTS__ === "F8.3") return;
  window.__BC_F8_TRF_SELECTS__ = "F8.3";

  function activos(list) {
    return (list || []).filter(function (a) {
      return a && a.activo !== false;
    });
  }

  function preserveFill(selId, items, labelFn) {
    var el = document.getElementById(selId);
    if (!el || typeof fillSelect !== "function") return;
    var prev = el.value;
    fillSelect(el, items, "id", labelFn || function (x) { return x.nombre; }, true);
    if (prev && items.some(function (x) { return String(x.id) === String(prev); })) {
      el.value = prev;
    }
  }

  function categoriaDe(producto) {
    var category = producto && producto.categorias;
    return Array.isArray(category) ? (category[0] || null) : (category || null);
  }

  function filaPermitidaParaTransferir(producto, byId) {
    if (!producto || producto.activo === false || producto.archivado_at) return false;

    if (producto.producto_padre_id) {
      var parent = byId.get(String(producto.producto_padre_id));
      if (!parent || parent.activo === false || parent.archivado_at || parent.inventario_mixto !== true) return false;
    } else if (producto.inventario_mixto) {
      return false;
    }
    return true;
  }

  function productosTransferibles() {
    var all = typeof _cache !== "undefined" && Array.isArray(_cache.productos) ? _cache.productos : [];
    var byId = new Map(all.filter(Boolean).map(function (p) { return [String(p.id), p]; }));
    var operational = typeof productosOperativos === "function"
      ? productosOperativos(all)
      : all.filter(function (p) {
          return p && p.activo !== false && !p.archivado_at && (!p.inventario_mixto || !!p.producto_padre_id);
        });
    return operational.filter(function (p) { return filaPermitidaParaTransferir(p, byId); });
  }

  function replaceTransferProducts(items, previousValue, placeholderText) {
    var el = document.getElementById("trf-producto");
    if (!el) return;
    var previous = previousValue || el.value;
    el.innerHTML = "";
    var placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.disabled = true;
    placeholder.textContent = placeholderText || (items.length ? "Elegir producto…" : "No hay productos disponibles.");
    el.appendChild(placeholder);
    items.forEach(function (product) {
      var option = document.createElement("option");
      option.value = product.id;
      option.textContent = product.nombre;
      el.appendChild(option);
    });
    if (previous && items.some(function (p) { return String(p.id) === String(previous); })) {
      el.value = previous;
    } else {
      el.value = "";
    }
  }

  async function refrescarCatalogoTransferenciasOnline() {
    var online = navigator.onLine &&
      !(typeof window.estaRealmenteDesconectado === "function" && window.estaRealmenteDesconectado());
    if (!online) return false;
    try {
      if (typeof window.__BC_TRANSFER_PRODUCT_CATALOG_REFRESH__ === "function") {
        await window.__BC_TRANSFER_PRODUCT_CATALOG_REFRESH__();
      } else {
        var api = window.client || (typeof client !== "undefined" ? client : null);
        if (!api || typeof api.from !== "function") throw new Error("Cliente Supabase no disponible para actualizar el catálogo.");
        var result = await api.from("productos")
          .select("id, nombre, unidad, precio_normal, precio_mayorista, activo, imagen_url, categoria_id, presentacion_id, inventario_mixto, producto_padre_id, variante_nombre, archivado_at, archivado_por, motivo_archivo, presentaciones(nombre)")
          .order("nombre");
        if (result && result.error) throw result.error;
        if (!result || !Array.isArray(result.data)) throw new Error("Supabase no devolvió un catálogo de productos válido.");
        // Cargar categorias y unir
        var categoriasResult = await api.from("categorias").select("id, nombre").eq("activo", true);
        var categoriasMap = {};
        if (categoriasResult.data && Array.isArray(categoriasResult.data)) {
          categoriasResult.data.forEach(function(cat) { categoriasMap[cat.id] = cat; });
        }
        var productosConCategorias = result.data.map(function(p) {
          var categoria = p.categoria_id && categoriasMap[p.categoria_id] ? { nombre: categoriasMap[p.categoria_id].nombre } : null;
          return Object.assign({}, p, { categorias: categoria });
        });
        _cache.productos = productosConCategorias;
        window.__BC_TRANSFER_PRODUCT_CATALOG_CONFIRMED__ = true;
        window.__BC_TRANSFER_PRODUCT_CATALOG_ERROR__ = null;
      }
      return true;
    } catch (error) {
      window.__BC_TRANSFER_PRODUCT_CATALOG_CONFIRMED__ = false;
      window.__BC_TRANSFER_PRODUCT_CATALOG_ERROR__ = error && error.message ? error.message : "No se pudo confirmar el catálogo actualizado.";
      throw error;
    }
  }

  function patchRefrescarAlmacenes() {
    if (typeof refrescarAlmacenes !== "function" || refrescarAlmacenes.__bcF8) return;
    var orig = refrescarAlmacenes;
    window.refrescarAlmacenes = async function () {
      var r = await orig.apply(this, arguments);
      try {
        var list = activos(typeof _cache !== "undefined" ? _cache.almacenes : r);
        preserveFill("trf-origen", list);
        preserveFill("trf-destino", list);
        if (typeof actualizarStockTransferenciaUI === "function") actualizarStockTransferenciaUI();
      } catch (e) {}
      return r;
    };
    window.refrescarAlmacenes.__bcF8 = true;
  }

  function patchRefrescarStockYSelects() {
    if (typeof refrescarStockYSelects !== "function" || refrescarStockYSelects.__bcF8) return;
    var orig = refrescarStockYSelects;
    window.refrescarStockYSelects = async function () {
      var prevProd = (document.getElementById("trf-producto") || {}).value;
      var r = await orig.apply(this, arguments);
      try {
        await refrescarCatalogoTransferenciasOnline();
        var online = navigator.onLine &&
          !(typeof window.estaRealmenteDesconectado === "function" && window.estaRealmenteDesconectado());
        if (online && window.__BC_TRANSFER_PRODUCT_CATALOG_CONFIRMED__ !== true) {
          throw new Error(window.__BC_TRANSFER_PRODUCT_CATALOG_ERROR__ || "No se pudo confirmar el catálogo actualizado desde Supabase.");
        }
        replaceTransferProducts(productosTransferibles(), prevProd);
        if (typeof actualizarStockTransferenciaUI === "function") actualizarStockTransferenciaUI();
      } catch (e) {
        replaceTransferProducts([], "", "No se pudo confirmar el catálogo. Vuelve a intentarlo.");
        if (typeof setMsg === "function") setMsg("msg-transferencias", "No se pudo confirmar el catálogo actualizado desde Supabase. No se utilizará una lista local antigua.", false);
        if (typeof actualizarStockTransferenciaUI === "function") actualizarStockTransferenciaUI();
        console.warn("[BattleCruiser] No se pudo confirmar el catálogo operativo de transferencias.", e);
      }
      return r;
    };
    window.refrescarStockYSelects.__bcF8 = true;
  }

  function boot() {
    patchRefrescarAlmacenes();
    patchRefrescarStockYSelects();
  }
  boot();
  setTimeout(boot, 400);
  setTimeout(boot, 1200);
})();
