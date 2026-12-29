"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const migration = fs.readFileSync("supabase/migrations/20261121124129_transfer_whatsapp_inventory_count_audit.sql", "utf8");
const applyMigration = fs.readFileSync("supabase/migrations/20261217140852_inventory_audit_apply_correct_stock.sql", "utf8");
const inventoryUi = fs.readFileSync("public/js/inventario-auditoria.js", "utf8");
const transferUi = fs.readFileSync("public/js/movimiento-multiple.js", "utf8");
const offlineUi = fs.readFileSync("public/js/offline.js", "utf8");
const redirectsUi = fs.readFileSync("public/js/whatsapp-redirections.js", "utf8");
const app = fs.readFileSync("public/app.js", "utf8");
const sw = fs.readFileSync("public/service-worker.js", "utf8");
const index = fs.readFileSync("public/index.html", "utf8");
const mando = fs.readFileSync("public/js/mando.js", "utf8");
const styles = fs.readFileSync("public/style.css", "utf8");
const shareIdentityMigration = fs.readFileSync("supabase/migrations/20261222182209_transfer_share_product_identity.sql", "utf8");

test("physical audit is limited server-side to storage warehouses", () => {
  assert.match(migration, /v_almacen\.tipo\s*<>\s*'almacenamiento'/i);
  assert.match(migration, /auditoria_inventario_activa_id/);
  assert.match(migration, /before insert or update or delete on public\.stock/i);
  assert.match(migration, /for share/i);
  assert.match(inventoryUi, /w\.tipo === 'almacenamiento'/);
  assert.match(migration, /v_auditoria\.creado_por <> auth\.uid\(\)/);
  assert.match(migration, /public\.tiene_permiso\('auditoria','crear'\)/);
  const saveCounts = migration.match(/create or replace function public\.inventario_auditoria_guardar_conteos\([\s\S]*?\$function\$;/i)?.[0] || "";
  assert.match(saveCounts, /auth\.uid\(\) is null or not \([\s\S]*?public\.bc_actor_is_admin\(\)[\s\S]*?public\.tiene_permiso\('auditoria','crear'\)[\s\S]*?public\.tiene_permiso\('auditoria','editar_any'\)/i);
  assert.match(saveCounts, /v_auditoria\.creado_por <> auth\.uid\(\)[\s\S]*?not public\.bc_actor_is_admin\(\)[\s\S]*?not public\.tiene_permiso\('auditoria','editar_any'\)/i);
  assert.match(migration, /inventario_auditoria_cancelar\(\s*p_auditoria_id uuid,\s*p_motivo text/s);
  assert.match(inventoryUi, /id="inv-audit-cancel"/);
  assert.match(inventoryUi, /rpc\('inventario_auditoria_cancelar'/);
});

test("physical audit snapshots zero stock and distinguishes not-counted from zero", () => {
  assert.match(migration, /left join public\.stock/i);
  assert.match(migration, /coalesce\(s\.cantidad,\s*0\)/i);
  assert.match(migration, /cantidad_fisica numeric check \(cantidad_fisica >= 0\)/i);
  assert.match(migration, /cantidad_fisica is null/i);
  assert.match(inventoryUi, /placeholder="Sin contar"/);
  assert.match(inventoryUi, /type="number" min="0"/);
});

test("finishing a physical audit stays separate from applying stock corrections", () => {
  const auditFunctions = migration.match(/create or replace function public\.inventario_auditoria_[\s\S]*?\$function\$;/gi) || [];
  assert.equal(auditFunctions.length, 6, "the original audit API remains narrowly scoped");
  for (const fn of auditFunctions) {
    assert.doesNotMatch(fn, /update\s+public\.stock/i);
    assert.doesNotMatch(fn, /insert\s+into\s+public\.stock/i);
    assert.doesNotMatch(fn, /delete\s+from\s+public\.stock/i);
  }

  assert.match(applyMigration, /create or replace function public\.inventario_auditoria_aplicar\(/i);
  assert.match(applyMigration, /security definer[\s\S]*?set search_path = ''/i);
  assert.match(applyMigration, /v_auditoria\.creado_por <> v_uid[\s\S]*?public\.bc_actor_is_admin\(\)[\s\S]*?public\.tiene_permiso\('auditoria','editar_any'\)/i);
  assert.match(applyMigration, /stock_aplicado_en is not null[\s\S]*?ya_aplicado/i);
  assert.match(applyMigration, /coalesce\(s\.cantidad,0\) is distinct from l\.cantidad_sistema/i);
  assert.match(applyMigration, /for update of lc nowait/i);
  assert.match(applyMigration, /for update of s nowait/i);
  assert.match(applyMigration, /origen[\s\S]*?'ajuste_auditoria'/i);
  assert.match(applyMigration, /update public\.lotes_compra[\s\S]*?insert into public\.lotes_compra/i);
  assert.match(applyMigration, /set_config\('app\.bc_purchase_stock_write','on',true\)/i);
  assert.match(applyMigration, /update public\.inventario_auditorias[\s\S]*?stock_aplicado_por = v_uid/i);
  assert.match(applyMigration, /create table if not exists public\.inventario_auditoria_ajustes/i);
  assert.match(applyMigration, /inventario_auditoria_aplicacion_estado/);
  assert.match(applyMigration, /New active products were not part of the snapshot/);
  assert.match(inventoryUi, /finalizedWithDifferences && differences > 0/);
  assert.match(inventoryUi, /id="inv-audit-apply"/);
  assert.match(inventoryUi, /rpc\('inventario_auditoria_aplicar'/);
  assert.match(inventoryUi, /currentAudit\.stock_aplicado_en/);
  assert.match(inventoryUi, /inventario_auditoria_ajustes_detalle/);
  assert.match(inventoryUi, /Si el stock cambió desde que se hizo el conteo/);
});

test("transfer receiver is persisted through a backward-compatible atomic RPC extension", () => {
  assert.match(migration, /add column if not exists recibido_por uuid references public\.usuarios/i);
  assert.match(migration, /registrar_transferencia\(\s*p_origen_id uuid,\s*p_destino_id uuid,\s*p_lineas jsonb,\s*p_idempotency_key uuid,\s*p_recibido_por uuid/s);
  assert.match(migration, /public\.registrar_transferencia\(\s*p_origen_id,\s*p_destino_id,\s*v_lineas,\s*p_idempotency_key\s*\)/s);
  assert.match(transferUi, /if \(receiver\) payload\.p_recibido_por = receiver/);
  assert.match(transferUi, /listar_receptores_transferencia/);
});

test("WhatsApp receipt is available after durable local enqueue or confirmed online write", () => {
  assert.match(offlineUi, /📜 Entradas · /);
  assert.match(offlineUi, /Pendiente de sincronización con BattleCruiser/);
  assert.match(offlineUi, /link\.dataset\.bcWhatsappShare="transferencia"/);
  assert.match(offlineUi, /link\.dataset\.bcWhatsappText=text/);
  assert.doesNotMatch(offlineUi, /whatsapp:\/\/send\?text=/);
  assert.doesNotMatch(offlineUi, /web\.whatsapp\.com\/send\?text=/);
  assert.match(redirectsUi, /BcNativeWhatsApp/);
  assert.match(redirectsUi, /bc_whatsapp_redirects_get/);
  assert.match(offlineUi, /bcTransferReceiptText\(bcTransferDisplay\(op\),true\)/);
  assert.match(transferUi, /mostrarComprobante\(localData,transferenciaPendiente\)/);
  assert.match(transferUi, /await window\.bcAutoSyncQueue\('transferencia'\)/);
  assert.match(transferUi, /bcConsultarEstadoOperacionPendiente/);
  assert.doesNotMatch(transferUi, /mostrarComprobante\(localData,!!result\.offline\)/);
  assert.match(transferUi, /if\(receiverOwner\(\)===operationOwner && !result\.offline && result\.data\)/);
  assert.match(transferUi, /if \(receiver\) payload\.p_recibido_por = receiver/);
  assert.match(transferUi, /obtener_transferencia_compartir/);
  assert.match(offlineUi, /async function bcConsultarEstadoOperacionPendiente\(id\)/);
  assert.match(offlineUi, /async function bcRegistrarConfirmacionTransferenciaSincronizada\(operation, responseData\)/);
  assert.match(offlineUi, /transferSyncProofSaved = await bcRegistrarConfirmacionTransferenciaSincronizada\(op, data\)/);
  assert.match(offlineUi, /if \(op.tipo !== "transferencia" \|\| transferSyncProofSaved\)/);
  assert.match(offlineUi, /async function bcLeerConfirmacionTransferenciaSincronizada\(operationId\)/);
});

test("the WhatsApp transfer receipt identifies every product before replacing local content", () => {
  assert.match(shareIdentityMigration, /'producto_id',\s*tl\.producto_id/);
  assert.match(transferUi, /function comprobanteIncluyeTodasLasLineas\(data, expectedLines\)/);
  assert.match(transferUi, /data\.lineas\.length !== expectedLines\.length/);
  assert.match(transferUi, /await prepararMensajeCompartir\(result\.data, operationOwner, lineas\)/);
  assert.match(transferUi, /mov-transfer-receipt-preview/);
});

test("transfer picker shows the full operational catalog without stock-based filtering", () => {
  const picker = transferUi.slice(transferUi.indexOf("function renderTransferProductPicker()"), transferUi.indexOf("async function refrescarCatalogoPorAlmacenOrigen()"));
  assert.doesNotMatch(picker, /__BC_TRANSFER_PRODUCT_CATALOG_CONFIRMED__/);
  assert.doesNotMatch(picker, /filterByConfirmedStock/);
  assert.match(picker, /const rows = productos\(\)\.filter/);
  assert.match(picker, /return true/);
  assert.match(picker, /source && window\.__BC_TRANSFER_STOCK_CONFIRMED__ === true/);
  assert.match(picker, /source && window\.__BC_TRANSFER_STOCK_CONFIRMED__ === true/);
  assert.match(transferUi, /validarStock\(item\.producto_id, item\.cantidad, source\)/);
  assert.match(transferUi, /async function refrescarCatalogoPorAlmacenOrigen\(\)/);
  assert.match(transferUi, /Se muestra el catálogo completo hasta recuperar la conexión/);
  assert.match(transferUi, /Do not apply a stale online snapshot while in a real offline session/);
  assert.match(transferUi, /__BC_TRANSFER_STOCK_CONFIRMED__ = false/);
  assert.match(transferUi, /__BC_TRANSFER_STOCK_SNAPSHOT__ = null/);
  assert.match(transferUi, /reconciliarSeleccionTransferenciaConStock\(requestedSource\)/);
  assert.match(transferUi, /const optionalColumnsMissing = \/inventario_mixto/);
  assert.match(transferUi, /presentaciones\(nombre\)/);
});

test("audit log hides idempotency keys and exposes a separate physical-count view", () => {
  assert.doesNotMatch(mando, /idemp \+ /);
  assert.match(index, /mando-auditoria-vista-fisica/);
  assert.match(index, /mando-auditoria-fisica/);
  assert.match(app, /\["inventario-auditoria\.js","1\.2"\]/);
  assert.match(sw, /inventario-auditoria\.js\?v=1\.2/);
});

test("audit history uses readable activity cards instead of raw operation codes", () => {
  assert.match(mando, /function presentarRegistroAuditoria\(fila\)/);
  assert.match(mando, /bc-audit-entry__category/);
  assert.match(mando, /bc-audit-entry__actor-label/);
  assert.match(mando, /bc-audit-entry__status/);
  assert.match(mando, /Actualizaciones de producto/);
  assert.match(mando, /Requiere revisión/);
  assert.match(mando, /Referencia #/);
  assert.match(mando, /Lote #/);
  assert.doesNotMatch(mando, /escHtml\(f\.tipo \|\| ""\)/);
  assert.match(styles, /\.bc-audit-entry__title/);
  assert.match(styles, /@media \(max-width: 520px\)[\s\S]*?\.bc-audit-entry__meta/);
});

test("physical count selector is high-contrast and missing LIVE RPC is explained", () => {
  assert.match(inventoryUi, /\.inv-audit-start select\{background:linear-gradient/);
  assert.match(inventoryUi, /color:#211605!important/);
  assert.match(inventoryUi, /select option,\.inv-audit-start select optgroup/);
  assert.match(inventoryUi, /El conteo físico aún no está habilitado en Supabase LIVE/);
  assert.match(inventoryUi, /PGRST202/);
});
