// BattleCruiser — Misión 2/7 · Aprobaciones administrativas
// Una sola capa para entregas/cuadres + gastos/mermas/bajas. Sin colas/cachés paralelas.
(function(){'use strict';
const ID='admin-aprobaciones',TIMEOUT=20000;
const esc=v=>typeof escHtml==='function'?escHtml(v):String(v??'').replace(/[&<>"']/g,s=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s]));
const escDate=v=>{const s=String(v||'').slice(0,10);const m=s.match(/^(\d{4})-(\d{2})-(\d{2})$/);return m?m[3]+'/'+m[2]+'/'+m[1]:s||'—';};
const key=()=>crypto.randomUUID(),money=v=>typeof window.money==='function'?window.money(v):Number(v||0).toFixed(2),qty=v=>{const n=Number(v);if(!Number.isFinite(n))return '-';const s=(Math.round(n*1000)/1000).toFixed(3);return s.replace(/\.?0+$/,'');},can=(s,a)=>typeof tienePermiso==='function'&&tienePermiso(s,a);
const canAdmin=()=>can('entregas_caja','editar_any')||canViewOperationalQueue();
const canViewOperationalQueue=()=>can('gastos','editar_any')||can('mermas','editar_any')||can('bajas','editar_any')||can('reinversiones','editar_any')||can('entregas_caja','editar_any')||can('auditoria','editar_any');
async function hasLiveSession(){const api=window.client||(typeof client!=='undefined'?client:null);if(!api||!api.auth||typeof api.auth.getSession!=='function')return false;try{const pack=await api.auth.getSession();return !!(pack&&!pack.error&&pack.data&&pack.data.session&&pack.data.session.user&&pack.data.session.user.id)}catch(_){return false}}
const productos=()=>Array.isArray(window._cache?.productos)?window._cache.productos:[],almacenes=()=>Array.isArray(window._cache?.almacenes)?window._cache.almacenes.filter(a=>a.activo!==false):[];
async function rpc(name,params){if(!window.client)throw new Error('Backend no disponible');let timer;try{const p=client.rpc(name,params||{}),t=new Promise((_,rej)=>timer=setTimeout(()=>rej(new Error('Tiempo de espera agotado')),TIMEOUT)),r=await Promise.race([p,t]);if(r.error)throw r.error;return r.data}finally{clearTimeout(timer)}}
function setApprovalPanelVisible(panel,visible){if(!panel)return;panel.hidden=!visible;panel.classList.toggle('hidden',!visible);if(visible)panel.style.removeProperty('display');else panel.style.setProperty('display','none','important')}
function hideApprovalPanel(){
  const panel=document.getElementById(ID);
  if(panel){
    const list=panel.querySelector('#admin-aprobaciones-lista');
    if(list)list.textContent='';
    setApprovalPanelVisible(panel,false);
  }
  if(typeof window.bcActualizarBadgeAprobacionesAdmin==='function')window.bcActualizarBadgeAprobacionesAdmin(0);
}
function ensurePanel(){
  if(!canAdmin())return null;
  const host=document.getElementById('cc-atencion');
  const anchor=host&&host.closest?host.closest('.cc-bloque'):null;
  if(!anchor||!anchor.parentElement)return null;
  let el=document.getElementById(ID);
  // Keep this queue as a sibling of the hideable "Requiere atención" block.
  if(el){
    if(el.parentElement!==anchor.parentElement)anchor.parentElement.insertBefore(el,anchor);
    return el;
  }
  const b=document.createElement('div');
  b.className='cc-bloque';
  b.id=ID;
  b.hidden=true;
  b.style.setProperty('display','none','important');
  b.innerHTML='<h3>🔐 Aprobaciones administrativas</h3><p class="muted">Revisa cada solicitud en su propio menú flotante, consulta productos y motivos, y después acepta o rechaza.</p><div class="lista" id="admin-aprobaciones-lista"><p class="lista-estado">Cargando…</p></div>';
  anchor.parentElement.insertBefore(b,anchor);
  return b;
}
const listEl=()=>{const p=ensurePanel();return p&&p.querySelector('#admin-aprobaciones-lista')};
function ensureApprovalCardStyles(){if(document.getElementById('bc-admin-approval-card-style'))return;const style=document.createElement('style');style.id='bc-admin-approval-card-style';style.textContent='#admin-aprobaciones .bc-admin-approval-card{display:grid;gap:7px;margin:8px 0;padding:12px;border:1px solid rgba(212,176,92,.22);border-radius:12px;background:var(--stone-2,#1a3830)}#admin-aprobaciones .bc-admin-approval-card-jornada{border-color:rgba(117,177,148,.58);background:linear-gradient(135deg,rgba(41,89,68,.34),var(--stone-2,#1a3830))}#admin-aprobaciones .bc-admin-approval-card-jornada .bc-admin-approval-card-head strong{color:var(--sage,#9dc9a9)}body.bc-theme-light #admin-aprobaciones .bc-admin-approval-card-jornada{background:#eaf3eb;border-color:#91b59a}body.bc-theme-light #admin-aprobaciones .bc-admin-approval-card-jornada .bc-admin-approval-card-head strong{color:#315f42}#admin-aprobaciones .bc-admin-approval-card-head{display:flex;align-items:center;gap:8px}#admin-aprobaciones .bc-admin-approval-card-head strong{font-size:.94rem;line-height:1.3}#admin-aprobaciones .bc-admin-approval-detail{margin:0;color:var(--mist,#c9c0a8);font-size:.84rem;line-height:1.45;overflow-wrap:anywhere}#admin-aprobaciones .bc-admin-approval-card .btn-row{display:flex;flex-wrap:wrap;gap:7px;margin-top:2px}#admin-aprobaciones .bc-admin-approval-card .cc-accion{flex:1 1 120px;margin:0}#admin-aprobaciones .bc-admin-approval-card .bc-admin-approval-primary{border-color:var(--gold-bright,var(--gold));font-weight:750}body.bc-theme-light #admin-aprobaciones .bc-admin-approval-card{background:#f5f3ec;border-color:#c8bea8}body.bc-theme-light #admin-aprobaciones .bc-admin-approval-detail{color:#586157}';document.head.appendChild(style)}
function row(title,detail,buttons){ensureApprovalCardStyles();const d=document.createElement('article');d.className='bc-admin-approval-card';d.innerHTML='<div class="bc-admin-approval-card-head"><strong>'+esc(title)+'</strong></div><p class="bc-admin-approval-detail">'+esc(detail)+'</p>';const box=document.createElement('div');box.className='btn-row';buttons.forEach((b,index)=>{const x=document.createElement('button');x.type='button';x.className='cc-accion'+(index===0?' bc-admin-approval-primary':'');x.textContent=b.text;x.disabled=!!b.disabled;if(!b.disabled)x.onclick=event=>b.fn.call(x,event,x);box.appendChild(x)});d.appendChild(box);return d}
async function load(){
  if(!canAdmin()){hideApprovalPanel();return}
  if(!(await hasLiveSession())){hideApprovalPanel();return}
  const panel=ensurePanel(),el=panel&&panel.querySelector('#admin-aprobaciones-lista');
  if(!panel||!el)return;
  if(!navigator.onLine){
    setApprovalPanelVisible(panel,true);
    el.innerHTML='<p class="lista-estado">⚪ Sin conexión. No se pueden verificar las entregas de caja ni las aprobaciones administrativas.</p>';
    return;
  }
  const jobs=[];
  if(can('entregas_caja','editar_any')){
    jobs.push({k:'e',label:'Entregas de caja',promise:rpc('listar_entregas_caja',{p_ciclo_id:null,p_almacen_id:null,p_estado:null})});
    jobs.push({k:'c',label:'Cuadres de caja',promise:rpc('listar_cuadres',{p_limite:50,p_offset:0})});
  }
  if(canViewOperationalQueue()){
    jobs.push({k:'o',label:'Aprobaciones operativas',promise:rpc('listar_aprobaciones_admin')});
    jobs.push({k:'pw',label:'Retiros de salario CuevaCoin',promise:rpc('bc7_payroll_list_pending_withdrawals')});
    if(can('turnos','editar_any')||can('ciclos','editar_any'))jobs.push({k:'td',label:'Diferencias de transferencias',promise:rpc('bc7_list_transfer_discrepancies')});
  }
  const results=await Promise.allSettled(jobs.map(job=>job.promise)),rows=[],errors=[];
  const payrollIndex=jobs.findIndex(job=>job.k==='pw');
  const payrollResult=payrollIndex>=0?results[payrollIndex]:null;
  const payrollIds=new Set(payrollResult&&payrollResult.status==='fulfilled'&&Array.isArray(payrollResult.value)
    ?payrollResult.value.map(x=>String(x.id)):[]);
  results.forEach((result,index)=>{
    const job=jobs[index];
    if(result.status==='rejected'){
      errors.push(job.label+': '+String(result.reason&& (result.reason.message||result.reason) || 'No se pudo consultar.'));
      return;
    }
    const data=Array.isArray(result.value)?result.value:[];
    if(job.k==='e')data.filter(x=>['DECLARADA','CONTADA'].includes(x.estado)).forEach(x=>rows.push({rank:x.estado==='DECLARADA'?0:1,node:renderEntrega(x)}));
    if(job.k==='c')data.filter(x=>['CON_DIFERENCIA','EN_REVISION'].includes(x.estado)).forEach(x=>rows.push({rank:2,node:renderCuadre(x)}));
    if(job.k==='pw')data.forEach(x=>rows.push({rank:3,node:renderPayrollWithdrawal(x)}));
    if(job.k==='td')data.forEach(x=>rows.push({rank:2,node:renderTransferDiscrepancy(x)}));
    if(job.k==='o')data.filter(x=>!(String(x.tipo||'').toLowerCase()==='gasto'&&payrollIds.has(String(x.id)))).forEach(x=>rows.push({rank:x.tipo==='jornada_revision'?-1:3,node:renderOperativa(x)}));
  });
  rows.sort((a,b)=>a.rank-b.rank);
  if(typeof window.bcActualizarBadgeAprobacionesAdmin==='function')window.bcActualizarBadgeAprobacionesAdmin(rows.length);
  if(!rows.length&&!errors.length){
    el.textContent='';
    setApprovalPanelVisible(panel,false);
    return;
  }
  setApprovalPanelVisible(panel,true);
  el.innerHTML='';
  rows.forEach(r=>el.appendChild(r.node));
  errors.forEach(message=>{
    const note=document.createElement('p');
    note.className='lista-estado';
    note.setAttribute('role','status');
    note.textContent='No se pudo verificar una cola: '+message;
    el.appendChild(note);
  });
}
function renderTransferDiscrepancy(x){
  const s=x.snapshot||{},dif=(Array.isArray(x.received)?x.received:[]).filter(l=>Number(l.actual)!==Number(l.expected));
  const detail=(s.origin||'Origen')+' → '+(s.destination||'Destino')+' · '+(s.responsible||'Responsable')+' · '+new Date(s.transfer_at).toLocaleString('es-CU',{timeZone:'America/Havana'})+' · '+dif.map(l=>l.product+': '+l.expected+' → '+l.actual).join(' · ');
  return row('📦 Diferencia de transferencia',detail,[{text:'Registrar revisión',fn:async function(){
    const note=prompt('Resultado de la revisión (no modifica stock ni transferencia):');if(!note?.trim())return;
    this.disabled=true;try{await rpc('bc7_review_transfer_discrepancy',{p_link_id:x.link_id,p_note:note.trim()});await load();}catch(e){alert(e.message||e);this.disabled=false;}
  }}]);
}
function renderPayrollWithdrawal(x){
  return row('💰 Retiro salarial · pendiente',
    (x.beneficiario_nombre||'Dependienta')+' · '+(x.almacen_nombre||'Almacén')+' · '+money(x.monto)+' CUP · '+(x.estado||'PENDIENTE'),
    [{text:'Revisar retiro en Nómina',fn:async function(){
      try{
        if(typeof window.BCPayrollBridge?.openAdminModal!=='function')throw new Error('Nómina aún no está disponible. Actualiza la aplicación.');
        await window.BCPayrollBridge.openAdminModal(this,x.id);
      }catch(error){alert(error.message||error);}
    }}]);
}
function renderEntrega(x){const estado=x.estado==='DECLARADA'?'DECLARADA — falta contar':'CONTADA — falta aprobar';const dif=x.diferencia==null?'':' · Diferencia $'+money(x.diferencia);return row('💵 Entrega de caja',(x.declarado_nombre||'Usuario')+' · '+(x.almacen_nombre||'Almacén')+' · '+estado+' · Declarado $'+money(x.monto_declarado)+dif,x.estado==='DECLARADA'?[{text:'Contar dinero',fn:()=>contarEntrega(x.id)}]:[{text:'Aprobar',fn:()=>revisarEntrega(x.id,'aprobar')},{text:'Rechazar',fn:()=>revisarEntrega(x.id,'rechazar')}])}
function renderCuadre(x){const dif=Number(x.diferencia||0),s=dif<0?'Faltante $'+money(Math.abs(dif)):dif>0?'Sobrante $'+money(dif):'Exacto';return row('🧾 Cuadre pendiente','Esperado $'+money(x.dinero_esperado)+' · Declarado $'+money(x.dinero_declarado)+' · '+s,[{text:'Aprobar',fn:()=>revisarCuadre(x.id,'aprobar')},{text:'Rechazar',fn:()=>revisarCuadre(x.id,'rechazar')}])}
function stockMinimumTarget(error){
  const raw=[error&&error.details,error&&error.hint,error&&error.message].filter(Boolean).join('\n');
  const match=raw.match(/BC_STOCK_MINIMUM_REQUIRED;producto_id=([0-9a-f-]{36});almacen_id=([0-9a-f-]{36})/i);
  return match?{productId:match[1],warehouseId:match[2]}:null;
}
function showStockMinimumAction(error){
  const target=stockMinimumTarget(error);
  if(!target)return false;
  const modal=ensureApprovalModal();
  modal.querySelector('#admin-approval-title').textContent='Configuración necesaria para aprobar';
  modal.querySelector('#admin-approval-subtitle').textContent='El inventario no se modificó; la operación fue revertida de forma atómica.';
  modal.querySelector('#admin-approval-body').innerHTML=
    '<section class="bc-admin-approval-summary"><strong>Falta un stock mínimo válido</strong><span>Antes de aumentar existencias, configura un mínimo mayor que cero para este producto y almacén.</span></section>'+
    '<div class="bc-admin-approval-actions"><button type="button" class="cc-accion" data-bc-admin-configure-stock-minimum data-product-id="'+esc(target.productId)+'" data-warehouse-id="'+esc(target.warehouseId)+'">Abrir configuración de stock mínimo</button></div>'+
    '<p class="bc-admin-approval-message" role="status">Después de guardar el mínimo, vuelve a aprobar la reinversión. No se ha aplicado ningún cambio parcial.</p>';
  modal.querySelector('#admin-approval-footer').hidden=true;
  approvalModalController.open();
  return true;
}
function renderOperativa(x){
  const user=x.usuario_nombre||'La responsable';
  if(x.tipo==='jornada_revision'){
    const card=row('📊 Jornada completa · revisión pendiente',
      (x.almacen_nombre||'Almacén')+' · '+(x.resumen||'Liquidación por revisar')+' · Estado '+(x.estado||'EN_CURSO'),
      [{text:'Abrir liquidación',fn:()=>{if(typeof window.bcAbrirRevisionJornada==='function')window.bcAbrirRevisionJornada(x.id);else alert('No se ha cargado el módulo de revisión. Actualiza BattleCruiser.')}}]);
    card.classList.add('bc-admin-approval-card-jornada');
    return card;
  }
  if(x.tipo==='recepcion_inventario_jornada'){
    return row('📦 Recepción inventario compartido · revisión pendiente',
      (x.almacen_nombre||'Almacén')+' · '+user+' · '+(x.producto_nombre||'Jornada origen/destino')+' · '+(x.resumen||'Recepción pendiente'),
      [{text:'Ver detalle y resolver',fn:(event,trigger)=>abrirRevision(x,trigger)}]);
  }
  if(x.tipo==='gasto'){
    const concept=x.resumen||'gasto';
    return row('💸 Gasto · '+concept,
      user+' ha registrado un gasto: '+concept+' · '+money(x.monto)+' CUP',
      [
        {text:'Aprobar',fn:()=>resolverOperativaDirecta(x,'APROBAR')},
        {text:'Rechazar',fn:()=>resolverOperativaDirecta(x,'RECHAZAR')}
      ]);
  }
  if(x.tipo==='reinversion'){
    return row('🛒 Reinversión · '+(x.producto_nombre||'inventario'),
      user+' ha registrado una reinversión: '+(x.resumen||x.producto_nombre||'productos')+' = '+money(x.monto)+' CUP en total',
      [
        {text:'Aprobar',fn:()=>resolverOperativaDirecta(x,'APROBAR')},
        {text:'Rechazar',fn:()=>resolverOperativaDirecta(x,'RECHAZAR')}
      ]);
  }
  let detail=user;
  if(x.almacen_nombre)detail+=' · '+x.almacen_nombre;
  if(x.tipo==='baja_lista'){
    detail+=' · '+(x.producto_nombre||'Lista de bajas');
    if(x.cantidad!=null)detail+=' · Total '+x.cantidad+' u';
    if(x.motivo)detail+=' · '+x.motivo;
  }else{
    if(x.producto_nombre)detail+=' · '+x.producto_nombre;
    if(x.monto!=null)detail+=' · $'+money(x.monto);
    if(x.cantidad!=null)detail+=' · Cant. '+x.cantidad;
    if(x.motivo||x.resumen)detail+=' · '+(x.motivo||x.resumen);
  }
  const title=x.tipo==='entrega_diaria'?'💵 Entrega diaria de efectivo pendiente'
    :x.tipo==='declaracion_jornada'?'💵 Declaración final de efectivo · conteo físico pendiente'
    :x.tipo==='merma'?'📉 Merma pendiente'
    :x.tipo==='baja_lista'?'📋 Lista de bajas pendiente':'📉 Baja pendiente';
  return row(title,detail,[{text:'Ver detalles y revisar',fn:(event,trigger)=>abrirRevision(x,trigger)}]);
}
async function resolverOperativaDirecta(item,decision){
  if(decision==='APROBAR'&&!confirm('¿Aprobar '+(item.tipo==='gasto'?'el gasto':'la reinversión')+' por '+money(item.monto)+' CUP?'))return;
  let comment=null;
  if(decision==='RECHAZAR'){
    comment=prompt('Motivo obligatorio del rechazo:');
    if(!comment||!comment.trim())return;
  }
  try{
    await rpc('resolver_aprobacion_operativa',{
      p_tipo:item.tipo,p_id:item.id,p_decision:decision,p_comentario:comment,
      p_cantidad_real:null,p_monto_real:null
    });
    await load();
    if(typeof refrescarCentroControl==='function')await refrescarCentroControl();
  }catch(error){
    if(!showStockMinimumAction(error))alert('No se pudo '+(decision==='APROBAR'?'aprobar':'rechazar')+': '+(error.message||error));
  }
}
let approvalModalController=null;
function ensureApprovalModal(){
  let modal=document.getElementById('admin-aprobacion-modal');
  if(modal)return modal;
  modal=document.createElement('div');
  modal.id='admin-aprobacion-modal';
  modal.className='bc-admin-approval-modal';
  modal.hidden=true;
  modal.innerHTML=
    '<div class="bc-admin-approval-backdrop" data-bc-admin-close></div>'+
    '<section class="bc-admin-approval-dialog" role="dialog" aria-modal="true" aria-labelledby="admin-approval-title" tabindex="-1">'+
      '<header class="bc-admin-approval-head"><div><h2 id="admin-approval-title">Revisión administrativa</h2><p id="admin-approval-subtitle"></p></div>'+
      '<button type="button" class="bc-admin-approval-close" data-bc-admin-close aria-label="Cerrar">×</button></header>'+
      '<div class="bc-admin-approval-body" id="admin-approval-body"></div>'+
      '<footer class="bc-admin-approval-footer" id="admin-approval-footer">'+
        '<button type="button" class="cc-accion bc-admin-approval-reject" id="admin-approval-reject">Rechazar</button>'+
        '<button type="button" class="cc-accion bc-admin-approval-accept" id="admin-approval-accept">Aceptar y aprobar</button>'+
      '</footer>'+
    '</section>';
  document.body.appendChild(modal);
  if(!window.BCModalManager||typeof window.BCModalManager.create!=='function'){
    throw new Error('BCModalManager debe cargarse antes de Aprobaciones administrativas.');
  }
  approvalModalController=window.BCModalManager.create(modal,{
    dialogSelector:'.bc-admin-approval-dialog',
    initialFocusSelector:'.bc-admin-approval-close',
    closeSelector:'[data-bc-admin-close]',
    backdropSelector:'.bc-admin-approval-backdrop',
    hiddenClass:null,
    hiddenAttribute:true,
    closeOnEscape:true,
    closeOnBackdrop:true,
    trapFocus:true,
    lockScroll:true,
    onOpen:function(){document.body.classList.add('bc-admin-approval-open');},
    onClose:function(){document.body.classList.remove('bc-admin-approval-open');}
  });
  modal.querySelector('#admin-approval-reject').addEventListener('click',()=>resolverDesdeModal('RECHAZAR'));
  modal.querySelector('#admin-approval-accept').addEventListener('click',()=>resolverDesdeModal('APROBAR'));
  return modal;
}
function closeApprovalModal(){
  const modal=document.getElementById('admin-aprobacion-modal');
  if(!modal)return;
  if(approvalModalController&&approvalModalController.isOpen()){
    approvalModalController.close();
    return;
  }
  modal.hidden=true;
  document.body.classList.remove('bc-admin-approval-open');
}
function setApprovalMessage(value,isError){
  const el=document.getElementById('admin-approval-message');
  if(!el)return;
  el.textContent=value||'';
  el.className='bc-admin-approval-message'+(isError?' is-error':'');
}
function renderApprovalDetails(x,detail){
  const modal=ensureApprovalModal();
  const body=modal.querySelector('#admin-approval-body');
  const subtitle=modal.querySelector('#admin-approval-subtitle');
  const footer=modal.querySelector('#admin-approval-footer');
  const isList=x.tipo==='baja_lista';
  const isExpense=x.tipo==='gasto';
  const isReinvestment=x.tipo==='reinversion';
  const isDailyCash=x.tipo==='entrega_diaria';
  const isFinalCash=x.tipo==='declaracion_jornada';
  const finalCashReady=true;
  const isReceipt=x.tipo==='recepcion_inventario_jornada';
  const isMoney=isExpense||isReinvestment||isDailyCash||isFinalCash;
  const isLegacyBaja=x.tipo==='baja';
  const isStockChange=x.tipo==='merma'||isLegacyBaja;
  const lines=isList?(Array.isArray(detail.lineas)?detail.lineas:[]):isLegacyBaja?[{
    id:x.id,producto_nombre:x.producto_nombre,cantidad:x.cantidad,motivo:x.motivo,estado:x.estado
  }]:isReceipt?(Array.isArray(detail.lineas)?detail.lineas:[]):[];
  const title=isList?'Lista de bajas':isExpense?'Gasto pendiente':isReinvestment?'Reinversión pendiente':isDailyCash?'Entrega diaria de efectivo':isFinalCash?'Declaración final de efectivo':isReceipt?'Recepción inventario compartido':x.tipo==='merma'?'Merma pendiente':'Baja pendiente';
  modal.querySelector('#admin-approval-title').textContent='Revisión administrativa · '+title;
  subtitle.textContent=(isReceipt
      ?((detail.almacen_nombre||x.almacen_nombre||'Almacén')+' · Responsable '+(detail.responsable_destino_nombre||x.usuario_nombre||'—')+' · Origen '+escDate(detail.origen_fecha)+' · Destino '+escDate(detail.destino_fecha))
      :(detail.usuario_nombre||x.usuario_nombre||'Usuario')
        +(detail.almacen_nombre||x.almacen_nombre?' · '+(detail.almacen_nombre||x.almacen_nombre):'')
        +(detail.fecha||x.fecha?' · '+new Date(detail.fecha||x.fecha).toLocaleString():'')
    );
  modal.dataset.approvalType=x.tipo;
  modal.dataset.approvalId=x.id;
  modal.dataset.sessionState=String(x.motivo||'');
  modal.dataset.declaredAmount=String(x.monto==null?'':x.monto);
  modal.dataset.declaredAmount=String(x.monto??'');
  let html='';
  if(isReceipt){
    const rec=detail.recepcion||{};
    const diffs=lines.filter(l=>Number(l.diferencia||0)!==0);
    html+='<section class="bc-admin-approval-summary"><strong>Recepción con '+diffs.length+' diferencia(s)</strong>'+
      '<span>'+lines.length+' productos · Estado '+esc(detail.estado||x.estado||'PENDIENTE_REVISION')+'. El Dueño aprueba o rechaza con la RPC existente; rechazar exige recuento.</span></section>';
    if(rec.observacion)html+='<p class="bc-admin-approval-message">Observación: '+esc(rec.observacion)+'</p>';
    html+='<div class="bc-admin-approval-lines">';
    lines.forEach(line=>{
      const diff=Number(line.diferencia||0);
      const diffTxt=(diff>0?'+':'')+qty(diff);
      html+='<article class="bc-admin-approval-line">'+
        '<div class="bc-admin-approval-line-info"><strong>'+esc(line.nombre||line.producto_nombre||'Producto')+'</strong>'+
        '<span>Declarado: '+esc(qty(line.cantidad_declarada))+' — Físico: '+esc(line.cantidad_recibida==null?'-':qty(line.cantidad_recibida))+' — Delta: '+esc(diffTxt)+'</span>'+
        '</div></article>';
    });;
    html+='</div>';
  }else if(isList){
    html+='<section class="bc-admin-approval-summary"><strong>'+esc(detail.motivo_general||x.motivo||'Motivo general no especificado')+'</strong>'+
      '<span>'+lines.length+' productos en una sola solicitud. La aprobación se ejecuta como una operación atómica.</span></section>';
    html+='<div class="bc-admin-approval-lines">';
    lines.forEach(line=>{
      html+='<article class="bc-admin-approval-line">'+
        '<div class="bc-admin-approval-line-info"><strong>'+esc(line.producto_nombre||'Producto')+'</strong>'+
        '<span>Motivo: '+esc(line.motivo||'—')+'</span>'+
        (line.estado&&line.estado!=='PENDIENTE'?'<span class="bc-admin-approval-line-state">'+esc(line.estado)+'</span>':'')+
        '</div>'+
        '<label><span>Cantidad a aprobar</span><input type="number" min="0.0001" step="any" max="'+esc(line.cantidad)+'" value="'+esc(line.cantidad)+'" data-bc-approval-line-qty data-line-id="'+esc(line.id)+'" '+(line.estado==='PENDIENTE'?'':'disabled')+'></label>'+
        '</article>';
    });
    html+='</div>';
  }else if(isMoney){
    const amountLabel=isDailyCash?'Dinero contado realmente':isFinalCash?'Conteo físico realizado por el Dueño':'Importe informado';
    const minAmount=(isDailyCash||isFinalCash)?'0':'0.01';
    const declaredFinal=isFinalCash?'<span>Importe declarado por la responsable: '+esc(money(x.monto))+' CUP. Estado de la jornada: '+esc(x.motivo||'EN CURSO')+'.</span>':'<span>'+esc(x.motivo||'Sin descripción adicional')+'</span>';
    const finalCashNote=isFinalCash
      ?'<p class="bc-admin-approval-message">Registra aquí el efectivo contado físicamente. Esta única acción confirma la declaración si ambos importes coinciden; si existe diferencia, se registra para revisión. No hace falta una aprobación previa.</p>'
      :'';
    html+='<section class="bc-admin-approval-summary"><strong>'+esc(x.resumen||(isReinvestment?'Reinversión':isDailyCash?'Entrega diaria':isFinalCash?'Declaración final':'Gasto'))+'</strong>'+
      declaredFinal+'</section>'+
      '<label class="bc-admin-approval-field"><span>'+amountLabel+' (CUP)</span><input id="admin-approval-real" type="number" min="'+minAmount+'" step="0.01" inputmode="decimal" autocomplete="off" value="'+(isFinalCash?'':esc(x.monto))+'" '+(isReinvestment?'disabled':'')+'></label>'+(isReinvestment?'<p class="bc-admin-approval-message">La aprobación aplica al mismo tiempo la salida de caja y la entrada de inventario. Para cambiar el importe, rechaza y solicita una corrección.</p>':isDailyCash?'<p class="bc-admin-approval-message">Solo el importe aprobado se suma al dinero recogido de la jornada.</p>':finalCashNote);
  }else if(isStockChange){
    html+='<section class="bc-admin-approval-summary"><strong>'+esc(x.producto_nombre||'Producto')+'</strong>'+
      '<span>Motivo: '+esc(x.motivo||'—')+'</span></section>'+
      '<label class="bc-admin-approval-field"><span>Cantidad a aprobar</span><input id="admin-approval-real" type="number" min="0.0001" step="any" max="'+esc(x.cantidad)+'" value="'+esc(x.cantidad)+'"></label>';
  }else{
    html+='<section class="bc-admin-approval-summary"><strong>'+esc(x.resumen||title)+'</strong>'+
      '<span>'+esc(x.motivo||'Sin detalle adicional')+'</span></section>'+
      '<label class="bc-admin-approval-field"><span>Valor real</span><input id="admin-approval-real" type="number" min="0.01" step="0.01" value="'+esc(isExpense?x.monto:x.cantidad||'')+'"></label>';
  }
  html+='<label class="bc-admin-approval-field"><span>Comentario administrativo</span><textarea id="admin-approval-comment" rows="2" placeholder="'+(isReceipt?'Obligatorio para aprobar o rechazar':'Obligatorio para rechazar; opcional para aprobar')+'"></textarea></label>'+
    '<p id="admin-approval-message" class="bc-admin-approval-message" role="status" aria-live="polite"></p>';
  body.innerHTML=html;
  const rejectButton=modal.querySelector('#admin-approval-reject');
  const acceptButton=modal.querySelector('#admin-approval-accept');
  rejectButton.textContent=isList?'Rechazar lista completa':isReceipt?'Rechazar y exigir recuento':isFinalCash?'Solicitar corrección':'Rechazar';
  rejectButton.hidden=false;
  acceptButton.textContent=isList?'Aceptar lista completa':isFinalCash?'Confirmar conteo físico':isReceipt?'Aprobar recepción':'Aceptar y aprobar';
  acceptButton.disabled=false;
  footer.hidden=false;
}
async function abrirRevision(x,opener){
  const modal=ensureApprovalModal();
  if(opener&&opener.isConnected&&typeof opener.focus==='function'){
    try{opener.focus({preventScroll:true})}catch(_){try{opener.focus()}catch(__){}}
  }
  modal.querySelector('#admin-approval-title').textContent='Cargando detalle…';
  modal.querySelector('#admin-approval-subtitle').textContent='';
  modal.querySelector('#admin-approval-body').innerHTML='<p class="lista-estado">Recuperando los productos y motivos de la solicitud…</p>';
  modal.querySelector('#admin-approval-footer').hidden=true;
  approvalModalController.open();
  try{
    let detail=x;
    if(x.tipo==='baja_lista'){
      detail=await rpc('obtener_detalle_solicitud_baja_admin',{p_solicitud_id:x.id});
    }else if(x.tipo==='recepcion_inventario_jornada'){
      detail=await rpc('bc7_detalle_recepcion_entrega_jornada',{p_entrega_id:x.id});
    }
    renderApprovalDetails(x,detail||x);
  }catch(error){
    const body=modal.querySelector('#admin-approval-body');
    body.innerHTML='<p class="bc-admin-approval-message is-error">No se pudo abrir el detalle: '+esc(error.message||error)+'</p>'+
      '<button type="button" class="cc-accion" data-bc-admin-close>Cerrar</button>';
  }
}
async function resolverDesdeModal(decision){
  const modal=document.getElementById('admin-aprobacion-modal');
  if(!modal||modal.hidden)return;
  const type=modal.dataset.approvalType,id=modal.dataset.approvalId;
  const comment=(modal.querySelector('#admin-approval-comment')?.value||'').trim();
  if(type==='recepcion_inventario_jornada' && !comment){
    setApprovalMessage('Escribe el motivo obligatorio de la decisión.',true);
    modal.querySelector('#admin-approval-comment')?.focus();
    return;
  }
  if(decision==='RECHAZAR'&&!comment){
    setApprovalMessage('Escribe el motivo obligatorio del rechazo.',true);
    modal.querySelector('#admin-approval-comment')?.focus();
    return;
  }
  const accept=modal.querySelector('#admin-approval-accept'),reject=modal.querySelector('#admin-approval-reject');
  accept.disabled=true;reject.disabled=true;
  setApprovalMessage(type==='declaracion_jornada'&&decision==='APROBAR'?'Guardando conteo físico…':decision==='APROBAR'?'Aplicando la aprobación…':'Registrando el rechazo…',false);
  try{
    if(type==='recepcion_inventario_jornada'){
      await rpc('bc7_resolver_entrega_jornada',{
        p_entrega_id:id,p_decision:decision,p_motivo:comment
      });
    }else if(type==='baja_lista'){
      const lineInputs=Array.from(modal.querySelectorAll('[data-bc-approval-line-qty]')).filter(input=>!input.disabled);
      const lines=lineInputs.map(input=>({id:input.dataset.lineId,cantidad_real:Number(input.value)}));
      if(decision==='APROBAR'&&lines.some(line=>!Number.isFinite(line.cantidad_real)||line.cantidad_real<=0)){
        throw new Error('Cada producto debe tener una cantidad real mayor que cero.');
      }
      await rpc('resolver_solicitud_bajas_admin',{
        p_solicitud_id:id,
        p_decision:decision,
        p_comentario:comment||null,
        p_lineas_reales:decision==='APROBAR'?lines:[]
      });
    }else{
      const isExpense=type==='gasto';
      const isDailyCash=type==='entrega_diaria';
      const isFinalCash=type==='declaracion_jornada';
      const isMoney=isExpense||type==='reinversion'||isDailyCash||isFinalCash;
      const input=modal.querySelector('#admin-approval-real');
      const real=input?Number(input.value):null;
      if(decision==='APROBAR'&&input&&((isFinalCash&&input.value.trim()==='')||!Number.isFinite(real)||((isDailyCash||isFinalCash)?real<0:real<=0))){
        throw new Error((isDailyCash||isFinalCash)?'El conteo físico no puede ser negativo.':'El valor real debe ser mayor que cero.');
      }
      if(isFinalCash){
        if(decision==='APROBAR'){
          if(!confirm('Importe declarado: '+money(Number(modal.dataset.declaredAmount))+' CUP. Conteo físico: '+money(real)+' CUP. Esta única acción confirmará el efectivo o registrará la diferencia para revisión. ¿Confirmas?')){accept.disabled=false;reject.disabled=false;return;}
          const countResult=await rpc('bc5_contar_dinero_entregado',{
            p_declaracion_id:id,p_monto_contado:real,p_observacion:comment||null
          });
          if(countResult&&countResult.estado==='APROBADA'){
            alert('✓ Conteo físico confirmado. Declarado y contado: '+money(countResult.monto_contado)+' CUP.');
          }else{
            alert('Diferencia de efectivo registrada: '+money(countResult&&countResult.diferencia)+' CUP. Queda pendiente de revisión; no se ajustó dinero automáticamente.');
          }
        }else{
          await rpc('bc7_resolver_declaracion_jornada',{
            p_declaracion_id:id,p_decision:decision,p_comentario:comment||null
          });
        }
      }else{
        await rpc('resolver_aprobacion_operativa',{
          p_tipo:type,p_id:id,p_decision:decision,p_comentario:comment||null,
          p_cantidad_real:isMoney?null:real,
          p_monto_real:isMoney?real:null
        });
      }
    }
    closeApprovalModal();
    await load();
    if(typeof refrescarCentroControl==='function')await refrescarCentroControl();
  }catch(error){
    if(!showStockMinimumAction(error)){
      setApprovalMessage('No se pudo resolver: '+(error.message||error),true);
      accept.disabled=false;reject.disabled=false;
    }
  }
}
async function contarEntrega(id){const raw=prompt('¿Cuánto dinero contaste realmente?');if(raw===null)return;const amount=Number(String(raw).replace(',','.'));if(!Number.isFinite(amount)||amount<0)return alert('Monto inválido.');try{await rpc('registrar_recepcion_entrega_caja',{p_entrega_id:id,p_monto_contado:amount,p_observacion_conteo:prompt('Observación (opcional):')||null,p_idempotency_key:key()});await load()}catch(e){alert(e.message||e)}}
async function revisarEntrega(id,decision){let c=decision==='rechazar'?prompt('Motivo obligatorio del rechazo:'):prompt('Comentario de aprobación (opcional):');if(decision==='rechazar'&&(!c||!c.trim()))return;try{await rpc('revisar_entrega_caja',{p_entrega_id:id,p_decision:decision,p_comentario:c||null,p_idempotency_key:key()});await load()}catch(e){alert(e.message||e)}}
async function revisarCuadre(id,decision){let c=prompt(decision==='rechazar'?'Motivo obligatorio del rechazo:':'Comentario de aprobación (opcional):');if(decision==='rechazar'&&(!c||!c.trim()))return;try{await rpc('revisar_cuadre',{p_cuadre_id:id,p_decision:decision,p_comentario:c||null,p_idempotency_key:key()});await load()}catch(e){alert(e.message||e)}}
function select(id,label,items){return '<label class="field"><span>'+label+'</span><select id="'+id+'"><option value="" disabled selected hidden>Seleccionar…</option>'+items.map(x=>'<option value="'+esc(x.id)+'">'+esc(x.nombre)+'</option>').join('')+'</select></label>'}
let formsLoading=false;
async function ensureForms(){
  const tab=document.getElementById('tab-operacion');
  if(!tab||!can('gastos','crear')||!(await hasLiveSession()))return;
  let block=document.getElementById('admin-solicitudes');
  if(!block){
    block=document.createElement('div');block.className='cc-bloque';block.id='admin-solicitudes';
    block.innerHTML='<h3>Solicitar aprobación</h3><p class="muted">Los gastos quedan pendientes de revisión administrativa.</p><div class="admin-sol-grid"></div>';
    tab.insertBefore(block,tab.firstChild);
  }
  const grid=block.querySelector('.admin-sol-grid');
  if(can('gastos','crear')&&!grid.querySelector('#adm-gasto-form')){
    const form=document.createElement('form');form.id='adm-gasto-form';form.className='inline-form';
    form.innerHTML='<h4>💸 Gasto</h4><input id="adm-g-concepto" placeholder="Concepto" required><input id="adm-g-monto" type="number" min="0.01" step="0.01" placeholder="Monto" required><input id="adm-g-desc" placeholder="Descripción"><button type="submit">Solicitar gasto</button>';
    form.onsubmit=async e=>{e.preventDefault();try{await rpc('crear_gasto',{p_concepto:document.getElementById('adm-g-concepto').value,p_monto:Number(document.getElementById('adm-g-monto').value),p_descripcion:document.getElementById('adm-g-desc').value||null,p_idempotency_key:key()});form.reset();await load();alert('✓ Gasto enviado a aprobación.')}catch(x){alert(x.message||x)}};
    grid.appendChild(form);
  }
  // Bajas are entered only through the dedicated batch editor.
  if(can('bajas','crear')){
    const stale=grid.querySelector('#adm-baja-form');if(stale)stale.remove();
    const warning=grid.querySelector('#adm-baja-catalog-warning');if(warning)warning.remove();
  }

}
// Periodic reads are useful only while the app is visible. Keep explicit
// refreshes (including those after writes) on the existing load() path.
let automaticApprovalRefresh = null;
function refreshApprovalsWhileVisible(){
  if(document.visibilityState==='hidden'||automaticApprovalRefresh)return automaticApprovalRefresh;
  const pending=Promise.allSettled([ensureForms(),load()]);
  automaticApprovalRefresh=pending;
  pending.then(()=>{if(automaticApprovalRefresh===pending)automaticApprovalRefresh=null});
  return pending;
}
async function start(){if(!(await hasLiveSession()))return;ensurePanel();await ensureForms();load();if(!window.__bcAdminApprovalTimer)window.__bcAdminApprovalTimer=setInterval(refreshApprovalsWhileVisible,30000)}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&window.__bcAdminApprovalTimer)refreshApprovalsWhileVisible()});
window.refrescarAprobacionesAdmin=load;document.addEventListener('DOMContentLoaded',()=>setTimeout(start,1200));
document.addEventListener('click',async e=>{
  const b=e.target.closest&&e.target.closest('[data-bc-admin-configure-stock-minimum]');
  if(b){
    e.preventDefault();
    const productId=b.dataset.productId,warehouseId=b.dataset.warehouseId;
    closeApprovalModal();
    try{
      if(typeof window.bcAbrirInventarioProducto!=='function')throw new Error('No se ha cargado el editor de inventario. Actualiza la aplicación.');
      await window.bcAbrirInventarioProducto(productId,warehouseId);
    }catch(error){alert('No se pudo abrir el stock mínimo: '+(error.message||error));}
    return;
  }
  const tab=e.target.closest&&e.target.closest('[data-tab]');
  if(tab)setTimeout(()=>{ensureForms();if(tab.dataset.tab==='resumen')load()},300);
});
try{const api=window.client||(typeof client!=='undefined'?client:null);if(api&&api.auth&&typeof api.auth.onAuthStateChange==='function')api.auth.onAuthStateChange((event,session)=>{if(session&&['SIGNED_IN','INITIAL_SESSION','TOKEN_REFRESHED'].includes(event))setTimeout(()=>start(),0)})}catch(_){/* Auth can initialize after this module; the tab listener remains a retry path. */}
})();
