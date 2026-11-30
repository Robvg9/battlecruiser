"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const migration = fs.readFileSync("supabase/migrations/20261130140000_jornada_price_change_explicit_confirmation.sql", "utf8");
const ui = fs.readFileSync("public/js/jornada-price-changes.js", "utf8");

test("Backend rejects an inferred old-price sale unless the worker explicitly confirms it", () => {
  assert.match(migration, /SELECT x\.value,\(x\.value->>'cantidad'\)::numeric INTO v_item,v_counted/);
  assert.match(migration, /v_sold_before>0 AND coalesce\(\(v_item->>'confirmar_venta_precio_anterior'\)::boolean,false\) IS NOT TRUE/);
  assert.match(migration, /USING ERRCODE='23514'/);
  assert.match(migration, /registra la incidencia o corrige el conteo antes de continuar/);
  assert.match(migration, /SECURITY DEFINER/);
});

test("Price-change gate exposes a per-product old-price acknowledgement and sends it to the server", () => {
  assert.match(ui, /data-bc-jpc-confirm-wrap/);
  assert.match(ui, /data-bc-jpc-confirm-old/);
  assert.match(ui, /Confirmo que las /);
  assert.match(ui, /missingOldSaleConfirmation/);
  assert.match(ui, /confirmar_venta_precio_anterior: !!\(confirmBox&&confirmBox\.checked\)/);
  assert.match(ui, /p_conteos: counts\.map\(function \(item\) \{ return \{ producto_id: item\.producto_id, cantidad: Number\(item\.cantidad\), confirmar_venta_precio_anterior: item\.confirmar_venta_precio_anterior \}; \}\)/);
  assert.match(ui, /No se puede activar el precio: el conteo deja unidades faltantes/);
  assert.match(ui, /Si alguna fue rotura, merma o error de conteo/);
});

test("A new price cannot silently turn an unclassified stock difference into revenue", () => {
  const handler = ui.slice(ui.indexOf("async function confirmWorkerCount"), ui.indexOf("async function refreshPending"));
  assert.ok(handler.indexOf("missingOldSaleConfirmation") < handler.indexOf("workerBusy = true"));
  assert.ok(handler.indexOf("confirmar_venta_precio_anterior") < handler.indexOf("bc7_confirmar_cambios_precio_conteo"));
});

test("PostgreSQL 17 runner applies the guard before the existing live-shape price-change contract", () => {
  const runner = fs.readFileSync("test/step7-jornada-postgres-windows-ci.js", "utf8");
  const contract = fs.readFileSync("test/jornada-price-changes-contract.sql", "utf8");
  const migrationAt = runner.indexOf('applySql("supabase/migrations/20261130140000_jornada_price_change_explicit_confirmation.sql")');
  const contractAt = runner.indexOf('applySql("test/jornada-price-changes-contract.sql")', migrationAt);
  assert.ok(migrationAt >= 0 && contractAt > migrationAt, "PostgreSQL 17 must apply the confirmation migration before exercising the contract");
  assert.match(contract, /backend accepted missing old-price sale confirmation/);
  assert.match(contract, /confirmar_venta_precio_anterior',true/);
  assert.match(contract, /EXCEPTION WHEN check_violation/);
});
