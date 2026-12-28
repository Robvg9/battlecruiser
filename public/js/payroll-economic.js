// BattleCruiser — monthly economics. Admin RPCs are the sole authority.
(function(){
  'use strict';
  if(window.BCPayrollEconomic)return;
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const fmt=v=>v==null?'Pendiente':new Intl.NumberFormat('es-CU',{minimumFractionDigits:2,maximumFractionDigits:2}).format(Number(v))+' CUP';
  const monthKey=()=>{const p=new Intl.DateTimeFormat('en',{timeZone:'America/Havana',year:'numeric',month:'2-digit'}).formatToParts(new Date());return p.find(x=>x.type==='year').value+'-'+p.find(x=>x.type==='month').value;};
  const owner=()=>typeof window.bcCurrentRefreshOwnerId==='function'?window.bcCurrentRefreshOwnerId():'';
  const canRead=()=>!!owner()&&typeof window.tienePermiso==='function'&&(window.tienePermiso('turnos','editar_any')||window.tienePermiso('ciclos','editar_any'));
  const rpc=async(name,args)=>{if(!window.BCPayrollBridge)throw Error('Nómina no disponible');return window.BCPayrollBridge.rpc(name,args);};
  const balance=v=>v==null?'Sin balance certificado':Number(v)>0?'Faltante '+fmt(v):Number(v)<0?'Sobrante '+fmt(Math.abs(Number(v))):'Cuadre perfecto · '+fmt(0);
  const status=s=>({RETENIDO:'Esperando turno siguiente',LISTO_PARA_PAGO:'Listo para acreditar',REVISION_MANUAL:'Revisión requerida',PROCESANDO:'Conciliando',PAGADO:'Acreditado'}[s]||s||'Pendiente');
  const reason=s=>({SOBRANTE_NO_DISPONIBLE:'El sobrante ya está comprometido',SUCESOR_SIN_SOBRANTE:'El turno siguiente no tuvo sobrante',FALTANTE_SUPERA_SALARIO:'El faltante supera el salario',SALARIO_CERO_REQUIERE_LIQUIDACION:'Salario cero; requiere cierre sin transferencia',DESCUENTOS_PREVIOS_REQUIEREN_CLASIFICACION:'Identificar descuentos anteriores',REVISION_ANTERIOR_PENDIENTE:'Resolver primero el turno anterior',EVIDENCIA_ANTERIOR_INCOMPLETA:'Hay turnos anteriores sin evidencia económica certificada',EVIDENCIA_INCOMPLETA:'Evidencia incompleta',COMPENSACION_CALCULADA:'Compensación calculada',APROBACION_DUENO_PENDIENTE:'Pendiente de aprobación del Dueño. No se aplican compensaciones ni descuentos.'}[s]||s||'');
  let last=null, dashboardSeq=0, dashboardInFlight=false, lastFetch=0, lastOwner='', monthSeq=0;
  function reportHtml(report){
    const closed=report.filas||[], live=report.jornadas_en_curso||[], stores=report.almacenes||[], totals=report.resumen||{};
    const short=v=>v==null?'—':new Intl.NumberFormat('es-CU',{maximumFractionDigits:2}).format(Math.abs(Number(v)));
    const label=v=>v==null?'Pendiente':v>0?'Faltante':v<0?'Sobrante':'Cuadrado';
    const amount=v=>'<b style="overflow-wrap:anywhere">'+esc(short(v))+'</b><small style="display:block">'+label(v)+'</small>';
    const date=v=>String(v||'').slice(5,10).split('-').reverse().join('/');
    const pair=(k,v)=>'<div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px;padding:4px 0"><span>'+esc(k)+'</span><strong>'+esc(v)+'</strong></div>';
    const info=(k,v)=>v==null?'':pair(k,fmt(v));
    const grid='display:grid;grid-template-columns:1.25fr 1fr 1fr;gap:6px;align-items:center;padding:12px 0;font-size:clamp(12px,3.5vw,15px);text-align:right';
    const ids=[...new Set([...stores,...closed,...live].map(s=>s.almacen_id))];
    let html=report.cobertura?.turnos_sin_nomina?'<p role="status">Cobertura parcial. '+esc(report.cobertura.turnos_con_nomina)+' de '+esc(report.cobertura.turnos_aprobados)+' con nómina. Pendientes: '+esc(report.cobertura.turnos_sin_nomina)+'</p>':'';
    if(report.avance_no_disponible)html+='<p role="status">Avance no disponible. Actualiza el mes.</p>';
    for(const id of ids){
      const store=stores.find(s=>s.almacen_id===id);
      const rows=closed.filter(r=>r.almacen_id===id).slice().sort((a,b)=>String(a.fecha_fin).localeCompare(String(b.fecha_fin)));
      const open=live.filter(r=>r.almacen_id===id&&!rows.some(x=>x.turno_id&&x.turno_id===r.turno_id)).slice().sort((a,b)=>String(a.fecha).localeCompare(String(b.fecha)));
      const pending=open.filter(r=>r.final_confirmado&&(!store||r.fecha>=store.inicio));
      const diff=pending.length&&pending.every(r=>r.diferencia_provisional!=null)?pending.reduce((s,r)=>s+Number(r.diferencia_provisional),0):null;
      const now=store?.saldo_cierre, projected=now==null||diff==null?null:Number(now)+diff;
      html+='<section style="padding:10px 0;min-width:0"><h3>'+esc(store?.almacen||rows[0]?.almacen||open[0]?.almacen||'Caja')+' · CUP</h3>';
      if(store)html+='<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,125px),1fr));gap:8px">'+[['Confirmado',now],['Por aprobar',diff],['Proyectado',projected]].map(([k,v],i)=>'<div style="padding:12px;border-radius:14px;background:'+(i===2?'#143456;color:white':'rgba(100,138,185,.12)')+'"><small>'+k+'</small><div style="margin-top:6px;font-size:1.1em">'+amount(v)+'</div></div>').join('')+'</div>';
      else html+='<small>Saldo inicial pendiente de conciliación y activación por almacén.</small>';
      if(store)html+='<small>Apertura '+esc(date(store.inicio))+' · '+esc(balance(store.saldo_apertura))+'</small>';
      html+='<div style="'+grid+'"><strong style="text-align:left">Turno</strong><strong>Diferencia</strong><strong>Saldo</strong></div>';
      let running=store?.saldo_apertura;
      const prior=new Map();
      let before=running;
      for(const r of rows.slice().reverse()){
        if(!store||!store.inicio||r.fecha_inicio>=store.inicio)continue;
        prior.set(r,before);
        before=before==null||r.diferencia==null||Number(r.descuentos)>0?null:Number(before)-Number(r.diferencia);
      }
      function line(r,d,b,active){
        const start=r.fecha_inicio||r.fecha, end=r.fecha_fin||start;
        const trace=(r.fuentes_compensacion||[]).map(x=>pair(x.fecha,fmt(x.importe))).join('');
        const state=active?(r.final_confirmado?'Por aprobar':'En curso'):status(r.estado);
        const review=!active&&r.estado==='REVISION_MANUAL'&&r.revision?'<button type="button" class="cc-accion" data-bcecon-review="'+esc(r.salario_id)+'" data-bcecon-discounts="'+esc(r.descuentos)+'">Resolver revisión</button>':'';
        const reviewNotice=!active&&r.estado==='REVISION_MANUAL'&&r.revision==='APROBACION_DUENO_PENDIENTE'?'<p class="muted" role="status">No se aplicará ningún descuento ni compensación hasta que confirmes la propuesta.</p>':'';
        const reviewAction=review?'<div class="bc-economic-review-action" role="group" aria-label="Revisión económica pendiente" style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;margin:8px 0 10px;padding:10px 12px;border:1px solid rgba(212,176,92,.28);border-radius:10px;background:rgba(212,176,92,.07)"><span><strong style="display:block">Revisión pendiente</strong><small>Debes decidir antes de acreditar este salario.</small></span>'+review+'</div>':'';
        return reviewAction+'<details style="border-top:1px solid #8899aa40"><summary style="'+grid+';cursor:pointer"><span style="text-align:left;overflow-wrap:anywhere"><b>› '+esc(r.dependienta||'Jornada')+'</b><small style="display:block">'+esc(date(start)+'–'+date(end))+'</small>'+(active?'<small>'+esc(state)+'</small>':'')+'</span><span>'+amount(d)+'</span><span>'+amount(b)+'</span></summary><div style="padding:0 4px 12px">'+
          (r.aplica_ganancia_limpia===false?'<small>Anterior al corte</small>':'')+
          (active&&!r.final_confirmado?'<small>Jornadas en curso · avance provisional. Falta inventario final. El efectivo no equivale a las ventas totales.</small>'+
          (Number(r.tramos)>0?info('Ventas atribuidas',r.ventas_atribuidas)+info('Salario parcial',r.salario_sobre_atribuidas)+'<small>'+esc(r.tramos_con_costo)+'/'+esc(r.tramos)+' tramos con costo. El importe no es el salario total ni está listo para pagar.</small>':''):'')+
          info('Efectivo recibido',r.efectivo??r.efectivo_aprobado)+info('Ventas',r.ventas??r.ventas_totales_provisionales)+info('Gastos',r.gastos)+info('Reinversiones',r.reinversiones)+info('Bajas (venta)',r.bajas_venta)+
          (r.familias_total_costo?pair('Productos con costo',r.costos_con_cobertura+' / '+r.familias_total_costo):'')+
          info(active?'Ganancia limpia provisional':r.ganancia_limpia==null?'Ganancia estimada':'Ganancia limpia',r.ganancia_limpia??r.ganancia_limpia_estimada??r.ganancia_limpia_provisional)+
          info(active?'Salario provisional':'Salario bruto',r.salario_bruto??r.salario_total_provisional)+info('Compensado',r.compensacion)+trace+info('Descuentos',r.descuentos)+info(['RETENIDO','REVISION_MANUAL'].includes(r.estado)?'Retenido · provisional':'Neto',r.salario_neto)+pair('Estado',state)+(r.revision?pair('Revisión',reason(r.revision)):'')+reviewNotice+'</div></details>';
      }
      for(const r of rows){
        const inside=store&&r.fecha_inicio>=store.inicio;
        if(inside)running=running==null||r.diferencia==null?null:Number(running)+Number(r.diferencia)-Number(r.descuento_automatico||0)-Number(r.descuento_previo_faltante||0);
        html+=line(r,r.diferencia,inside?running:prior.get(r),false);
      }
      running=now;
      for(const r of open){
        const d=r.final_confirmado?r.diferencia_provisional:null;
        running=running==null||d==null||!pending.includes(r)?null:Number(running)+Number(d);
        html+=line(r,d,running,true);
      }
      if(prior.size)html+='<small>Saldos anteriores a la apertura reconstruidos desde el saldo inicial.</small>';html+='</section>';
    }
    if(!ids.length)html+='<p>Sin turnos este mes.</p>';
    return html+'<details><summary>Totales del mes</summary>'+pair('Ganancia limpia',fmt(totals.ganancia_limpia))+(totals.ganancia_jornadas_en_politica?'<small>'+esc(totals.ganancia_jornadas_con_importe)+' / '+esc(totals.ganancia_jornadas_en_politica)+' con cálculo completo</small>':totals.ganancia_jornadas_en_politica===0?'<small>Sin jornadas desde el corte</small>':'')+info('Bajas (precio de venta)',totals.bajas_venta)+info('Salario bruto',totals.salario_bruto)+info('Descuentos',totals.descuentos)+info('Neto listo o conciliando',totals.neto_listo)+info('Salario acreditado',totals.salario_pagado)+info('Neto retenido provisional',totals.neto_retenido_provisional)+info('Descuentos automáticos',totals.descuentos_automaticos)+'<p>Ganancia limpia. No incluye retiros salariales ni reinversión. Los saldos se recalculan y no son un cierre contable inmutable.</p></details>'+activationHtml(report);
  }
  function activationHtml(report){
    const stores=report.almacenes_configurables||[];
    if(!stores.length)return '';
    return '<details class="bc-economic-activation"><summary><strong>Configurar otro almacén</strong></summary><p>Confirma el almacén, la fecha inicial y el saldo certificado. No modifica salarios anteriores. Positivo = faltante; negativo = sobrante.</p>'+
      '<label>Almacén <select data-bcecon-store><option value="">Seleccionar</option>'+stores.map(x=>'<option value="'+esc(x.id)+'" data-min="'+esc(x.inicio_minimo)+'">'+esc(x.nombre)+'</option>').join('')+'</select></label> '+
      '<label>Inicio <input type="date" data-bcecon-start></label> <label>Saldo inicial CUP <input type="number" step="0.01" data-bcecon-opening></label> <label>Motivo <input type="text" data-bcecon-note maxlength="300"></label> '+
      '<button type="button" class="cc-accion" data-bcecon-activate>Confirmar inicio del control</button></details>';
  }
  async function load(host,month){
    const uid=owner(),seq=++monthSeq;
    if(!uid||!canRead()){last=null;host.textContent='No tienes una sesión con autorización vigente para consultar el resumen económico.';return;}
    host.textContent='Consultando resumen económico…';
    try{
      if(!/^\d{4}-\d{2}$/.test(month))throw Error('Selecciona un mes válido');
      const report=await rpc('bc7_payroll_economic_month',{p_mes:month+'-01'});
      try{const preview=await rpc('bc7_payroll_live_preview',{p_mes:month+'-01'});report.jornadas_en_curso=Array.isArray(preview)?preview:[];}catch(_){report.avance_no_disponible=true;}
      if(seq!==monthSeq||owner()!==uid||!canRead()||!host.isConnected)return;
      last={report,uid,month};host.innerHTML=reportHtml(report);
    }catch(e){if(seq===monthSeq&&owner()===uid&&host.isConnected)host.textContent='No se pudo consultar el resumen: '+String(e.message||e);}
  }
  function mount(host){
    if(!host||host.dataset.bcEconomicMounted==='1')return;
    host.dataset.bcEconomicMounted='1';host.innerHTML='<section class="bc-economic-workspace"><h3>Resumen económico mensual</h3><div class="bc-economic-toolbar"><label>Mes <input type="month" data-bcecon-month value="'+monthKey()+'"></label> <button type="button" class="cc-accion" data-bcecon-refresh>Consultar</button> <button type="button" class="cc-accion" data-bcecon-export>Exportar CSV</button></div><div data-bcecon-result role="region" aria-label="Detalle económico" aria-live="polite"></div><p data-bcecon-status role="status"></p></section>';
    const refresh=()=>load(host.querySelector('[data-bcecon-result]'),host.querySelector('[data-bcecon-month]').value);
    host.addEventListener('click',async event=>{
      const b=event.target.closest('button');if(!b||!host.contains(b))return;
      if(b.hasAttribute('data-bcecon-refresh'))return refresh();
      if(b.hasAttribute('data-bcecon-export')){if(canRead()&&last&&last.uid===owner()&&last.month===host.querySelector('[data-bcecon-month]').value)exportCsv(last.report);else host.querySelector('[data-bcecon-status]').textContent='Consulta primero un resumen autorizado del mes seleccionado.';return;}
      if(b.hasAttribute('data-bcecon-activate')&&canRead()){
        const el=host.querySelector('[data-bcecon-store]'),start=host.querySelector('[data-bcecon-start]').value,raw=host.querySelector('[data-bcecon-opening]').value,note=host.querySelector('[data-bcecon-note]').value.trim(),amount=Number(raw);
        if(!el.value||!start||start<(el.selectedOptions[0]?.dataset.min||'')||raw===''||!Number.isFinite(amount)||note.length<5){host.querySelector('[data-bcecon-status]').textContent='Completa almacén, fecha válida, saldo y motivo.';return;}
        if(!confirm('¿Activar el control económico desde '+start+' con saldo '+fmt(amount)+'? Los pagos anteriores no se modifican.'))return;
        b.disabled=true;try{await rpc('bc7_payroll_economic_activate',{p_almacen_id:el.value,p_inicio:start,p_saldo_inicial:amount,p_motivo:note});await refresh();lastFetch=0;await refreshDashboard();}
        catch(e){host.querySelector('[data-bcecon-status]').textContent=String(e.message||e);}
        finally{b.disabled=false;}return;
      }
      if(!b.hasAttribute('data-bcecon-review')||!canRead())return;
      const note=prompt('Motivo de tu decisión (obligatorio). La propuesta se mostrará antes de aplicar cualquier importe.');
      if(!note||note.trim().length<5)return;
      const prior=prompt('¿Qué importe de este faltante ya fue recuperado mediante descuentos anteriores y no debe cobrarse otra vez? CUP. Si nada, introduce 0.','0');
      if(prior===null)return;
      const amount=Number(prior);if(!Number.isFinite(amount)||amount<0||amount>Number(b.dataset.bceconDiscounts))return;
      b.disabled=true;
      try{
        const preview=await rpc('bc7_payroll_economic_preview',{p_salary_id:b.dataset.bceconReview,p_prior_shortage_discount:amount});
        const proposal=preview?.propuesta||{};
        if(String(preview?.estado||proposal.estado||'').toUpperCase()!=='RESUELTO'){
          host.querySelector('[data-bcecon-status]').textContent='Aún no se puede aprobar: '+reason(preview?.razon||proposal.razon||'EVIDENCIA_INCOMPLETA')+'. El saldo permanece pendiente.';
          return;
        }
        const compensation=Number(proposal.compensacion||0),discount=Number(proposal.descuento||0),available=Number(preview.sobrante_disponible||0);
        const summary=[
          'PROPUESTA DE AJUSTE DE JORNADA',
          'Faltante a resolver: '+fmt(proposal.faltante),
          'Sobrante acumulado disponible: '+fmt(available),
          'Compensación con sobrantes: '+fmt(compensation),
          'Descuento que se aplicaría: '+fmt(discount),
          'Neto resultante: '+fmt(proposal.neto),
          'Incluye Jornadas cerradas hasta: '+String(preview.cobertura_hasta||'fecha no disponible'),
          '',
          '¿APROBAR Y APLICAR ESTOS IMPORTES? Pulsa Cancelar para dejar todo pendiente.'
        ].join('\\n');
        if(!confirm(summary)){
          host.querySelector('[data-bcecon-status]').textContent='No se aplicó nada. La decisión sigue pendiente.';
          return;
        }
        const r=await rpc('bc7_payroll_economic_approve',{
          p_salary_id:b.dataset.bceconReview,
          p_prior_shortage_discount:amount,
          p_motivo:note.trim(),
          p_expected_compensation:compensation,
          p_expected_discount:discount,
          p_expected_available:available,
          p_coverage_end:preview.cobertura_hasta
        });
        await refresh();await refreshDashboard();
        host.querySelector('[data-bcecon-status]').textContent=r.estado==='RESUELTO'
          ?'Revisión económica aprobada. Compensación: '+fmt(r.compensacion)+' · Descuento económico: '+fmt(r.descuento)+'. En Nómina → Salarios puedes decidir ahora un descuento manual adicional antes de pagar.'
          :reason(r.razon||'EVIDENCIA_INCOMPLETA');
      }catch(e){host.querySelector('[data-bcecon-status]').textContent=String(e.message||e);}
      finally{b.disabled=false;}
    });
    host.querySelector('[data-bcecon-month]').addEventListener('change',refresh);
    host.addEventListener('change',event=>{if(!event.target.matches('[data-bcecon-store]'))return;const date=host.querySelector('[data-bcecon-start]');const min=event.target.selectedOptions[0]?.dataset.min||'';if(date){date.min=min;if(min&&date.value&&date.value<min)date.value='';}});
    refresh();
  }
  // Formula injection protection for text fields opened in spreadsheet software.
  function exportCsv(report){
    const fields=['dependienta','almacen','fecha_inicio','fecha_fin','ventas','efectivo','gastos','reinversiones','ganancia_limpia','bajas_venta','aplica_ganancia_limpia','ganancia_limpia_estado','bajas_costo_estimado','diferencia','salario_bruto','compensacion','descuentos','salario_neto','neto_certificado','estado','pagado_en','transaccion_id','revision'];
    const cell=(v,k)=>{if(v==null)return '';let s=String(v);if(typeof v!=='number'&&/^[\s]*[=+\-@]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
    const csv='\ufeff'+[fields.join(';'),...(report.filas||[]).map(r=>fields.map(k=>cell(r[k],k)).join(';'))].join('\r\n');
    const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='battlecruiser-economia-'+String(report.mes).slice(0,7)+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
      function summaryAmount(value){
    if(value==null||!Number.isFinite(Number(value)))return 'Saldo sin certificar';
    const amount=Math.abs(Number(value));
    const formatted=new Intl.NumberFormat('fr-FR',{maximumFractionDigits:2}).format(amount);
    if(Number(value)>0)return 'Faltante $'+formatted;
    if(Number(value)<0)return 'Sobrante $'+formatted;
    return 'Cuadre perfecto $'+formatted;
  }
  function syncSummaryVisibility(){
    const summary=document.getElementById('bc-economic-summary');
    const economic=document.getElementById('bc-economic-dashboard');
    const markup=document.getElementById('bc-markup-dashboard');
    if(!summary||!economic||!markup)return;
    summary.hidden=!!economic.hidden&&!!markup.hidden;
  }
  function bindDashboardDisclosure(){
    const toggle=document.querySelector('[data-bc-econ-toggle]');
    const content=document.getElementById('bc-economic-summary-content');
    if(!toggle||!content||toggle.dataset.bound==='1')return;
    toggle.dataset.bound='1';
    toggle.addEventListener('click',()=>{
      const expanded=toggle.getAttribute('aria-expanded')==='true';
      toggle.setAttribute('aria-expanded',expanded?'false':'true');
      content.hidden=expanded;
    });
    if(typeof MutationObserver==='function'){
      const observer=new MutationObserver(syncSummaryVisibility);
      ['bc-economic-dashboard','bc-markup-dashboard'].forEach(id=>{
        const node=document.getElementById(id);
        if(node)observer.observe(node,{attributes:true,attributeFilter:['hidden']});
      });
    }
    syncSummaryVisibility();
  }
  if(typeof document!=='undefined'&&document.addEventListener){
    document.addEventListener('click',event=>{
      const button=event.target&&event.target.closest?event.target.closest('[data-bc-econ-toggle]'):null;
      if(button)bindDashboardDisclosure();
    },true);
  }
  async function refreshDashboard(){
    const el=document.getElementById('bc-economic-dashboard');if(!el)return;
    bindDashboardDisclosure();
    const wrapper=document.getElementById('bc-economic-summary');
    const summaryValue=document.getElementById('bc-economic-summary-value');
    const uid=owner();
    if(!uid||!canRead()){
      el.hidden=true;el.textContent='';if(summaryValue)summaryValue.textContent='Sin acceso al balance económico';
      last=null;lastOwner='';lastFetch=0;dashboardSeq++;syncSummaryVisibility();return;
    }
    if(uid!==lastOwner){el.hidden=true;el.textContent='';lastOwner=uid;lastFetch=0;dashboardSeq++;dashboardInFlight=false;}
    if(dashboardInFlight||Date.now()-lastFetch<60000){syncSummaryVisibility();return;}
    const seq=++dashboardSeq;dashboardInFlight=true;
    try{
      const r=await rpc('bc7_payroll_economic_month',{p_mes:monthKey()+'-01'});
      if(seq!==dashboardSeq||uid!==owner()||!canRead())return;
      const stores=Array.isArray(r.almacenes)?r.almacenes:[];
      const cueStores=stores.filter(s=>/cueva/i.test(String(s.almacen||'')));
      const cue=cueStores[0]||stores[0]||null;
      if(summaryValue)summaryValue.textContent=cue?String(cue.almacen||'Cafetería La Cueva')+' · '+summaryAmount(cue.saldo_cierre):'Balance pendiente de certificación';
      el.hidden=false;
      el.innerHTML=(stores.length?stores.map(s=>'<section class="bc-economic-store"><strong>'+esc(s.almacen)+'</strong><p>'+esc(balance(s.saldo_cierre))+'</p><small>Sobrante antes de reservas pendientes: '+esc(fmt(s.sobrante_disponible))+'</small></section>').join(''):'<p>Balance acumulado pendiente de saldo inicial certificado.</p>')+'<p class="muted">Ganancia limpia: '+esc(Number(r.resumen?.ganancia_jornadas_en_politica)===0?'Sin jornadas desde el corte':fmt(r.resumen?.ganancia_limpia))+' · Bajas (precio de venta): '+esc(Number(r.resumen?.ganancia_jornadas_en_politica)===0?'Sin jornadas desde el corte':fmt(r.resumen?.bajas_venta))+'</p>';
      if(wrapper)wrapper.hidden=false;
      lastFetch=Date.now();
    }catch(e){
      if(seq===dashboardSeq&&uid===owner()){
        el.hidden=true;el.textContent='';
        if(summaryValue)summaryValue.textContent='No se pudo consultar el balance';
        lastFetch=Date.now();
      }
    }finally{
      if(seq===dashboardSeq)dashboardInFlight=false;
      syncSummaryVisibility();
    }
  }
  window.BCPayrollEconomic={mount,refreshDashboard,reportHtml,balance};
})();
