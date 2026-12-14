"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const vm=require("node:vm");
const source=fs.readFileSync("public/js/offline.js","utf8");
const permissions=fs.readFileSync("public/js/usuarios-permisos-rest.js","utf8");
const network=fs.readFileSync("public/js/network-core.js","utf8");
const code=source.slice(source.indexOf("async function ejecutarOperacion("),source.indexOf("async function recuperarOperacionesAtrapadasBajoBloqueo"));
const active=permissions.slice(permissions.indexOf("async function usuarioPuedeOperar("),permissions.indexOf("function sincronizarUsuarioIdParaOperaciones"));
function fixture({online=true,local=false,preview=false,save=true}={}) {
  let owner="qa-A",seq=0;const writes=[],calls=[],notifications=[],projection=[];
  const win={__BC_OFFLINE_AUTH__:local,__BC_PREVIEW_READ_ONLY__:preview,BC_NETWORK_TIMEOUT_MS:12000,
    __bcRefrescarProyeccionUiTrasOffline:()=>projection.push("refresh")};
  const ctx={window:win,navigator:{onLine:online},usuarioIdParaCola:()=>owner,
    usuarioPuedeOperar:async opts=>opts.localQueue===true,
    crypto:{randomUUID:()=>String(++seq)},RPC_POR_TIPO:{venta:"registrar_venta",transferencia:"registrar_transferencia"},
    crearOperacionPendiente:(tipo,payload,key)=>({id:"op",usuario_id:owner,tipo,payload,idempotency_key:key}),
    guardarOperacionPendiente:async op=>{if(!save)return null;writes.push(op);return op;},
    bcGuardarOperacionDeUsuario:async(op,original,allow)=>{assert.equal(op.usuario_id,original);assert.equal(allow,true);if(!save)return null;writes.push(op);return op;},
    refrescarOperacionesPendientesCache:async()=>{},bcNotificarCambioDatos:(...x)=>notifications.push(x),
    marcarConectividadReal:()=>{},tipoAuditableFrontend:()=>false,ETIQUETA_TIPO_OP:{},
    esErrorDeRed:e=>/fetch|NETWORK_TIMEOUT/i.test(String(e?.message||e)),
    client:{rpc:async(name,args)=>{calls.push({name,args,owner});return {data:{id:"ok"},error:null};}}
  };
  vm.runInNewContext(code,ctx);
  return {ctx,win,writes,calls,notifications,projection,setOwner:id=>{owner=id;},run:p=>ctx.ejecutarOperacion("venta",p)};
}
test("local verified offline and preview sessions enqueue without a network call, preserving caller key",async()=>{
  for(const opt of [{local:true},{preview:true},{online:false}]){
    const f=fixture(opt),r=await f.run({p_idempotency_key:"original-key"});
    assert.equal(r.ok,true);assert.equal(r.offline,true);assert.equal(f.calls.length,0);
    assert.equal(f.writes[0].usuario_id,"qa-A");assert.equal(f.writes[0].idempotency_key,"original-key");
    assert.equal(f.projection.length,1);
  }
});
test("failed IndexedDB persistence cannot be reported as a successful local operation",async()=>{
  const f=fixture({local:true,save:false}),r=await f.run({p_idempotency_key:"original"});
  assert.equal(r.ok,false);assert.equal(r.offline,false);assert.equal(f.notifications.length,0);
});
test("timeout after dispatch preserves the original owner and key, never the new user's queue",async()=>{
  const f=fixture();f.win.withNetworkTimeout=async send=>{await send();f.setOwner("qa-B");throw Error("NETWORK_TIMEOUT");};
  const r=await f.run({p_idempotency_key:"original"});
  assert.equal(r.ok,false);assert.equal(f.calls.length,1);assert.equal(f.calls[0].owner,"qa-A");
  assert.equal(f.calls[0].args.p_idempotency_key,"original");assert.equal(f.writes[0].usuario_id,"qa-A");
  assert.equal(f.writes[0].idempotency_key,"original");assert.equal(f.notifications.length,0);
});
test("account change during permission check never sends or queues the operation",async()=>{
  const f=fixture();f.ctx.usuarioPuedeOperar=async()=>{f.setOwner("qa-B");return true;};
  const r=await f.run({p_idempotency_key:"original"});
  assert.equal(r.ok,false);assert.equal(f.calls.length,0);assert.equal(f.writes.length,0);
});
test("offline queue permissions require the validated matching active snapshot without authorizing general writes",async()=>{
  const ctx={window:{__BC_OFFLINE_AUTH__:true,__BC_OFFLINE_AUTH_USER_ID__:"qa-A"},
    _usuarioActual:{id:"qa-A",activo:true},_usuarioActualId:"qa-A",_permisosCargaExitosa:true,
    contextoB3Disponible:()=>true,authReadyForAdminReads:()=>false,navigator:{onLine:false},
    client:{rpc:()=>{throw Error("no RPC permitted");}}};
  vm.runInNewContext(active,ctx);
  assert.equal(await ctx.usuarioPuedeOperar({localQueue:true}),true);
  assert.equal(await ctx.usuarioPuedeOperar(),false);
  ctx._usuarioActualId="qa-B";assert.equal(await ctx.usuarioPuedeOperar({localQueue:true}),false);
  ctx._usuarioActualId="qa-A";ctx._usuarioActual.activo=false;assert.equal(await ctx.usuarioPuedeOperar({localQueue:true}),false);
  ctx._usuarioActual.activo=true;ctx._permisosCargaExitosa=false;assert.equal(await ctx.usuarioPuedeOperar({localQueue:true}),false);
});
test("network-core no longer creates a competing write owner",()=>{
  assert.doesNotMatch(network,/window\.ejecutarOperacion\s*=/);
  assert.match(source,/window\.withNetworkTimeout\(send, window\.BC_NETWORK_TIMEOUT_MS/);
});

test("late active response from an old account cannot change the new account",async()=>{
  let done;const ctx={window:{},_usuarioActual:{id:"qa-A",activo:true},_usuarioActualId:"qa-A",
    contextoB3Disponible:()=>true,authReadyForAdminReads:()=>true,navigator:{onLine:true},
    client:{rpc:()=>new Promise(resolve=>{done=resolve;})}};
  vm.runInNewContext(active,ctx);
  const pending=ctx.usuarioPuedeOperar();
  ctx._usuarioActual={id:"qa-B",activo:false};ctx._usuarioActualId="qa-B";
  done({data:true,error:null});
  assert.equal(await pending,false);assert.equal(ctx._usuarioActual.activo,false);
});
test("failed RPC from a previous account cannot authorize the new account",async()=>{
  let fail;const ctx={window:{},_usuarioActual:{id:"qa-A",activo:true},_usuarioActualId:"qa-A",
    contextoB3Disponible:()=>true,authReadyForAdminReads:()=>true,navigator:{onLine:true},
    client:{rpc:()=>new Promise((_,reject)=>{fail=reject;})}};
  vm.runInNewContext(active,ctx);
  const pending=ctx.usuarioPuedeOperar();
  ctx._usuarioActual={id:"qa-B",activo:true};ctx._usuarioActualId="qa-B";
  fail(new Error("network"));
  assert.equal(await pending,false);
});

test("offline transfer retains recipient and idempotency key in the canonical queue",async()=>{
 const f=fixture({online:false});
 const payload={p_origen_id:"warehouse-a",p_destino_id:"warehouse-b",p_lineas:[{producto_id:"product",cantidad:2}],p_recibido_por:"receiver",p_idempotency_key:"key"};
 const r=await f.ctx.ejecutarOperacion("transferencia",payload,{origen:"Origen",destino:"Destino",recibe:"Receptora",productos:["Producto"]});
 assert.equal(r.ok,true);assert.equal(r.offline,true);
 assert.equal(f.calls.length,0);assert.equal(f.writes.length,1);
 assert.equal(f.writes[0].payload.p_recibido_por,"receiver");
 assert.equal(f.writes[0].ui_summary.recibe,"Receptora");
 assert.equal(f.writes[0].payload.ui_summary,undefined);
 assert.equal(f.writes[0].idempotency_key,"key");
});
test("online transfer persists before sync even when the backend never responds",async()=>{
  const f=fixture(), tasks=[];
  Object.assign(f.ctx,{
    _usuarioActual:{id:"qa-A",activo:true},_usuarioActualId:"qa-A",_permisosCargaExitosa:true,
    contextoB3Disponible:()=>true,authReadyForAdminReads:()=>true,
    setTimeout:fn=>tasks.push(fn),bcAutoSyncQueue:()=>{f.calls.push("sync");return new Promise(()=>{});}
  });
  vm.runInNewContext(active,f.ctx);
  const payload={p_idempotency_key:"one",p_lineas:[{producto_id:"juice",cantidad:27}]};
  const result=await f.ctx.ejecutarOperacion("transferencia",payload);
  assert.equal(result.offline,true);
  assert.equal(f.writes.length,1);
  assert.equal(f.writes[0].idempotency_key,"one");
  assert.deepEqual(f.calls,[]);
  assert.equal(tasks.length,1);
  tasks[0]();
  assert.deepEqual(f.calls,["sync"]);
  f.ctx._usuarioActual.activo=false;
  assert.equal((await f.ctx.ejecutarOperacion("transferencia",payload)).ok,false);
  assert.equal(f.writes.length,1);
});
test("failed transfer storage never starts synchronization",async()=>{
  const f=fixture({save:false});
  assert.equal((await f.ctx.ejecutarOperacion("transferencia",{})).ok,false);
  assert.equal(f.calls.length,0);
});

test("a loss before handover is durable and waits for a confirmed initial balance",async()=>{
  const f=fixture();
  f.ctx.RPC_POR_TIPO.baja_jornada="bc7_registrar_bajas_multiple_jornada";
  const payload={p_turno_sesion_id:"active",p_idempotency_key:"early",p_lineas:[{producto_id:"m",cantidad:1}]};
  const result=await f.ctx.ejecutarOperacion("baja_jornada",payload,{waitForInitial:true});
  assert.equal(result.offline,true);
  assert.equal(f.writes[0].waitForInitial,true);
  assert.equal(f.writes[0].payload.waitForInitial,undefined);
  assert.equal(f.calls.length,0);
});
