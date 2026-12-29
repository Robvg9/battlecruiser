"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const M26_SOURCE = fs.readFileSync(
  path.join(__dirname, "..", "public", "js", "m26-ui-integridad.js"),
  "utf8"
);
const M171_SOURCE = fs.readFileSync(
  path.join(__dirname, "..", "public", "js", "hotfix-17-1-productos-import-flow-20260903.js"),
  "utf8"
);
const M75_SOURCE = fs.readFileSync(
  path.join(__dirname, "..", "public", "js", "m75-productos-ui-compacto.js"),
  "utf8"
);

function fixture() {
  const dom = new JSDOM(`<!doctype html><html><head></head><body>
    <section id="tab-productos" class="tab-panel">
      <form id="form-producto" class="inline-form">
        <input type="hidden" id="prod-editando-id" value="">
        <input id="prod-nombre" value="">
        <select id="prod-categoria"><option value="">Categoría</option><option value="cat-1">Bebidas</option></select>
        <input id="prod-unidad" type="hidden" value="unidad">
        <p id="bc-unidad-base-note">Unidad base: unidad. Los formatos mayoristas se configuran con factor de conversión.</p>
        <input id="prod-precio-normal" type="number" placeholder="Precio" value="">
        <input id="prod-precio-mayorista" type="number" value="">
        <input id="prod-formato-venta" type="text" value="">
        <input id="prod-formato-factor" type="number" value="">
        <div class="prod-imagen-campo"><input id="prod-imagen-input" type="file"></div>
        <fieldset id="prod-presentaciones-config"></fieldset>
        <section id="prod-inventario-mixto-settings"><input type="checkbox" id="prod-inventario-mixto"><div id="prod-variantes-editor" hidden><div id="prod-variantes-lista"></div><button type="button" id="prod-variante-agregar">Agregar sabor</button></div></section>
        <button type="submit" id="prod-submit-btn">Agregar producto</button>
        <button type="button" id="prod-cancelar-edicion" class="hidden">Cancelar edición</button>
      </form>
      <div class="productos-buscador-controles"><input id="productos-buscar"></div>
      <div id="lista-productos" class="lista"></div>
      <p id="msg-productos"></p>
    </section>
  </body></html>`, {
    url: "https://battlecruiser-products-modal.test/",
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  const { window } = dom;
  window.renderProductosLista = function () {};
  window.eval(M26_SOURCE);
  window.eval(M171_SOURCE);
  window.eval(M75_SOURCE);
  window.document.dispatchEvent(new window.Event("DOMContentLoaded", { bubbles: true }));
  return { dom, window, document: window.document };
}

async function waitFor(predicate, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return Boolean(predicate());
}

test("Productos: alta usa el modal M26 existente y no crea un segundo overlay", async (t) => {
  const c = fixture();
  t.after(() => c.dom.window.close());

  assert.ok(await waitFor(() => typeof c.window.__BC171_open === "function"),
    "el adaptador M17.1 debe conectarse al modal M26");
  assert.ok(await waitFor(() => c.document.getElementById("form-producto")?.dataset.bcLayoutV926 === "1"),
    "M26 debe montar el formulario después de que M75 limpie los controles heredados");
  const button = c.document.getElementById("bc-productos-agregar");
  const modal = c.document.getElementById("bc-product-modal");
  const form = c.document.getElementById("form-producto");

  assert.ok(button, "debe existir el botón nativo de Productos");
  assert.equal(button.textContent, "Registrar nuevo producto");
  assert.equal(c.document.querySelectorAll("#tab-productos button").length >= 1, true);
  assert.equal(c.document.getElementById("bc171-add"), null, "no debe crearse otro botón de alta");
  assert.equal(c.document.getElementById("bc171-overlay"), null, "no debe crearse un segundo overlay");
  assert.equal(form.parentElement.id, "bc-product-form-host", "el formulario debe permanecer dentro del host M26");
  const save = c.document.getElementById("prod-submit-btn");
  assert.ok(save, "M75 no debe borrar el submit heredado que M26 necesita para montar el formulario");
  assert.equal(save.type, "submit");
  assert.equal(save.textContent, "Guardar producto", "el texto inicial se normaliza a Guardar producto");
  assert.equal(save.closest("form"), form, "Guardar debe seguir asociado al formulario real");
  assert.equal(save.style.display, "inline-flex", "Guardar debe ser visible después del montaje del modal");
  assert.equal(save.hidden, false);
  assert.equal(save.classList.contains("hidden"), false);
  const productFields = [
    c.document.getElementById("prod-nombre"),
    c.document.getElementById("prod-categoria"),
    c.document.getElementById("prod-precio-normal"),
    c.document.querySelector(".prod-imagen-campo"),
    c.document.getElementById("bc-product-commercial-settings"),
    c.document.getElementById("prod-inventario-mixto-settings"),
    save
  ];
  for (let i = 0; i < productFields.length - 1; i += 1) {
    assert.ok(productFields[i].compareDocumentPosition(productFields[i + 1]) & c.window.Node.DOCUMENT_POSITION_FOLLOWING,
      "los campos deben presentarse en el orden solicitado");
  }
  assert.equal(c.document.getElementById("prod-inventario-mixto-settings").closest("form"), form,
    "el editor mixto debe permanecer dentro del formulario real");
  assert.equal(c.document.getElementById("prod-variantes-editor").hidden, true,
    "las variantes permanecen ocultas mientras la opción no esté activa");
  assert.ok(modal.classList.contains("hidden"), "el modal inicia cerrado");

  // Simula el clic humano real en el botón que M26 administra.
  button.click();
  assert.equal(modal.classList.contains("hidden"), false, "el modal nativo debe abrir sin bloquear la PWA");
  assert.equal(save.closest("form"), form);
  assert.equal(save.style.display, "inline-flex");
  assert.equal(save.type, "submit");
  const advancedPanel = c.document.getElementById("bc-product-commercial-panel");
  assert.ok(advancedPanel, "las opciones avanzadas deben existir");
  assert.equal(advancedPanel.hidden, true, "las opciones avanzadas comienzan cerradas");
  assert.equal(c.document.getElementById("prod-inventario-mixto-settings").closest("#bc-product-commercial-panel"), advancedPanel,
    "el control por sabores queda dentro de las opciones avanzadas");
  assert.equal(c.document.getElementById("bc-unidad-base-note"), null,
    "la explicación técnica de unidad base no debe aparecer en el alta");
  assert.equal(c.document.getElementById("prod-inventario-mixto-settings").closest("form"), form);
  assert.ok(form.querySelector(".prod-imagen-campo"), "la imagen debe estar en el formulario principal");
  const optionsToggle = c.document.getElementById("bc-product-commercial-toggle");
  assert.ok(optionsToggle, "las opciones avanzadas deben estar disponibles en un desplegable");
  assert.equal(optionsToggle.hidden, false);
  assert.equal(optionsToggle.getAttribute("aria-expanded"), "false");
  const modalCss = c.document.getElementById("bc-productos-simple-style").textContent;
  assert.match(modalCss, /max-height:calc\(100dvh - 24px\)/);
  assert.match(modalCss, /overflow-y:auto/);
  assert.match(modalCss, /position:sticky/);
  assert.equal(c.document.getElementById("bc171-overlay"), null);
  assert.equal(c.document.getElementById("form-producto"), form, "el mismo formulario debe conservarse");

  // M17.3 prepara el ID antes de abrir; abrir el modal no puede borrarlo.
  c.document.getElementById("prod-editando-id").value = "producto-edicion-77";
  c.document.getElementById("prod-nombre").value = "Producto de edición";
  assert.equal(c.window.__BC171_open(), true);
  assert.equal(c.document.getElementById("prod-editando-id").value, "producto-edicion-77");
  assert.equal(c.document.getElementById("bc-product-modal-title").textContent, "Editar producto");

  assert.equal(c.window.__BC171_close(), true);
  assert.equal(modal.classList.contains("hidden"), true, "el adaptador debe cerrar el mismo modal");
  assert.equal(form.parentElement.id, "bc-product-form-host");
});

