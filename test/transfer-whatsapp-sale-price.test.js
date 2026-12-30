"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const read=p=>fs.readFileSync(p,"utf8");

const offline=read("public/js/offline.js");
const movement=read("public/js/movimiento-multiple.js");
const index=read("public/index.html");
const worker=read("public/service-worker.js");
const migration=read("supabase/migrations/20261222123000_payroll_manual_discount_adjusts_monthly_balance_and_transfer_share_price.sql");
const redirectsMigration=read("supabase/migrations/20261229192043_whatsapp_group_redirections.sql");
const redirectsFixMigration=read("supabase/migrations/20261229192226_fix_whatsapp_redirect_set_validation.sql");
const redirectsMixedMigration=read("supabase/migrations/20261229203000_whatsapp_group_or_contact_destinations.sql");

test("server transfer receipt still includes current normal sale price per product",()=>{
  assert.match(migration,/'precio_venta',\s*p\.precio_normal/);
});

test("transfer message keeps only header, date, receiver, quantity, product and optional compact price",()=>{
  const start=offline.indexOf("function bcTransferReceiptText(data, pending) {");
  const end=offline.indexOf("\nfunction bcTransferWhatsAppUrl",start);
  assert.ok(start>=0&&end>start,"WhatsApp transfer text formatter exists");
  const sandbox={bcPendingName:(value,fallback)=>String(value||fallback),Intl,Date};
  vm.runInNewContext(offline.slice(start,end)+"\nthis.format=bcTransferReceiptText;",sandbox);
  const data={
    fecha:"2026-12-22T12:00:00Z",almacen:"Cafetería La Cueva",recibe:"Adriana",
    lineas:[
      {nombre:"Refresco",cantidad:2,precio_venta:15.5},
      {nombre:"Galletas",cantidad:1,precio_venta:null}
    ]
  };
  const message=sandbox.format(data,false);
  assert.match(message,/Entradas · Cafetería La Cueva/);
  assert.match(message,/Fecha:/);
  assert.match(message,/Recibe:/);
  assert.match(message,/- 2 Refresco \(\$15,5\)/);
  assert.match(message,/- 1 Galletas/);
  assert.doesNotMatch(message,/Precio de venta|CUP|15,50|\.00|no configurado/);
  assert.doesNotMatch(message,/Pendiente de sincronización/);

  const pending=sandbox.format(data,true);
  assert.match(pending,/🟡 Pendiente de sincronización con BattleCruiser/);
  assert.equal((pending.match(/Pendiente de sincronización/g)||[]).length,1);
});

test("offline queue stores sale-price snapshots only as local UI metadata",()=>{
  assert.match(movement,/precios_venta:lineas\.map\(item=>\{/);
  assert.match(movement,/precio_venta:uiSummary\.precios_venta\[i\]/);
  const builder=offline.slice(offline.indexOf("async function ejecutarOperacion("),offline.indexOf("\n  async function encolar",offline.indexOf("async function ejecutarOperacion(")));
  assert.match(builder,/precios_venta:/);
  assert.match(builder,/precios_venta:\(Array\.isArray\(uiSummary\.precios_venta\)/);
  assert.doesNotMatch(builder,/p_lineas[^;]*precio_venta/);
});

test("all WhatsApp share destinations are delegated to the redirect module",()=>{
  const redirect=read("public/js/whatsapp-redirections.js");
  assert.match(offline,/link\.dataset\.bcWhatsappShare="transferencia"/);
  assert.match(redirect,/data-share-wa/);
  assert.match(redirect,/data-bc7-report-whatsapp/);
  assert.match(redirect,/correcciones\.\*whatsapp/i);
  assert.match(redirect,/BcNativeWhatsApp/);
});

test("redirect settings are private and only RPCs expose permission-scoped access",()=>{
  assert.match(redirectsMigration,/CREATE TABLE IF NOT EXISTS private\.bc_whatsapp_redirect_settings/);
  assert.match(redirectsMigration,/ENABLE ROW LEVEL SECURITY/);
  assert.match(redirectsMigration,/REVOKE ALL ON TABLE private\.bc_whatsapp_redirect_settings FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(redirectsMigration,/public\.bc_actor_is_admin\(\)/);
  assert.match(redirectsMigration,/REVOKE ALL ON FUNCTION public\.bc_whatsapp_redirects_set\(jsonb\) FROM PUBLIC, anon/);
  assert.match(redirectsMigration,/GRANT EXECUTE ON FUNCTION public\.bc_whatsapp_redirects_get\(\) TO authenticated/);
});

test("PostgreSQL 17 setter validates object key count with jsonb_object_keys",()=>{
  assert.match(redirectsFixMigration,/SELECT count\(\*\)::integer[\s\S]*FROM jsonb_object_keys\(p_links\)/);
  assert.doesNotMatch(redirectsFixMigration,/jsonb_object_length/);
  assert.match(redirectsFixMigration,/CREATE OR REPLACE FUNCTION public\.bc_whatsapp_redirects_set\(p_links jsonb\)/);
});

test("the mixed redirect migration keeps admin-only access and supports private wa.me contacts",()=>{
  assert.ok(redirectsMixedMigration.includes("CREATE OR REPLACE FUNCTION public.bc_whatsapp_redirects_set(p_links jsonb)"));
  assert.ok(redirectsMixedMigration.includes("wa[.]me/[1-9][0-9]{7,14}"));
  assert.ok(redirectsMixedMigration.includes("public.bc_actor_is_admin()"));
  assert.ok(redirectsMixedMigration.includes("GRANT EXECUTE ON FUNCTION public.bc_whatsapp_redirects_set(jsonb) TO authenticated"));
});

test("the updated receipt assets and redirects module are cache-busted together",()=>{
  assert.match(index,/js\/offline\.js\?v=9\.5\.273/);
  assert.match(index,/js\/whatsapp-redirections\.js\?v=1\.1/);
  assert.match(worker,/BC_SW_VERSION = "9\.5\.273"/);
  assert.match(worker,/js\/offline\.js\?v=9\.5\.273/);
  assert.match(worker,/js\/whatsapp-redirections\.js\?v=1\.1/);
  assert.match(worker,/js\/movimiento-multiple\.js\?v=20261229\.1/);
  assert.match(worker,/js\/jornada-price-changes\.js\?v=1\.0\.18/);
  assert.match(worker,/js\/bc7-jornada-ui\.js\?v=8\.26/);
});
