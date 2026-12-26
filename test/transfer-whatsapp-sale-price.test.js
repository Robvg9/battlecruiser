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

test("server transfer receipt includes the current normal sale price for each product",()=>{
  assert.match(migration,/'precio_venta',\s*p\.precio_normal/);
});

test("WhatsApp text appends a sale-price label to every product line",()=>{
  const start=offline.indexOf("function bcTransferReceiptText(data, pending) {");
  const end=offline.indexOf("\nfunction bcTransferWhatsAppUrl",start);
  assert.ok(start>=0&&end>start,"WhatsApp transfer text formatter exists");
  const sandbox={
    bcPendingName:(value,fallback)=>String(value||fallback),
    Intl,Date
  };
  vm.runInNewContext(offline.slice(start,end)+"\nthis.format=bcTransferReceiptText;",sandbox);
  const message=sandbox.format({
    fecha:"2026-12-22T12:00:00Z",almacen:"Casa",recibe:"Adriana",
    lineas:[
      {nombre:"Refresco",cantidad:2,precio_venta:15.5},
      {nombre:"Galletas",cantidad:1,precio_venta:null}
    ]
  },false);
  assert.match(message,/- 2 Refresco · Precio de venta: 15,50 CUP/);
  assert.match(message,/- 1 Galletas · Precio de venta: no configurado/);
});

test("offline/local receipts use the retail catalog price, not a typed value",()=>{
  assert.match(movement,/lineas:lineas\.map\(l=>\{const product=productos\(\)\.find\(p=>String\(p\.id\)===String\(l\.producto_id\)\);const price=product\?\.precio_normal;/);
  assert.match(movement,/precio_venta:price==null\?null:Number\(price\)/);
});

test("the updated receipt assets are cache-busted together in the index and service worker",()=>{
  assert.match(index,/js\/offline\.js\?v=9\.5\.259/);
  assert.match(index,/bc7-jornada-inventory-mobile\.css\?v=20261225\.2/);
  assert.match(worker,/BC_SW_VERSION = "9\.5\.259"/);
  assert.match(worker,/js\/movimiento-multiple\.js\?v=20261225\.2/);
  assert.match(worker,/js\/bc7-jornada-ui\.js\?v=8\.16/);
});
