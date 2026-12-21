"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const source = fs.readFileSync(
  path.join(__dirname, "..", "public", "js", "m-f8-trf-selects-preserve.js"),
  "utf8"
);

test("transfer picker keeps operational eligibility, preserves the current choice and fails closed", async () => {
  const dom = new JSDOM(
    '<!doctype html><body><select id="trf-producto"><option value="safe" selected>Safe item</option></select></body>',
    { runScripts: "outside-only", url: "https://battlecruiser.test/" }
  );
  try {
    const win = dom.window;
    const parentAllowed = {
      id: "mixed-parent-allowed",
      nombre: "Variant group",
      activo: true,
      inventario_mixto: true,
      restringida_por_edad: false,
      categorias: { nombre: "General", restringida_por_edad: false }
    };
    win._cache = {
      almacenes: [],
      productos: [
        {
          id: "safe",
          nombre: "Allowed item",
          activo: true,
          inventario_mixto: false,
          restringida_por_edad: false,
          categorias: { nombre: "General", restringida_por_edad: false }
        },
        {
          id: "safe-variant",
          nombre: "Allowed variant",
          activo: true,
          producto_padre_id: parentAllowed.id,
          restringida_por_edad: false,
          categorias: { nombre: "General", restringida_por_edad: false }
        },
        parentAllowed,
        {
          id: "product-restricted",
          nombre: "Restricted by product flag",
          activo: true,
          restringida_por_edad: true,
          categorias: { nombre: "General", restringida_por_edad: false }
        },
        {
          id: "category-restricted",
          nombre: "Restricted by category flag",
          activo: true,
          restringida_por_edad: false,
          categorias: { nombre: "Restricted", restringida_por_edad: true }
        },
        {
          id: "unknown-safety",
          nombre: "Unknown eligibility",
          activo: true,
          categorias: { nombre: "General", restringida_por_edad: false }
        },
        {
          id: "archived",
          nombre: "Archived item",
          activo: true,
          archivado_at: "2026-12-01T00:00:00Z",
          restringida_por_edad: false,
          categorias: { nombre: "General", restringida_por_edad: false }
        },
        {
          id: "inactive",
          nombre: "Inactive item",
          activo: false,
          restringida_por_edad: false,
          categorias: { nombre: "General", restringida_por_edad: false }
        },
        {
          id: "mixed-parent",
          nombre: "Catalog-only parent",
          activo: true,
          inventario_mixto: true,
          restringida_por_edad: false,
          categorias: { nombre: "General", restringida_por_edad: false }
        },
        {
          id: "restricted-parent",
          nombre: "Restricted variant parent",
          activo: true,
          inventario_mixto: true,
          restringida_por_edad: true,
          categorias: { nombre: "General", restringida_por_edad: false }
        },
        {
          id: "restricted-parent-variant",
          nombre: "Restricted parent variant",
          activo: true,
          producto_padre_id: "restricted-parent",
          restringida_por_edad: false,
          categorias: { nombre: "General", restringida_por_edad: false }
        }
      ]
    };
    win.productosOperativos = function (rows) {
      const byId = new Map(rows.map(p => [String(p.id), p]));
      return rows.filter(p => p && p.activo !== false && !p.archivado_at &&
        (!p.producto_padre_id || (byId.get(String(p.producto_padre_id)) || {}).inventario_mixto === true) &&
        (!p.inventario_mixto || !!p.producto_padre_id));
    };
    win.fillSelect = function (select, rows, valueKey, labelFn, keepFirst) {
      const first = keepFirst ? select.querySelector("option") : null;
      select.innerHTML = "";
      if (first) select.appendChild(first);
      rows.forEach(row => {
        const option = win.document.createElement("option");
        option.value = row[valueKey];
        option.textContent = labelFn(row);
        select.appendChild(option);
      });
    };
    win.actualizarStockTransferenciaUI = function () {};
    win.refrescarStockYSelects = async function () {
      win.fillSelect(
        win.document.getElementById("trf-producto"),
        win.productosOperativos(win._cache.productos),
        "id",
        p => p.nombre
      );
      return [];
    };

    win.eval(source);
    await win.refrescarStockYSelects();

    const select = win.document.getElementById("trf-producto");
    const values = Array.from(select.options).map(option => option.value);
    assert.deepEqual(values, ["", "safe", "safe-variant"]);
    assert.equal(select.value, "safe", "a still-valid previous choice must be retained");
    assert.equal(win.__BC_F8_TRF_SELECTS__, "F8.2");
  } finally {
    dom.window.close();
  }
});
