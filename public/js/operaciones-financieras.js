// BattleCruiser — M21 Finanzas operativas
(function(){
  'use strict';
  const ID='finanzas-operativas';
  const esc=v=>typeof escHtml==='function'?escHtml(v):String(v??'').replace(/[&<>"']/g,s=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s]));
  const key=()=>crypto.randomUUID();
  const productos=()=>Array.isArray(window._cache?.productos)?window._cache.productos:[];
  const almacenes=()=>Array.isArray(window._cache?.almacenes)?window._cache.almacenes.filter(a=>a.activo!==false):[];
  const rpc=async(name,params)=>{const r=await client.rpc(name,params||{});if(r.error)throw r.error;return r.data};
  const can=(s,a)=>typeof tienePermiso==='function'&&tienePermiso(s,a);
  const money=v=>typeof window.money==='function'?window.money(v):Number(v||0).toFixed(2);
  function ensureFinanceCardStyles(){
    if(document.getElementById('bc-finance-history-style'))return;
    const style=document.createElement('style');style.id='bc-finance-history-style';
    style.textContent='.bc-finance-legend{display:flex;flex-wrap:wrap;gap:7px;margin:8px 0 14px}.bc-finance-legend>span{display:flex;align-items:center;gap:6px;padding:6px 9px;border:1px solid rgba(212,176,92,.2);border-radius:999px;background:rgba(10,22,19,.2);font-size:.78rem}.bc-finance-legend b{color:var(--gold-bright,var(--gold))}.bc-finance-history-card{display:grid;gap:7px;margin:7px 0;padding:11px 12px;border:1px solid rgba(212,176,92,.18);border-radius:11px;background:var(--stone-2,#1a3830)}.bc-finance-history-head{display:flex;justify-content:space-between;align-items:center;gap:10px}.bc-finance-history-head strong{font-variant-numeric:tabular-nums;white-space:nowrap}.bc-finance-history-card p{margin:0;overflow-wrap:anywhere}.bc-finance-history-title{font-weight:700}.bc-finance-history-meta{display:flex;flex-wrap:wrap;gap:5px 12px;color:var(--mist,#c9c0a8);font-size:.78rem}.bc-finance-history-badge{display:inline-flex;align-items:center;padding:4px 8px;border-radius:999px;background:rgba(201,192,168,.14);font-size:.74rem;font-weight:750}.bc-finance-history-badge.is-in{color:#9fd2aa;background:rgba(90,160,112,.16)}.bc-finance-history-badge.is-out{color:#f0b1a8;background:rgba(196,73,69,.14)}.bc-finance-history-badge.is-annulled{color:#f0b1a8;background:rgba(196,73,69,.18);border:1px solid rgba(196,73,69,.35)}.bc-finance-history-card.is-annulled{border-color:rgba(196,73,69,.35)}.bc-finance-history-annulment{color:#f0b1a8}.bc-finance-history-card details{border-top:1px solid rgba(212,176,92,.12);padding-top:6px}.bc-finance-history-card summary{cursor:pointer;color:var(--gold-bright,var(--gold));font-size:.79rem;font-weight:700}.bc-finance-history-lines{display:grid;gap:5px;margin:8px 0 0;padding-left:18px;font-size:.82rem}.bc-finance-history-detail{color:var(--mist,#c9c0a8);font-size:.76rem}.bc-finance-history-card .bc-finance-history-date{color:var(--mist,#c9c0a8);font-size:.76rem}body.bc-theme-light .bc-finance-history-card{background:#f5f3ec;border-color:#c8bea8}body.bc-theme-light .bc-finance-history-meta,body.bc-theme-light .bc-finance-history-detail,body.bc-theme-light .bc-finance-history-date{color:#586157}';
    style.textContent += '.bc-finance-history-actions{display:flex;justify-content:flex-end;padding-top:2px}.bc-finance-history-annul{min-height:36px;padding:7px 11px;border:1px solid rgba(210,95,85,.4);border-radius:8px;background:rgba(150,45,40,.12);color:#f0b1a8;font-size:.76rem;font-weight:750;cursor:pointer}.bc-finance-history-annul:disabled{opacity:.55;cursor:wait}';
    document.head.appendChild(style);
  }

  function ensure(){
    ensureFinanceCardStyles();
    const tab=document.getElementById('tab-operacion');
    if(!tab||document.getElementById(ID))return;
    if(!(can('reinversiones','crear')||can('gastos','crear')||can('gastos','editar_any')||can('auditoria','editar_any')))return;
    const b=document.createElement('div');b.className='cc-bloque';b.id=ID;
    b.innerHTML=`<h3>💰 Operaciones de caja e inventario</h3><div class="bc-finance-legend" aria-label="Resumen de operaciones"><span><b>Gasto</b><small>sale dinero</small></span><span><b>Baja</b><small>sale producto</small></span><span><b>Reinversión</b><small>dinero → inventario</small></span></div><div id="fin-gasto-wrap"></div><div id="fin-salida-wrap"></div><form id="form-reinversion" class="inline-form"><h4>🟢 Reinversión</h4><select id="rein-almacen" required><option value="" disabled selected hidden>Almacén</option></select><input id="rein-proveedor" placeholder="Proveedor (opcional)"><div id="rein-lineas" class="lista"></div><div class="btn-row"><button type="button" id="rein-add">+ Agregar producto</button><button type="submit">Registrar reinversión</button></div><p class="msg" id="rein-msg"></p></form><div class="cc-bloque" id="fin-historial"><h4>📒 Movimientos de caja</h4><div class="lista" id="fin-caja-lista"><p class="lista-estado">Cargando…</p></div><h4>📦 Reinversiones recientes</h4><div class="lista" id="fin-reinv-lista"><p class="lista-estado">Cargando…</p></div></div>`;
    tab.insertBefore(b,tab.firstChild);
    const reinvList=document.getElementById('fin-reinv-lista');
    if(reinvList && reinvList.dataset.bcAnnulBound!=='1'){
      reinvList.dataset.bcAnnulBound='1';
      reinvList.addEventListener('click',handleReinvestmentAnnulClick);
    }
    const alm=document.getElementById('rein-almacen');alm.innerHTML='<option value="" disabled selected hidden>Almacén</option>'+almacenes().map(a=>`<option value="${esc(a.id)}">${esc(a.nombre)}</option>`).join('');
    document.getElementById('rein-add').onclick=addLine;
    document.getElementById('form-reinversion').onsubmit=submit;
    addLine();
    ensureGasto();
  }

  function ensureGasto(){
    const host=document.getElementById('fin-gasto-wrap');
    if(!host||document.getElementById('form-gasto-operativo'))return;
    if(!can('gastos','crear'))return;
    const old=document.querySelectorAll('#admin-solicitudes form');
    old.forEach(f=>{const h=f.querySelector('h4');if(h&&/Gasto/i.test(h.textContent))f.style.display='none'});
    host.innerHTML=`<form id="form-gasto-operativo" class="inline-form"><h4>💸 Gasto</h4><input id="fin-g-concepto" placeholder="Motivo / concepto" required><input id="fin-g-monto" type="number" min="0.01" step="0.01" placeholder="Cantidad de dinero" required><input id="fin-g-desc" placeholder="Descripción (opcional)"><select id="fin-g-almacen"><option value="" disabled selected hidden>Almacén (opcional)</option></select><button type="submit">Enviar a aprobación</button><p class="msg" id="fin-g-msg"></p></form>`;
    document.getElementById('fin-g-almacen').innerHTML='<option value="" disabled selected hidden>Almacén (opcional)</option>'+almacenes().map(a=>`<option value="${esc(a.id)}">${esc(a.nombre)}</option>`).join('');
    document.getElementById('form-gasto-operativo').onsubmit=submitGasto;
  }

  async function submitGasto(e){
    e.preventDefault();const msg=document.getElementById('fin-g-msg');
    try{
      await rpc('crear_gasto',{p_concepto:document.getElementById('fin-g-concepto').value,p_monto:Number(document.getElementById('fin-g-monto').value),p_descripcion:document.getElementById('fin-g-desc').value||null,p_almacen_id:document.getElementById('fin-g-almacen').value||null,p_idempotency_key:key()});
      e.target.reset();msg.textContent='✓ Gasto enviado a aprobación. No descuenta caja hasta ser aprobado.';
      if(typeof refrescarAprobacionesAdmin==='function')refrescarAprobacionesAdmin();
      await refrescarFinanzas();
    }catch(err){msg.textContent='No se pudo registrar: '+(err.message||err)}
  }

  function productOptions(){const rows=productos();const operational=typeof productosOperativos==='function'?productosOperativos(rows):rows.filter(p=>p.activo!==false&&(!p.inventario_mixto||!!p.producto_padre_id));return '<option value="" disabled selected hidden>Producto</option>'+operational.filter(p=>p.activo!==false).map(p=>`<option value="${esc(p.id)}">${esc(p.nombre)}</option>`).join('')}
  function addLine(){const host=document.getElementById('rein-lineas');if(!host)return;const row=document.createElement('div');row.className='rep-fila rein-linea';row.innerHTML=`<select class="rein-prod" required>${productOptions()}</select><select class="rein-pres"><option value="" disabled selected hidden>Unidad base</option></select><input class="rein-qty" type="number" min="0.001" step="any" placeholder="Cantidad" required><input class="rein-cost" type="number" min="0.01" step="0.01" placeholder="Costo total" required><button type="button" class="cc-accion rein-del">×</button>`;host.appendChild(row);row.querySelector('.rein-prod').onchange=()=>loadPres(row);row.querySelector('.rein-del').onclick=()=>{if(host.children.length>1)row.remove()};}
  async function loadPres(row){const prod=row.querySelector('.rein-prod').value,pres=row.querySelector('.rein-pres');pres.innerHTML='<option value="" disabled selected hidden>Unidad base</option>';if(!prod)return;try{const data=await withCache('asociaciones:'+prod,()=>client.from('producto_presentaciones').select('id,factor,activo,presentacion_id,presentaciones(nombre)').eq('producto_id',prod).eq('activo',true).order('created_at'));(data||[]).forEach(x=>{const o=document.createElement('option');o.value=x.presentacion_id;o.textContent=(x.presentaciones?.nombre||'Presentación')+' × '+x.factor;pres.appendChild(o)});}catch(e){console.warn('[Battlecruiser] presentaciones reinversion',e)}}

  async function submit(e){
    e.preventDefault();const msg=document.getElementById('rein-msg');msg.textContent='';const almacen=document.getElementById('rein-almacen').value,rows=[...document.querySelectorAll('#rein-lineas .rein-linea')];
    if(!almacen){msg.textContent='Selecciona un almacén.';return}
    const lineas=[];for(const row of rows){const producto_id=row.querySelector('.rein-prod').value,presentacion_id=row.querySelector('.rein-pres').value||null,cantidad=Number(row.querySelector('.rein-qty').value),costo=Number(row.querySelector('.rein-cost').value);if(!producto_id||!(cantidad>0)||!(costo>0)){msg.textContent='Completa correctamente todas las líneas.';return}lineas.push({producto_id,presentacion_id,cantidad_presentacion:presentacion_id?cantidad:null,cantidad_base:presentacion_id?null:cantidad,costo_total:costo})}
    try{await rpc('registrar_reinversion_multiple',{p_almacen_id:almacen,p_proveedor:document.getElementById('rein-proveedor').value||null,p_fecha:new Date().toISOString(),p_lineas:lineas,p_idempotency_key:key()});document.getElementById('form-reinversion').reset();document.getElementById('rein-lineas').innerHTML='';addLine();msg.textContent='✓ Reinversión registrada: inventario ↑, costo unitario calculado y caja ↓.';await refrescarFinanzas();}catch(err){msg.textContent='No se pudo registrar: '+(err.message||err)}}

  function financeDate(value){
    if(!value)return '—';
    try{return new Date(value).toLocaleString('es-ES',{dateStyle:'short',timeStyle:'short'})}catch(_){return String(value)}
  }
  function cashHistoryCard(m){
    const direction=String(m.direccion||'').toLowerCase();
    const kind=direction==='entrada'?'is-in':direction==='salida'?'is-out':'';
    const directionLabel=direction==='entrada'?'Entrada':direction==='salida'?'Salida':(m.direccion||'Movimiento');
    return `<article class="bc-finance-history-card"><div class="bc-finance-history-head"><span class="bc-finance-history-badge ${kind}">${esc(m.tipo||'Movimiento')} · ${esc(directionLabel)}</span><strong>${money(m.monto)} CUP</strong></div><p class="bc-finance-history-title">${esc(m.concepto||'Sin concepto')}</p><div class="bc-finance-history-meta"><span>${esc(m.almacen_nombre||'Almacén')}</span><span class="bc-finance-history-date">${esc(financeDate(m.fecha))}</span></div><details><summary>Ver registro</summary><p class="bc-finance-history-detail">${esc(m.creado_nombre||'Usuario no disponible')}</p></details></article>`;
  }
  function reinvestmentHistoryCard(r){
    const lines=Array.isArray(r.lineas)?r.lineas:[];
    const status=String(r.estado||'APROBADA').trim().toUpperCase();
    const annulled=status==='ANULADA';
    const badgeClass=annulled?' is-annulled':status==='APROBADA'?' is-approved':'';
    const badgeLabel=annulled?'ANULADA':status==='APROBADA'?'APROBADA':status||'SIN ESTADO';
    const detail=lines.map(l=>`<li>${esc(l.producto_nombre||'Producto')} · ${esc(l.cantidad_base)} u · ${money(l.costo_total)} CUP</li>`).join('');
    const annulmentInfo=annulled
      ? '<p class="bc-finance-history-detail bc-finance-history-annulment"><strong>Operación anulada:</strong> no computa como reinversión aprobada. El registro original se conserva para auditoría.</p>'
        +(r.anulada_en?'<p class="bc-finance-history-detail">Anulada: '+esc(financeDate(r.anulada_en))+'</p>':'')
        +(r.anulacion_motivo?'<p class="bc-finance-history-detail"><strong>Motivo:</strong> '+esc(r.anulacion_motivo)+'</p>':'')
      : '';
    const annulAction=!annulled&&status==='APROBADA'&&canAnnulReinvestment()
      ? '<div class="bc-finance-history-actions"><button type="button" class="bc-finance-history-annul" data-fin-reinv-annul="'+esc(r.id)+'">Anular reinversión</button></div>'
      : '';
    return `<article class="bc-finance-history-card${annulled?' is-annulled':''}"><div class="bc-finance-history-head"><span class="bc-finance-history-badge${badgeClass}">${esc(badgeLabel)}</span><strong>${money(r.total)} CUP</strong></div><p class="bc-finance-history-title">${esc(r.almacen_nombre||'Almacén')} · ${esc(r.proveedor||'Sin proveedor')}</p><div class="bc-finance-history-meta"><span>${esc(r.usuario_nombre||'Usuario no disponible')}</span><span class="bc-finance-history-date">${esc(financeDate(r.fecha))}</span></div>${annulmentInfo}${annulAction}<details><summary>Ver productos · ${lines.length}</summary>${detail?'<ul class="bc-finance-history-lines">'+detail+'</ul>':'<p class="bc-finance-history-detail">Sin líneas de producto.</p>'}</details></article>`;
  }

  function canAnnulReinvestment(){
    // La UI solo ofrece la acción a quienes tienen permiso administrativo de edición;
    // el RPC vuelve a validar bc_actor_is_admin() antes de tocar caja o inventario.
    return can('reinversiones','editar_any');
  }
  async function handleReinvestmentAnnulClick(event){
    const button=event.target&&event.target.closest?event.target.closest('[data-fin-reinv-annul]'):null;
    if(!button)return;
    event.preventDefault();
    if(!canAnnulReinvestment()){
      alert('Esta acción está reservada a Administración.');
      return;
    }
    if(!navigator.onLine){
      alert('Necesitas conexión para anular una reinversión y verificar su compensación en caja e inventario.');
      return;
    }
    const reinversionId=String(button.dataset.finReinvAnnul||'').trim();
    if(!reinversionId)return;
    const card=button.closest('.bc-finance-history-card');
    const detail=card?.querySelector('.bc-finance-history-title')?.textContent?.trim()||'esta reinversión';
    if(!window.confirm('Vas a anular '+detail+'. BattleCruiser intentará retirar del inventario las unidades de esta operación y compensar la salida original de caja. El registro quedará conservado en el historial. ¿Continuar?'))return;
    const reason=window.prompt('Escribe el motivo de la anulación (mínimo 12 caracteres):','Registro duplicado; no pertenece a esta jornada.');
    if(reason===null)return;
    const cleanReason=String(reason).trim();
    if(cleanReason.length<12){
      alert('El motivo debe tener al menos 12 caracteres. No se realizó ningún cambio.');
      return;
    }
    button.disabled=true;
    const oldLabel=button.textContent;
    button.textContent='Anulando…';
    try{
      const result=await rpc('bc7_anular_reinversion_jornada',{
        p_reinversion_id:reinversionId,
        p_motivo:cleanReason
      });
      if(!result||result.ok!==true||result.estado!=='ANULADA'){
        throw new Error('El servidor no confirmó la anulación. Actualiza el historial antes de repetir la acción.');
      }
      await refrescarFinanzas();
      alert(result.ya_anulada
        ? 'BattleCruiser confirmó que esta reinversión ya estaba anulada.'
        : 'Reinversión anulada. Se compensaron caja e inventario y el registro quedó en el historial.');
    }catch(error){
      button.disabled=false;
      button.textContent=oldLabel;
      alert('No se pudo anular la reinversión: '+(error?.message||error));
    }
  }

  async function refrescarFinanzas(){
    const caja=document.getElementById('fin-caja-lista'),reinv=document.getElementById('fin-reinv-lista');if(!caja||!reinv||!navigator.onLine)return;
    try{
      const [movs,rs]=await Promise.all([rpc('listar_movimientos_caja',{p_limite:20,p_offset:0}),rpc('listar_reinversiones_historial',{p_limite:10,p_offset:0})]);
      caja.innerHTML=(Array.isArray(movs)&&movs.length)?movs.map(cashHistoryCard).join(''):'<p class="lista-estado">No hay movimientos de caja registrados.</p>';
      reinv.innerHTML=(Array.isArray(rs)&&rs.length)?rs.map(reinvestmentHistoryCard).join(''):'<p class="lista-estado">No hay reinversiones registradas.</p>';
    }catch(e){caja.innerHTML='<p class="lista-estado">No se pudo cargar el historial de caja.</p>';reinv.innerHTML='<p class="lista-estado">No se pudo cargar el historial de reinversiones.</p>'}
  }

  async function ensureCatalogs(){
    const api=window.client || (typeof client!=='undefined'?client:null);
    if(!api||!api.auth||typeof api.auth.getSession!=='function')return {products:[],warehouses:[]};
    try{const sessionPack=await api.auth.getSession();if(!sessionPack||sessionPack.error||!sessionPack.data||!sessionPack.data.session||!sessionPack.data.session.user)return {products:[],warehouses:[]};}catch(_){return {products:[],warehouses:[]};}
    let catalogReady=true;
    try {
      if(typeof window.bcRefrescarCatalogosOperativos==='function') {
        catalogReady=await window.bcRefrescarCatalogosOperativos(true,true);
      } else {
        const api=window.client || (typeof client!=='undefined'?client:null);
        if(api && typeof api.from==='function') {
          const results=await Promise.all([
            api.from('productos').select('id,nombre,unidad,precio_normal,precio_mayorista,activo,imagen_url,categoria_id,presentacion_id,inventario_mixto,producto_padre_id,variante_nombre,presentaciones(nombre)').order('nombre'),
            api.from('almacenes').select('id,nombre,tipo,activo').order('nombre'),
            api.from('categorias').select('id,nombre').eq('activo', true)
          ]);
          if(results[0].error)throw results[0].error;
          if(results[1].error)throw results[1].error;
          if(!window._cache)window._cache={};
          // Unir categorias con productos
          var productos=Array.isArray(results[0].data)?results[0].data:[];
          var categorias=Array.isArray(results[2].data)?results[2].data:[];
          var categoriasMap={};
          categorias.forEach(function(cat){categoriasMap[cat.id]=cat;});
          productos=productos.map(function(p){
            var categoria=p.categoria_id&&categoriasMap[p.categoria_id]?{nombre:categoriasMap[p.categoria_id].nombre}:null;
            return Object.assign({},p,{categorias:categoria});
          });
          window._cache.productos=productos;
          window._cache.almacenes=Array.isArray(results[1].data)?results[1].data:[];
        } else {
          const tasks=[];
          if(typeof window.refrescarProductos==='function')tasks.push(Promise.resolve().then(()=>window.refrescarProductos()));
          if(typeof window.refrescarAlmacenes==='function')tasks.push(Promise.resolve().then(()=>window.refrescarAlmacenes()));
          const results=await Promise.allSettled(tasks);
          const failed=results.find(x=>x.status==='rejected');
          if(failed)throw failed.reason;
        }
      }
    } catch(error) {
      catalogReady=false;
      console.warn('[BattleCruiser] No se pudieron actualizar desde Supabase los catálogos de Operaciones financieras:',error);
    }
    return catalogReady
      ? {products:productos().filter(p=>p&&p.activo!==false),warehouses:almacenes()}
      : {products:[],warehouses:[]};
  }

  function refreshSelectors(){
    const stores=almacenes(),productsHtml=productOptions();
    ['rein-almacen','sal-almacen','fin-g-almacen'].forEach(id=>{
      const select=document.getElementById(id);if(!select)return;
      const value=select.value;const optional=id==='fin-g-almacen';
      select.innerHTML='<option value="" disabled selected hidden>'+(optional?'Almacén (opcional)':'Almacén')+'</option>'+stores.map(a=>'<option value="'+esc(a.id)+'">'+esc(a.nombre)+'</option>').join('');
      if(stores.some(a=>String(a.id)===String(value)))select.value=value;
    });
    document.querySelectorAll('#rein-lineas .rein-prod').forEach(select=>{
      const value=select.value;select.innerHTML=productsHtml;
      if(Array.from(select.options).some(o=>o.value===value))select.value=value;
    });
  }

  function operationsVisible(){
    const tab=document.getElementById('tab-operacion');
    return !!(tab&&tab.classList.contains('visible'));
  }
  async function start(){
    if(!operationsVisible()||window.__bcFinanzasLoading)return;
    if(!(can('reinversiones','crear')||can('gastos','crear')||can('gastos','editar_any')||can('auditoria','editar_any')))return;
    window.__bcFinanzasLoading=true;
    try{
      const catalogs=await ensureCatalogs();
      if(!operationsVisible())return;
      if(!catalogs.products.length||!catalogs.warehouses.length){
        const tab=document.getElementById('tab-operacion');
        if(tab){
          let warning=tab.querySelector('#fin-catalog-warning');
          if(!warning){warning=document.createElement('p');warning.id='fin-catalog-warning';warning.className='msg';tab.insertBefore(warning,tab.firstChild)}
          warning.textContent='No se pudieron cargar los productos o almacenes activos. Actualiza los catálogos antes de registrar una operación de inventario.';
        }
        return;
      }
      const warning=document.getElementById('fin-catalog-warning');if(warning)warning.remove();
      if(!operationsVisible())return;
      ensure();ensureGasto();refreshSelectors();await refrescarFinanzas();
    }catch(error){
      console.warn('[BattleCruiser] No se pudo refrescar Operaciones financieras:',error);
    }finally{
      window.__bcFinanzasLoading=false;
      // Catalog refreshes are event-driven; do not poll every 10 seconds.
    }
  }
  window.refrescarFinanzas=refrescarFinanzas;
  document.addEventListener('DOMContentLoaded',()=>setTimeout(start,1500));
  document.addEventListener('click',e=>{const b=e.target.closest&&e.target.closest('[data-tab]');if(b&&b.dataset.tab==='operacion')setTimeout(()=>{start()},200)});
  let lastCatalogUser=null;
  try{const api=window.client||(typeof client!=='undefined'?client:null);if(api&&api.auth&&typeof api.auth.onAuthStateChange==='function')api.auth.onAuthStateChange((event,session)=>{
    if(!session||event==='SIGNED_OUT'){lastCatalogUser=null;return;}
    const owner=String(session.user?.id||'');
    if(owner&&['SIGNED_IN','INITIAL_SESSION','TOKEN_REFRESHED'].includes(event)&&owner!==lastCatalogUser){
      lastCatalogUser=owner;setTimeout(()=>start(),0);
    }
  })}catch(_){/* The Operations tab click retries after the session is established. */}
  window.addEventListener('bc:backend-reconnected',()=>{if(operationsVisible()&&document.getElementById('fin-catalog-warning'))start();});
})();
