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
  const reason=s=>({SOBRANTE_NO_DISPONIBLE:'El sobrante ya está comprometido',SUCESOR_SIN_SOBRANTE:'El turno siguiente no tuvo sobrante',FALTANTE_SUPERA_SALARIO:'El faltante supera el salario',SALARIO_CERO_REQUIERE_LIQUIDACION:'Salario cero; requiere cierre sin transferencia',DESCUENTOS_PREVIOS_REQUIEREN_CLASIFICACION:'Identificar descuentos anteriores',REVISION_ANTERIOR_PENDIENTE:'Resolver primero el turno anterior',EVIDENCIA_ANTERIOR_INCOMPLETA:'Hay turnos anteriores sin evidencia económica certificada',EVIDENCIA_INCOMPLETA:'Evidencia incompleta',COMPENSACION_CALCULADA:'Compensación calculada'}[s]||s||'');
  let last=null, dashboardSeq=0, dashboardInFlight=false, lastFetch=0, lastOwner='', monthSeq=0;
  function rowHtml(r){
    const trace=(r.fuentes_compensacion||[]).map(x=>esc(x.fecha)+': '+esc(fmt(x.importe))).join(' · ');
    const review=r.estado==='REVISION_MANUAL'&&r.revision?'<button type="button" class="cc-accion" data-bcecon-review="'+esc(r.salario_id)+'" data-bcecon-discounts="'+esc(r.descuentos)+'">Revisar liquidación</button>':'';
    return '<tr><td>'+esc(r.dependienta)+'<br><small>'+esc(r.almacen)+'</small></td><td>'+esc(r.fecha_inicio)+' – '+esc(r.fecha_fin)+'</td><td>'+esc(r.aplica_ganancia_limpia===false?'Anterior al corte':fmt(r.ganancia_limpia))+'</td><td>'+esc(r.aplica_ganancia_limpia===false?'Anterior al corte':fmt(r.bajas_venta))+'</td><td>'+esc(r.diferencia==null?'Pendiente':fmt(r.diferencia))+'</td><td>'+esc(fmt(r.salario_bruto))+'</td><td>'+esc(fmt(r.compensacion))+(trace?'<br><small>'+trace+'</small>':'')+'</td><td>'+esc(fmt(r.descuentos))+'</td><td>'+esc(r.estado==='RETENIDO'||r.estado==='REVISION_MANUAL'?'Retenido · provisional '+fmt(r.salario_neto):fmt(r.neto_certificado??r.salario_neto))+'</td><td>'+esc(status(r.estado))+(r.pagado_en?'<br><small>'+esc(String(r.pagado_en).slice(0,10))+'</small>':'')+(r.revision?'<br><small>'+esc(reason(r.revision))+'</small>':'')+review+'</td></tr>';
  }
  function livePreviewHtml(rows){
    if(!Array.isArray(rows)||!rows.length)return '';
    return '<section class="bc-economic-progress"><h3>Jornadas en curso · avance provisional</h3>'+
      rows.map(r=>'<article class="rep-fila"><div><strong>'+esc(r.almacen)+'</strong><small> · '+esc(r.fecha)+' – '+esc(r.fecha_fin||r.fecha)+'</small>'+
      '<p>Efectivo aprobado: <strong>'+esc(fmt(r.efectivo_aprobado))+'</strong> · '+esc(r.dias_aprobados)+' día(s). '+esc(r.dias_sin_entrega)+' sin entrega aprobada.</p>'+
      '<p>Ventas ya atribuidas por cambios de precio: <strong>'+esc(fmt(r.ventas_atribuidas))+'</strong> · '+esc(r.unidades_atribuidas)+' unidades.</p>'+
      '<p>Salario sobre esas ventas: '+esc(fmt(r.salario_sobre_atribuidas))+' (no es el salario total ni está listo para pagar).</p>'+
      '<p>Ganancia bruta parcial de tramos con costo registrado: '+esc(r.bruta_parcial==null?'Sin costo acreditado':fmt(r.bruta_parcial))+' · '+esc(r.tramos_con_costo)+'/'+esc(r.tramos)+' tramos.</p>'+
      (r.ventas_totales_provisionales!=null?'<p>Ventas totales provisionales: <strong>'+esc(fmt(r.ventas_totales_provisionales))+'</strong> · Salario provisional: '+esc(fmt(r.salario_total_provisional))+'</p>':'')+
      '<p class="muted">Ganancia limpia: '+esc(r.ganancia_limpia_provisional!=null?fmt(r.ganancia_limpia_provisional)+' (provisional)':!r.final_confirmado?'Falta inventario final':!r.politica_activa?'Fuera de la política económica':'Pendiente de conciliar costos, bajas y gastos')+'. '+(!r.politica_activa?'Control económico aún no aplicable a esta jornada. ':'')+'El efectivo no equivale a las ventas totales.</p></div></article>').join('')+'</section>';
  }
  function reportHtml(report){
    const t=report.resumen||{}, stores=report.almacenes||[],rows=report.filas||[],coverage=report.cobertura;
    return (coverage&&Number(coverage.turnos_sin_nomina)>0?'<p role="status"><strong>Cobertura parcial:</strong> '+esc(coverage.turnos_con_nomina)+' de '+esc(coverage.turnos_aprobados)+' turnos aprobados tienen nómina congelada. Los importes siguientes son parciales; no equivalen al total del mes.</p>':'')+'<div class="resumen-grid">'+[['Ganancia limpia',Number(t.ganancia_jornadas_en_politica)===0?'Sin jornadas desde el corte':fmt(t.ganancia_limpia)],['Bajas (precio de venta)',Number(t.ganancia_jornadas_en_politica)===0?'Sin jornadas desde el corte':fmt(t.bajas_venta)],['Salario bruto',fmt(t.salario_bruto)],['Descuentos',fmt(t.descuentos)],['Neto listo o conciliando',fmt(t.neto_listo)],['Salario acreditado',fmt(t.salario_pagado)],['Neto retenido provisional',fmt(t.neto_retenido_provisional)],['Descuentos automáticos',fmt(t.descuentos_automaticos)],['Salarios acreditados',String(t.pagados??0)+' / '+String(t.salarios??0)]].map(x=>'<div class="resumen-card"><div class="valor">'+esc(x[1])+'</div><div class="etiqueta">'+esc(x[0])+'</div></div>').join('')+'</div>'+
      (t.ganancia_jornadas_en_politica!=null?'<p class="muted">Ganancia de jornadas desde el corte: '+esc(t.ganancia_jornadas_con_importe)+' / '+esc(t.ganancia_jornadas_en_politica)+' con cálculo completo. No representa meses anteriores al inicio.</p>':'')+
      '<div>'+ (stores.length?stores.map(s=>'<article class="rep-fila"><div><strong>'+esc(s.almacen)+'</strong><p>Apertura: '+esc(balance(s.saldo_apertura))+'</p><p>Saldo recalculado: '+esc(balance(s.saldo_cierre))+'</p><p>Sobrante de fuentes del período aún disponible: '+esc(fmt(s.sobrante_disponible))+'</p></div></article>').join(''):'<p class="muted">Saldo inicial pendiente de conciliación y activación por almacén. No se modifican salarios históricos.</p>')+'</div>'+
      (report.avance_no_disponible?'<p class="muted">No se pudo consultar el avance de jornadas abiertas.</p>':livePreviewHtml(report.jornadas_en_curso))+activationHtml(report)+
      '<p class="muted">Mes según fecha final del turno. Los saldos históricos se recalculan con las resoluciones actuales y pueden cambiar cuando se aprueba el turno sucesor; no son un cierre contable inmutable. Positivo: faltante; negativo: sobrante. Ganancia limpia: margen bruto menos bajas a precio de venta, salario devengado y gastos operativos. No incluye retiros salariales ni reinversión como nuevo gasto. Solo desde la fecha de política; los registros anteriores quedan fuera.</p>'+
      '<div style="overflow-x:auto"><table class="tabla" aria-label="Resumen económico mensual"><thead><tr>'+['Dependienta','Cuadres','Ganancia limpia','Bajas (venta)','Faltante/sobrante','Salario','Compensado','Descuentos','Neto','Pago'].map(x=>'<th scope="col">'+x+'</th>').join('')+'</tr></thead><tbody>'+rows.map(rowHtml).join('')+'</tbody></table></div>'+
      (!rows.length?'<p>No hay salarios congelados en el mes seleccionado.</p>':'');
  }
  function activationHtml(report){
    const stores=report.almacenes_configurables||[];
    if(!stores.length)return '<p class="muted">No hay almacenes pendientes de activar según el servidor. Consulta el estado de las políticas existentes arriba.</p>';
    return '<details open class="bc-economic-activation"><summary><strong>Activar control económico para nuevos turnos</strong></summary><p>Confirma el almacén, la fecha inicial y el saldo certificado. No modifica salarios anteriores. Positivo = faltante; negativo = sobrante.</p>'+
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
      const note=prompt('Motivo de la revisión (obligatorio). No se acredita ningún salario directamente desde esta pantalla.');
      if(!note||note.trim().length<5)return;
      const prior=prompt('De los descuentos salariales existentes, ¿qué importe ya recuperó el faltante? CUP. Si no corresponde, introduce 0.','0');
      if(prior===null)return;
      const amount=Number(prior);if(!Number.isFinite(amount)||amount<0||amount>Number(b.dataset.bceconDiscounts))return;
      b.disabled=true;
      try{const r=await rpc('bc7_payroll_economic_review',{p_salary_id:b.dataset.bceconReview,p_prior_shortage_discount:amount,p_motivo:note.trim()});await refresh();host.querySelector('[data-bcecon-status]').textContent=r.estado==='RESUELTO'?'Revisión resuelta. El pago sigue el modo de Nómina.':reason(r.razon);}
      catch(e){host.querySelector('[data-bcecon-status]').textContent=String(e.message||e);}
      finally{b.disabled=false;}
    });
    host.querySelector('[data-bcecon-month]').addEventListener('change',refresh);
    host.addEventListener('change',event=>{if(!event.target.matches('[data-bcecon-store]'))return;const date=host.querySelector('[data-bcecon-start]');const min=event.target.selectedOptions[0]?.dataset.min||'';if(date){date.min=min;if(min&&date.value&&date.value<min)date.value='';}});
    refresh();
  }
  // Formula injection protection for text fields opened in spreadsheet software.
  function exportCsv(report){
    const fields=['dependienta','almacen','fecha_inicio','fecha_fin','ganancia_limpia','bajas_venta','aplica_ganancia_limpia','ganancia_limpia_estado','bajas_costo_estimado','diferencia','salario_bruto','compensacion','descuentos','salario_neto','neto_certificado','estado','pagado_en','transaccion_id','revision'];
    const cell=(v,k)=>{if(v==null)return '';let s=String(v);if(typeof v!=='number'&&/^[\s]*[=+\-@]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
    const csv='\ufeff'+[fields.join(';'),...(report.filas||[]).map(r=>fields.map(k=>cell(r[k],k)).join(';'))].join('\r\n');
    const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download='battlecruiser-economia-'+String(report.mes).slice(0,7)+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
  }
  async function refreshDashboard(){
    const el=document.getElementById('bc-economic-dashboard');if(!el)return;
    const uid=owner();if(!uid||!canRead()){el.hidden=true;el.textContent='';last=null;lastOwner='';lastFetch=0;dashboardSeq++;return;}
    if(uid!==lastOwner){el.hidden=true;el.textContent='';lastOwner=uid;lastFetch=0;dashboardSeq++;dashboardInFlight=false;}
    if(dashboardInFlight||Date.now()-lastFetch<60000)return;
    const seq=++dashboardSeq;dashboardInFlight=true;
    try{
      const r=await rpc('bc7_payroll_economic_month',{p_mes:monthKey()+'-01'});
      if(seq!==dashboardSeq||uid!==owner()||!canRead())return;
      const stores=r.almacenes||[];el.hidden=false;
      el.innerHTML='<h3>Balance económico mensual</h3>'+ (stores.length?stores.map(s=>'<p><strong>'+esc(s.almacen)+'</strong> · '+esc(balance(s.saldo_cierre))+'<br><small>Sobrante disponible: '+esc(fmt(s.sobrante_disponible))+'</small></p>').join(''):'<p>Balance acumulado pendiente de saldo inicial certificado.</p>')+'<p class="muted">Ganancia limpia: '+esc(Number(r.resumen?.ganancia_jornadas_en_politica)===0?'Sin jornadas desde el corte':fmt(r.resumen?.ganancia_limpia))+' · Bajas (precio de venta): '+esc(Number(r.resumen?.ganancia_jornadas_en_politica)===0?'Sin jornadas desde el corte':fmt(r.resumen?.bajas_venta))+'</p><button type="button" class="cc-accion" data-bcpay-open-admin data-bcpay-open-section="economy">Ver detalle en Nómina</button>';
      lastFetch=Date.now();
    }catch(e){if(seq===dashboardSeq&&uid===owner()){el.hidden=true;el.textContent='';lastFetch=Date.now();}}
    finally{if(seq===dashboardSeq)dashboardInFlight=false;}
  }
  window.BCPayrollEconomic={mount,refreshDashboard,reportHtml,balance};
})();