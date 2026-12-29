(function(){
  'use strict';
  const CC_URL='https://zqgmjwfvluboiporytcq.supabase.co';
  const CC_KEY='sb_publishable_fyqk_L78-Kv--pmzbIsqPw_iWFjVLug';
  const EDGE=CC_URL+'/functions/v1/bc-payroll-bridge';
  let loading=false,autoProcessing=false,lastHost=null;
  const esc=value=>typeof escHtml==='function'?escHtml(value):String(value??'').replace(/[&<>"']/g,s=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s]));
  const money=value=>typeof window.money==='function'?window.money(value):Number(value||0).toFixed(2);
  function api(){return window.client||(typeof client!=='undefined'?client:null);}
  async function rpc(name,args){
    const supa=api();if(!supa)throw new Error('BattleCruiser no está conectado.');
    const result=await supa.rpc(name,args||{});if(result.error)throw result.error;return result.data;
  }
  async function invoke(payload){
    const supa=api();if(!supa?.auth?.getSession)throw new Error('No hay sesión activa en BattleCruiser.');
    const sessionResult=await supa.auth.getSession();
    const token=sessionResult?.data?.session?.access_token;
    if(!token)throw new Error('Inicia sesión como Dueño para operar nómina.');
    const response=await fetch(EDGE,{method:'POST',headers:{apikey:CC_KEY,Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(payload),cache:'no-store'});
    let data={};try{data=await response.json();}catch(_){}
    if(!response.ok||data.ok===false)throw new Error(data.error||'La operación segura de nómina no fue confirmada.');
    return data;
  }
  async function invokeReservation(payload){
    const supa=api(),session=await supa?.auth?.getSession();
    const token=session?.data?.session?.access_token;
    if(!token)throw new Error('Inicia sesión para operar nómina.');
    const response=await fetch('https://papxnkkjtkxsitcsvcme.supabase.co/functions/v1/bc-salary-reservation',{
      method:'POST',headers:{apikey:'sb_publishable_pczHaS1JDPGrEA31vdbOLg_1l2qFhbm',Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify(payload),cache:'no-store'
    });
    const result=await response.json().catch(()=>({}));
    if(!response.ok||result.ok!==true)throw new Error(result.error||'El retiro aún no está confirmado. Reintenta con la misma referencia.');
    return result;
  }
  async function registerSalary(payload){
    const result=await invokeReservation({action:'register_salary',payload});
    if(!result.expense_id||!['RESERVADO','APROBADO'].includes(result.estado))throw new Error('El saldo CuevaCoin todavía no está reservado.');
    return result.expense_id;
  }
  async function loadAdminData(){
    const calls=await Promise.allSettled([
      rpc('bc7_payroll_list_employees'),
      rpc('bc7_payroll_list_salaries'),
      rpc('bc7_payroll_list_pending_withdrawals'),
      rpc('bc7_payroll_get_settings'),
      invoke({action:'list_dependents'})
    ]);
    const names=['empleados','salarios','retiros','configuracion','dependientes'];
    const data={empleados:[],salarios:[],retiros:[],configuracion:{modo_pago:'MANUAL'},dependientes:[]};
    const errors=[];
    calls.forEach((item,index)=>{
      if(item.status==='rejected'){errors.push(names[index]+': '+String(item.reason?.message||item.reason));return;}
      const value=item.value;
      if(names[index]==='dependientes')data.dependientes=Array.isArray(value.dependents)?value.dependents:[];
      else if(names[index]==='configuracion')data.configuracion=value||data.configuracion;
      else data[names[index]]=Array.isArray(value)?value:[];
    });
    data.errors=errors;return data;
  }
  const payrollMonths=['enero','febrero','marzo','abril','mayo','junio','julio','agosto','septiembre','octubre','noviembre','diciembre'];
  function payrollDate(value){
    const match=String(value||'').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return match?{year:match[1],month:Number(match[2]),day:Number(match[3])}:null;
  }
  function payrollPeriod(start,end){
    const a=payrollDate(start),b=payrollDate(end);
    if(!a||!b)return String(start||'—')+(end&&end!==start?' – '+String(end):'');
    if(a.year===b.year&&a.month===b.month)return a.day+'–'+b.day+' '+payrollMonths[b.month-1];
    const format=x=>x.day+' '+payrollMonths[x.month-1]+(a.year===x.year?'':' '+x.year);
    return format(a)+' – '+format(b);
  }
  function payrollShortPeriod(start,end){
    const a=payrollDate(start),b=payrollDate(end),months=['ENE','FEB','MAR','ABR','MAY','JUN','JUL','AGO','SEP','OCT','NOV','DIC'];
    if(!a||!b)return String(start||'—')+(end&&end!==start?' – '+String(end):'');
    if(a.year===b.year&&a.month===b.month)return String(a.day)+(a.day===b.day?'':'–'+b.day)+' '+months[b.month-1];
    return a.day+' '+months[a.month-1]+' – '+b.day+' '+months[b.month-1];
  }
  function withSalaryNeighbors(rows){
    const all=Array.isArray(rows)?rows:[];
    return all.map(item=>{
      const previous=all.filter(candidate=>candidate.id!==item.id&&String(candidate.almacen_id||'')===String(item.almacen_id||'')&&candidate.fecha_fin&&item.fecha_inicio&&String(candidate.fecha_fin)<String(item.fecha_inicio)).sort((a,b)=>String(b.fecha_fin).localeCompare(String(a.fecha_fin)))[0];
      const successor=all.find(candidate=>item.sucesor_turno_id&&String(candidate.turno_id||'')===String(item.sucesor_turno_id));
      return Object.assign({},item,{antecesor_nombre:previous?.empleado_nombre||'',antecesor_fecha_inicio:previous?.fecha_inicio||'',antecesor_fecha_fin:previous?.fecha_fin||'',sucesor_jornada_empleado:successor?.empleado_nombre||item.sucesor_empleado||'',sucesor_fecha_inicio:successor?.fecha_inicio||item.sucesor_fecha||'',sucesor_fecha_fin:successor?.fecha_fin||item.sucesor_fecha||''});
    });
  }
  function salaryCard(item,mode){
    const DOLLAR=String.fromCharCode(36);
    const status=String(item.estado||'').toUpperCase();
    const states={RETENIDO:{label:'Pendiente de validación',kind:'held',message:'Esperando validación de la Jornada sucesora.'},LISTO_PARA_PAGO:{label:'Pendiente de pago',kind:'ready',message:'Listo para acreditar.'},PROCESANDO:{label:'Pago en curso',kind:'processing',message:'El pago está siendo conciliado con CuevaCoin.'},PAGADO:{label:'Pagado',kind:'paid',message:'Pago registrado en CuevaCoin.'},REVISION_MANUAL:{label:'Pendiente de liquidar',kind:'ready',message:'Introduce el descuento total y pulsa Pagar.'}};
    const state=states[status]||{label:status||'Estado pendiente',kind:'neutral',message:''};
    const rates=Array.isArray(item.porcentaje_resumen)?item.porcentaje_resumen:[];
    const rateText=Array.from(new Set(rates.map(x=>(x.porcentaje??'—')+'%'))).join(' / ')||'—';
    const decision=String(item.decision_descuento||'PENDIENTE').toUpperCase();
    const gross=Number(item.salario_bruto),totalDiscount=Number(item.descuentos_aprobados||0);
    const validGross=Number.isFinite(gross)&&gross>0,validDiscount=Number.isFinite(totalDiscount)&&totalDiscount>=0&&totalDiscount<gross;
    const net=validGross&&validDiscount?Math.round((gross-totalDiscount)*100)/100:0;
    const canPrepare=mode!=='AUTOMATICO'&&['REVISION_MANUAL','LISTO_PARA_PAGO'].includes(status)&&item.cc_vinculado===true&&validGross;
    const canPay=mode!=='AUTOMATICO'&&status==='LISTO_PARA_PAGO'&&item.cc_vinculado===true&&Number.isFinite(Number(item.salario_neto))&&Number(item.salario_neto)>0;
    const editable=canPrepare&&decision==='PENDIENTE';
    const savedDiscount=Number(item.descuento_adicional_monto||0),displayDiscount=totalDiscount;
    const automaticPlan=item.snapshot?.compensacion_faltantes;
    const canReopenAutomatic=status==='LISTO_PARA_PAGO'&&decision==='PENDIENTE'&&Number(automaticPlan?.descuento||0)>0&&Math.abs(Number(automaticPlan?.descuento||0)-totalDiscount)<0.005&&Number(automaticPlan?.descuento_previo_faltante||0)===0&&!savedDiscount;
    const minTotal=canReopenAutomatic?0:totalDiscount;
    const maxDiscount=validGross?Math.max(0,Math.floor((gross-0.01)*100)/100):0;
    const discountControl=editable
      ?'<div class="bc-payroll-editable-money"><span>'+DOLLAR+'</span><input type="number" inputmode="decimal" min="'+minTotal.toFixed(2)+'" max="'+maxDiscount.toFixed(2)+'" step="0.01" value="'+Math.min(totalDiscount,maxDiscount).toFixed(2)+'" aria-label="Descuento total de '+esc(item.empleado_nombre||'la dependienta')+'" data-bcpay-discount-input data-base-gross="'+gross.toFixed(2)+'" autocomplete="off"></div><small class="bc-payroll-discount-help">Descuento total de la jornada. El neto y el balance económico se actualizan juntos al pagar.</small>'
      :'<strong class="bc-payroll-static-money">'+DOLLAR+esc(money(displayDiscount))+'</strong>';
    const payButton=status==='PAGADO'?'':'<button type="button" class="cc-accion bc-payroll-primary" data-bcpay-pay="'+esc(item.id)+'" data-decision="'+esc(decision)+'" data-base-gross="'+(validGross?gross.toFixed(2):'0.00')+'" data-base-discount="'+(Number.isFinite(totalDiscount)?totalDiscount.toFixed(2):'0.00')+'" data-allowed="'+(canPay||canPrepare?'true':'false')+'" '+(canPay||canPrepare?'':'disabled')+'>PAGAR</button>';
    let blockedReason='';
    if(status==='REVISION_MANUAL'&&mode==='AUTOMATICO')blockedReason='La modalidad automática gestiona esta nómina.';
    else if(status==='REVISION_MANUAL'&&!canPrepare)blockedReason=!item.cc_vinculado?'Falta vincular la cuenta CuevaCoin.':'La evidencia económica de esta jornada no permite preparar el pago.';
    else if(status==='RETENIDO')blockedReason='Esperando la validación de la Jornada sucesora.';
    else if(status==='PROCESANDO')blockedReason='Pago en conciliación.';
    else if(status==='LISTO_PARA_PAGO'&&!item.cc_vinculado)blockedReason='Falta vincular la cuenta CuevaCoin.';
    else if(status==='LISTO_PARA_PAGO'&&!validGross)blockedReason='El salario bruto no es válido.';
    else if(status==='LISTO_PARA_PAGO'&&mode==='AUTOMATICO')blockedReason='La modalidad automática gestiona este pago.';
    const successorName=item.sucesor_jornada_empleado||item.sucesor_empleado||'No registrada';
    const successorPeriod=payrollShortPeriod(item.sucesor_fecha_inicio||item.sucesor_fecha,item.sucesor_fecha_fin||item.sucesor_fecha);
    const successor=successorName==='No registrada'?'No registrada':successorName+(successorPeriod?' · '+successorPeriod:'');
    const predecessor=item.antecesor_nombre?item.antecesor_nombre+' · '+payrollShortPeriod(item.antecesor_fecha_inicio,item.antecesor_fecha_fin):'No registrada';
    const priorDiscount=Math.max(0,Number(item.descuentos_aprobados||0)-Number(item.descuento_adicional_monto||0));
    const detailProblem='';
    const lastError=item.ultimo_error?'<p class="bc-payroll-detail-note is-review">'+esc(item.ultimo_error)+'</p>':'';
    const decisionDetail=decision==='PENDIENTE'?'':'<p><small>Decisión de descuento</small><strong>'+(decision==='CON_DESCUENTO'?'Descuento aplicado':'Sin descuento adicional')+'</strong></p>';
    const priorDiscountDetail=priorDiscount>0?'<p><small>Descuentos ya incluidos en el neto</small><strong>'+DOLLAR+esc(money(priorDiscount))+'</strong></p>':'';
    const instruction=editable?'Introduce el descuento total de la jornada y pulsa Pagar.':blockedReason||state.message;
    const netLabel=validGross&&validDiscount?DOLLAR+money(net):'Requiere revisión';
    return '<article class="bc-payroll-salary" data-bcpay-salary-card="'+esc(item.id)+'">'+
      '<header class="bc-payroll-card-head"><div class="bc-payroll-person"><h5>'+esc(item.empleado_nombre||'Dependienta')+'</h5><p>'+esc(payrollPeriod(item.fecha_inicio,item.fecha_fin))+' · '+esc(item.almacen_nombre||'Almacén')+'</p></div><span class="bc-payroll-status is-'+state.kind+'">'+esc(state.label)+'</span></header>'+
      '<div class="bc-payroll-compact-values"><div class="bc-payroll-amount"><small>Venta total</small><strong>'+DOLLAR+esc(money(item.ventas_total))+'</strong></div><div class="bc-payroll-amount"><small>Descuento total</small>'+discountControl+'</div><div class="bc-payroll-amount bc-payroll-payable"><small>Neto a pagar</small><strong data-bcpay-net-preview>'+esc(netLabel)+'</strong></div></div>'+
      '<div class="bc-payroll-payment-row"><div class="bc-payroll-payment-hint">'+(instruction?'<small>'+esc(instruction)+'</small>':'')+'</div>'+(payButton||'')+'</div>'+
      '<details class="bc-payroll-more"><summary>DETALLES</summary><div class="bc-payroll-detail-grid"><p><small>Porcentaje de pago</small><strong>'+esc(rateText)+'</strong></p><p><small>Cuenta CuevaCoin</small><strong class="'+(item.cc_vinculado?'is-ok':'is-review')+'">'+(item.cc_vinculado?'Vinculada':'Falta vincular')+'</strong></p><p class="bc-payroll-successor"><small>Jornada sucesora</small><strong>'+esc(successor)+'</strong></p><p class="bc-payroll-successor"><small>Jornada antecesora</small><strong>'+esc(predecessor)+'</strong></p>'+(priorDiscountDetail||'')+(decisionDetail||'')+(detailProblem||'')+(lastError||'')+'</div></details></article>';
  }
  function withdrawalCard(item){
    return '<article class="bc-payroll-withdrawal" data-bcpay-withdrawal-id="'+esc(item.id)+'">'+
      '<header class="bc-payroll-card-head"><div><h5>'+esc(item.beneficiario_nombre||'Dependienta')+'</h5><p>'+esc(item.almacen_nombre||'Almacén')+' · '+esc(item.concepto||'Retiro de salario')+'</p></div>'+
      '<span class="bc-payroll-status is-processing">'+esc(item.cuevacoin_pago_estado==='RESERVADO'?'SALDO RESERVADO':item.estado||'PENDIENTE')+'</span></header>'+
      '<div class="bc-payroll-net"><small>Efectivo por confirmar</small><strong>'+esc(money(item.monto))+' CUP</strong></div>'+
      ((item.descripcion||item.cuevacoin_pago_error)?'<details class="bc-payroll-more"><summary>Ver detalle</summary><div class="bc-payroll-detail-grid">'+
        (item.descripcion?'<p class="bc-payroll-successor"><small>Descripción</small><strong>'+esc(item.descripcion)+'</strong></p>':'')+
        (item.cuevacoin_pago_error?'<p class="bc-payroll-detail-note is-review">Revisión: '+esc(item.cuevacoin_pago_error)+'</p>':'')+
      '</div></details>':'')+
      '<div class="bc-payroll-actions"><button type="button" class="cc-accion bc-payroll-primary" data-bcpay-withdraw="'+esc(item.id)+'">'+(item.cuevacoin_pago_estado==='RESERVADO'?'Confirmar efectivo (sin otro descuento)':'Confirmar efectivo y descontar saldo')+'</button>'+
      '<button type="button" class="cc-accion bc-payroll-secondary" data-bcpay-reject="'+esc(item.id)+'">Rechazar</button></div>'+
      '<p class="bc-payroll-action-hint">Si el saldo ya está reservado, confirmar no vuelve a descontarlo. Al rechazar, se devuelve la reserva.</p></article>';
  }
  function partitionSalaries(rows){
    const pending=[],paid=[];
    for(const item of rows||[]){
      if(String(item.estado||'').toUpperCase()==='PAGADO')paid.push(item);
      else pending.push(item);
    }
    return {pending,paid};
  }
  function adminHtml(data){
    const dependents=data.dependientes||[];
    const employeeRows=(data.empleados||[]).map(employee=>{
      const options='<option value="">Seleccionar cuenta activa de CuevaCoin</option>'+dependents.map(profile=>
        '<option value="'+esc(profile.id)+'" '+(String(profile.id)===String(employee.cc_perfil_id)?'selected':'')+'>'+
        esc(profile.nombre||profile.usuario||'Cuenta dependiente')+' · '+esc(profile.usuario||'')+'</option>'
      ).join('');
      return '<article class="rep-fila"><div class="rep-fila-principal"><strong>'+esc(employee.nombre)+'</strong>'+
        '<span class="muted">'+(employee.vinculado?'Cuenta CuevaCoin confirmada':'Sin vínculo confirmado')+'</span></div>'+
        '<div class="btn-row"><select aria-label="Cuenta CuevaCoin para '+esc(employee.nombre)+'" data-bcpay-map-select="'+esc(employee.bc_usuario_id)+'">'+options+'</select>'+
        '<button type="button" class="cc-accion" data-bcpay-map-save="'+esc(employee.bc_usuario_id)+'">Confirmar vínculo</button></div></article>';
    }).join('');
    const mappings='<details class="bc-payroll-mappings"><summary>Vincular cuentas de nómina · confirmación manual</summary>'+
      '<p class="muted">Cada vínculo debe confirmarlo el Dueño. Solo aparecen perfiles activos marcados como dependientes en CuevaCoin; no se vincula por nombre automáticamente.</p>'+
      (dependents.length?'':'<p class="lista-estado">No hay cuentas dependientes activas disponibles en CuevaCoin.</p>')+
      (employeeRows||'<p class="lista-estado">No hay dependientas activas en BattleCruiser.</p>')+'</details>';
    const mode=String(data.configuracion?.modo_pago||'MANUAL').toUpperCase();
    const salaryRows=withSalaryNeighbors(data.salarios);
    const {pending,paid}=partitionSalaries(salaryRows);
    const salaries=pending.map(item=>salaryCard(item,mode)).join('')||'<p class="lista-estado">No hay salarios pendientes de acreditar.</p>';
    const history=(paid.map(item=>salaryCard(item,mode)).join('')||'<p class="lista-estado">Todavía no hay salarios acreditados.</p>');
    const withdrawals=(data.retiros||[]).map(withdrawalCard).join('')||'<p class="lista-estado">No hay retiros de salario pendientes.</p>';
    const errorText=(data.errors||[]).map(x=>'<p class="lista-estado">No se pudo consultar '+esc(x)+'</p>').join('');
    const tabs=[['pending','Salarios',pending.length],['withdrawals','Retiros',(data.retiros||[]).length],['history','Historial',paid.length],['economy','Economía',null],['settings','Configuración',null]];
    const tabButtons=tabs.map(([id,label,count])=>'<button type="button" role="tab" id="bc-pay-tab-'+id+'" aria-controls="bc-pay-panel-'+id+'" aria-selected="false" tabindex="-1" data-bcpay-tab="'+id+'">'+label+(count==null?'':' <small>'+count+'</small>')+'</button>').join('');
    const panel=(id,content)=>'<section role="tabpanel" id="bc-pay-panel-'+id+'" aria-labelledby="bc-pay-tab-'+id+'" data-bcpay-panel="'+id+'" hidden>'+content+'</section>';
    return '<section class="bc-bloque bc-payroll-admin">'+
      '<nav class="bc-payroll-tabs" role="tablist" aria-label="Secciones de nómina">'+tabButtons+'</nav>'+
      errorText+'<p class="bc-payroll-feedback muted" data-bcpay-status role="status" aria-live="polite"></p>'+
      panel('pending','<h3>Salarios pendientes</h3><p class="muted">Consulta qué salarios están retenidos, listos para acreditar o requieren revisión.</p>'+salaries)+
      panel('withdrawals','<h3>Retiros de salario</h3><p class="muted">Confirma únicamente el efectivo realmente entregado a la dependienta.</p>'+withdrawals)+
      panel('history','<h3>Historial de acreditaciones</h3>'+history)+
      panel('economy','<section data-bcecon-host="1"></section>')+
      panel('settings','<h3>Configuración de nómina</h3><div class="bc-payroll-settings"><label class="field"><span>Modo de acreditación de salarios</span><select data-bcpay-mode>'+
        '<option value="MANUAL" '+(mode==='MANUAL'?'selected':'')+'>Manual · cada pago requiere aprobación</option>'+
        '<option value="AUTOMATICO" '+(mode==='AUTOMATICO'?'selected':'')+'>Automático · pagar al validarse la sucesión</option></select></label>'+
        '<button type="button" class="cc-accion" data-bcpay-mode-save>Guardar modalidad</button>'+
        '<p class="muted">Configuración actual: '+(mode==='MANUAL'?'Manual':'Automático')+'.</p></div>'+
      mappings+'<details class="bc-payroll-guide"><summary>Cómo funciona nómina</summary><p>El pago se habilita cuando la jornada sucesora acepta la recepción física. Confirmar un retiro significa que el efectivo ya se entregó y descuenta el mismo importe de CuevaCoin.</p></details>')+'</section>';
  }
  function selectPayrollTab(target,id,focus=false){
    if(!target)return;
    const tabs=Array.from(target.querySelectorAll('[data-bcpay-tab]'));
    if(!tabs.some(t=>t.dataset.bcpayTab===id))id='pending';
    target.dataset.payrollTab=id;
    for(const tab of tabs){const active=tab.dataset.bcpayTab===id;tab.setAttribute('aria-selected',String(active));tab.tabIndex=active?0:-1;if(active&&focus)tab.focus();}
    for(const panel of target.querySelectorAll('[data-bcpay-panel]'))panel.hidden=panel.dataset.bcpayPanel!==id;
    if(id==='economy'){
      const host=target.querySelector('[data-bcecon-host]');
      if(host&&window.BCPayrollEconomic)window.BCPayrollEconomic.mount(host);
      else if(host)host.textContent='El módulo económico no está disponible. Actualiza BattleCruiser y vuelve a intentarlo.';
    }
  }
  function renderAdmin(target,data){
    const previous=target.dataset.payrollTab||'pending';
    const feedback=target.querySelector('[data-bcpay-status]')?.textContent||'';
    target.innerHTML=adminHtml(data);
    const status=target.querySelector('[data-bcpay-status]');if(status)status.textContent=feedback;
    selectPayrollTab(target,previous);
  }
  async function refreshAdmin(target){
    const data=await loadAdminData();renderAdmin(target,data);
    if(data.errors.length)target.dataset.hasErrors='true';else delete target.dataset.hasErrors;
    const mode=String(data.configuracion?.modo_pago||'MANUAL').toUpperCase();
    if(mode==='AUTOMATICO'&&!autoProcessing&&navigator.onLine){
      autoProcessing=true;
      try{const processed=await invoke({action:'process_automatic'});if(processed.processed>0){const updated=await loadAdminData();renderAdmin(target,updated);}}
      catch(error){const status=target.querySelector('[data-bcpay-status]');if(status)status.textContent='Automático pendiente de conciliación: '+(error.message||error);}
      finally{autoProcessing=false;}
    }
  }
  function ensureAdminModal(){
    let modal=document.getElementById('bc-payroll-admin-modal');
    if(modal)return modal;
    if(!document.getElementById('bc-payroll-admin-modal-style')){
      const style=document.createElement('style');
      style.id='bc-payroll-admin-modal-style';
      style.textContent=
        'body.bc-payroll-admin-modal-open{overflow:hidden}' +
        '#bc-payroll-admin-modal[hidden]{display:none!important}' +
        '#bc-payroll-admin-modal{position:fixed;inset:0;z-index:10070;display:flex;align-items:center;justify-content:center;padding:12px;background:rgba(3,10,8,.78);box-sizing:border-box}' +
        '#bc-payroll-admin-modal .bc-payroll-admin-surface{position:relative;display:flex;flex-direction:column;width:min(980px,100%);max-height:min(94vh,900px);overflow:hidden;border:1px solid rgba(212,176,92,.32);border-radius:14px;background:var(--stone,#122a24);box-shadow:0 24px 72px rgba(0,0,0,.62);color:var(--text)}' +
        '#bc-payroll-admin-modal .bc-payroll-admin-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-bottom:1px solid rgba(212,176,92,.18);flex:0 0 auto}' +
        '#bc-payroll-admin-modal .bc-payroll-admin-head h2{margin:0;font-family:Cormorant Garamond,serif;font-size:1.35rem;color:var(--gold-bright,var(--gold))}' +
        '#bc-payroll-admin-modal .bc-payroll-admin-close{width:36px;height:36px;border:1px solid var(--gold-dim);border-radius:8px;background:transparent;color:var(--text);font-size:20px;cursor:pointer}' +
        '#bc-payroll-admin-modal .bc-payroll-admin-modal-content{min-height:0;overflow:auto;overscroll-behavior:contain;padding:12px 16px 18px}' +
        '#bc-payroll-admin-modal .bc-payroll-admin-modal-content>#bc-payroll-admin-host{max-width:100%}' +
        '#bc-payroll-admin-modal .bc-payroll-admin-modal-content .bc-payroll-admin{margin:0!important}' +
        '#bc-payroll-admin-modal [data-bcpay-panel][hidden]{display:none!important}' +
        '#bc-payroll-admin-modal .bc-payroll-tabs{display:flex;gap:6px;overflow-x:auto;padding:5px 0 12px;scrollbar-width:thin;border-bottom:1px solid rgba(212,176,92,.18);margin-bottom:12px}' +
        '#bc-payroll-admin-modal .bc-payroll-tabs button{flex:0 0 auto;min-height:44px;padding:9px 12px;border:1px solid rgba(212,176,92,.25);border-radius:9px;background:transparent;color:var(--text);font:inherit;cursor:pointer}' +
        '#bc-payroll-admin-modal .bc-payroll-tabs button[aria-selected="true"]{background:var(--gold,#d4b05c);color:#18241d;border-color:transparent;font-weight:750}' +
        '#bc-payroll-admin-modal .bc-payroll-tabs small{display:inline-block;margin-left:3px;font-variant-numeric:tabular-nums}' +
        '#bc-payroll-admin-modal [data-bcpay-panel] h3{font-size:1.16rem;margin:12px 0 6px}' +
        '#bc-payroll-admin-modal .bc-payroll-feedback:empty{display:none}' +
        '#bc-payroll-admin-modal .bc-economic-toolbar{display:flex;flex-wrap:wrap;gap:8px;align-items:end;margin:12px 0}' +
        '#bc-payroll-admin-modal .bc-economic-activation{margin:14px 0;padding:14px;border:1px solid rgba(212,176,92,.35);border-radius:12px}' +
        '#bc-payroll-admin-modal .bc-economic-activation label{display:block;margin:8px 0}' +
        '#bc-payroll-admin-modal .bc-economic-activation input,#bc-payroll-admin-modal .bc-economic-activation select{width:100%;box-sizing:border-box}' +
        '#bc-payroll-admin-modal .bc-payroll-salary,#bc-payroll-admin-modal .bc-payroll-withdrawal{display:grid;gap:12px;margin:12px 0;padding:14px;border:1px solid rgba(212,176,92,.22);border-radius:14px;background:var(--stone-2,#1a3830)}' +
        '#bc-payroll-admin-modal .bc-payroll-card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}' +
        '#bc-payroll-admin-modal .bc-payroll-section-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:16px}' +
        '#bc-payroll-admin-modal .bc-payroll-section-head h4{margin:0!important}' +
        '#bc-payroll-admin-modal .bc-payroll-section-head>span{min-width:26px;padding:3px 8px;border-radius:999px;background:rgba(212,176,92,.15);color:var(--gold-bright,var(--gold));text-align:center;font-size:.75rem;font-weight:750}' +
        '#bc-payroll-admin-modal .bc-payroll-history{margin:18px 0 8px;padding:12px;border:1px solid rgba(212,176,92,.22);border-radius:10px}' +
        '#bc-payroll-admin-modal .bc-payroll-history>summary{cursor:pointer;font-weight:700;color:var(--gold-bright,var(--gold))}' +
        '#bc-payroll-admin-modal .bc-payroll-guide{margin:6px 0 12px;color:var(--mist,#c9c0a8)}' +
        '#bc-payroll-admin-modal .bc-payroll-guide summary{cursor:pointer;color:var(--gold-bright,var(--gold));font-size:.82rem;font-weight:700}' +
        '#bc-payroll-admin-modal .bc-payroll-guide p{max-width:70ch;margin:7px 0;font-size:.82rem}' +
        '#bc-payroll-admin-modal .bc-payroll-card-head h5{margin:0;font-family:Cormorant Garamond,serif;font-size:1.28rem;line-height:1.1;color:var(--gold-bright,var(--gold))}' +
        '#bc-payroll-admin-modal .bc-payroll-card-head p{margin:4px 0 0;color:var(--mist,#c9c0a8);font-size:.88rem}' +
        '#bc-payroll-admin-modal .bc-payroll-status{flex:0 0 auto;border-radius:999px;padding:5px 9px;font-size:.74rem;font-weight:750;background:rgba(201,192,168,.14);color:var(--text)}' +
        '#bc-payroll-admin-modal .bc-payroll-status.is-held{background:rgba(212,176,92,.18);color:#f0ce75}' +
        '#bc-payroll-admin-modal .bc-payroll-status.is-ready,#bc-payroll-admin-modal .bc-payroll-detail-grid .is-ok{background:rgba(90,160,112,.18);color:#9fd2aa}' +
        '#bc-payroll-admin-modal .bc-payroll-status.is-review,#bc-payroll-admin-modal .bc-payroll-detail-grid .is-review{background:rgba(196,73,69,.16);color:#ffaaa4}' +
        '#bc-payroll-admin-modal .bc-payroll-status.is-paid{background:rgba(90,160,112,.14);color:#9fd2aa}' +
        '#bc-payroll-admin-modal .bc-payroll-status.is-processing{background:rgba(96,154,184,.16);color:#a7d7f0}' +
        '#bc-payroll-admin-modal .bc-payroll-state-copy{margin:0;color:var(--mist,#c9c0a8);font-size:.85rem}' +
        '#bc-payroll-admin-modal .bc-payroll-net{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border:1px solid rgba(212,176,92,.18);border-radius:10px;background:rgba(10,22,19,.28)}' +
        '#bc-payroll-admin-modal .bc-payroll-net small,#bc-payroll-admin-modal .bc-payroll-metrics small,#bc-payroll-admin-modal .bc-payroll-detail-grid small{display:block;color:var(--mist,#c9c0a8);font-size:.74rem}' +
        '#bc-payroll-admin-modal .bc-payroll-net strong{font-size:1.38rem;line-height:1.15;color:var(--text);font-variant-numeric:tabular-nums}' +
        '#bc-payroll-admin-modal .bc-payroll-metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}' +
        '#bc-payroll-admin-modal .bc-payroll-metrics>div{min-width:0;padding:9px 10px;border-radius:9px;background:rgba(10,22,19,.2)}' +
        '#bc-payroll-admin-modal .bc-payroll-metrics strong{display:block;margin-top:3px;font-size:.96rem;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}' +
        '#bc-payroll-admin-modal .bc-payroll-metrics em{font-size:.68rem;font-style:normal;color:var(--mist,#c9c0a8)}' +
        '#bc-payroll-admin-modal .bc-payroll-more{border-top:1px solid rgba(212,176,92,.14);padding-top:9px}' +
        '#bc-payroll-admin-modal .bc-payroll-more summary{cursor:pointer;color:var(--gold-bright,var(--gold));font-size:.82rem;font-weight:700}' +
        '#bc-payroll-admin-modal .bc-payroll-detail-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px 12px;margin-top:8px}' +
        '#bc-payroll-admin-modal .bc-payroll-detail-grid p{margin:0;min-width:0;font-size:.82rem}' +
        '#bc-payroll-admin-modal .bc-payroll-detail-grid p strong{display:block;margin-top:2px;overflow-wrap:anywhere}' +
        '#bc-payroll-admin-modal .bc-payroll-detail-grid .bc-payroll-successor{grid-column:1/-1}' +
        '#bc-payroll-admin-modal .bc-payroll-detail-note{grid-column:1/-1;margin:0;font-size:.8rem}' +
        '#bc-payroll-admin-modal .bc-payroll-actions{display:flex;flex-wrap:wrap;gap:8px}' +
        '#bc-payroll-admin-modal .bc-payroll-primary{background:#315d4a;color:white;border-color:transparent;font-weight:750}' +
        '#bc-payroll-admin-modal .bc-payroll-secondary{background:transparent}' +
        '#bc-payroll-admin-modal .bc-payroll-action-hint{margin:-5px 0 0;color:var(--mist,#c9c0a8);font-size:.76rem}' +
        '#bc-payroll-admin-modal .bc-payroll-discount-step{display:grid;gap:9px;padding:12px;border:1px solid rgba(212,176,92,.28);border-radius:10px;background:rgba(10,22,19,.18)}' +
        '#bc-payroll-admin-modal .bc-payroll-discount-step>p{margin:0;font-size:.84rem}' +
        '#bc-payroll-admin-modal .bc-payroll-discount-form[hidden]{display:none!important}' +
        '#bc-payroll-admin-modal .bc-payroll-discount-form{display:grid;gap:9px}' +
        '#bc-payroll-admin-modal .bc-payroll-discount-form label{display:grid;gap:5px;font-size:.84rem}' +
        '#bc-payroll-admin-modal .bc-payroll-discount-form input{width:100%;box-sizing:border-box;min-height:42px;padding:8px 10px;border:1px solid var(--gold-dim);border-radius:8px;background:var(--stone);color:var(--text);font:inherit}' +
        '#bc-payroll-admin-modal .bc-payroll-discount-form small{color:var(--mist,#c9c0a8);font-size:.76rem}' +
        '#bc-payroll-admin-modal .bc-payroll-admin h4{margin:18px 0 8px;font-family:Cormorant Garamond,serif;font-size:1.12rem;color:var(--text)}' +
        'body.bc-theme-light #bc-payroll-admin-modal .bc-payroll-salary,body.bc-theme-light #bc-payroll-admin-modal .bc-payroll-withdrawal{background:#f5f3ec;color:#252b26;border-color:#c8bea8}' +
        'body.bc-theme-light #bc-payroll-admin-modal .bc-payroll-state-copy,body.bc-theme-light #bc-payroll-admin-modal .bc-payroll-card-head p,body.bc-theme-light #bc-payroll-admin-modal .bc-payroll-net small,body.bc-theme-light #bc-payroll-admin-modal .bc-payroll-metrics small,body.bc-theme-light #bc-payroll-admin-modal .bc-payroll-detail-grid small{color:#586157}' +
        '@media(max-width:560px){#bc-payroll-admin-modal .bc-payroll-salary,#bc-payroll-admin-modal .bc-payroll-withdrawal{padding:11px}#bc-payroll-admin-modal .bc-payroll-card-head{gap:7px}#bc-payroll-admin-modal .bc-payroll-card-head h5{font-size:1.16rem}#bc-payroll-admin-modal .bc-payroll-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}#bc-payroll-admin-modal .bc-payroll-metrics>div:first-child{grid-column:1/-1}#bc-payroll-admin-modal .bc-payroll-detail-grid{grid-template-columns:1fr}#bc-payroll-admin-modal .bc-payroll-detail-grid .bc-payroll-successor{grid-column:auto}#bc-payroll-admin-modal .bc-payroll-status{font-size:.68rem;padding:4px 7px}}' +
        '@media(max-width:560px){#bc-payroll-admin-modal{padding:6px}#bc-payroll-admin-modal .bc-payroll-admin-surface{max-height:96vh;border-radius:11px}#bc-payroll-admin-modal .bc-payroll-admin-head{padding:10px 12px}#bc-payroll-admin-modal .bc-payroll-admin-modal-content{padding:9px 10px 14px}}';
      document.head.appendChild(style);
    }
    modal=document.createElement('div');
    modal.id='bc-payroll-admin-modal';
    modal.hidden=true;
    modal.innerHTML=
      '<section class="bc-payroll-admin-surface" role="dialog" aria-modal="true" aria-labelledby="bc-payroll-admin-modal-title" tabindex="-1">' +
        '<header class="bc-payroll-admin-head"><h2 id="bc-payroll-admin-modal-title">💰 Nómina · BattleCruiser ↔ CuevaCoin</h2>' +
        '<button type="button" class="bc-payroll-admin-close" data-bcpay-admin-close aria-label="Cerrar nómina" title="Cerrar">×</button></header>' +
        '<div class="bc-payroll-admin-modal-content"><div id="bc-payroll-admin-host"></div></div>' +
      '</section>';
    modal.addEventListener('click',event=>{
      if(event.target===modal||event.target.closest?.('[data-bcpay-admin-close]'))closeAdminModal();
    });
    document.body.appendChild(modal);
    return modal;
  }
  function closeAdminModal(){
    const modal=document.getElementById('bc-payroll-admin-modal');
    if(!modal||modal.hidden)return;
    modal.hidden=true;
    document.body.classList.remove('bc-payroll-admin-modal-open');
    const trigger=modal._trigger;
    if(trigger&&trigger.isConnected)trigger.focus();
  }
  async function openAdminModal(trigger,withdrawalId){
    const modal=ensureAdminModal();
    modal._trigger=trigger||null;
    modal.hidden=false;
    document.body.classList.add('bc-payroll-admin-modal-open');
    const surface=modal.querySelector('.bc-payroll-admin-surface');
    if(surface)surface.focus();
    const host=modal.querySelector('.bc-payroll-admin-modal-content');
    await mountAdminPanel(host);
    const target=host.querySelector('#bc-payroll-admin-host');
    if(!withdrawalId&&trigger?.dataset.bcpayOpenSection)selectPayrollTab(target,trigger.dataset.bcpayOpenSection);
    if(withdrawalId){
      selectPayrollTab(target,'withdrawals');
      const withdrawal=Array.from(host.querySelectorAll('[data-bcpay-withdrawal-id]')).find(el=>el.dataset.bcpayWithdrawalId===String(withdrawalId));
      if(withdrawal){
        withdrawal.scrollIntoView?.({block:'nearest'});
        withdrawal.querySelector('[data-bcpay-withdraw]')?.focus();
      }
    }
    return true;
  }
  async function mountAdminPanel(panel){
    if(!panel)return;
    let target=panel.querySelector('#bc-payroll-admin-host');
    if(!target){target=document.createElement('div');target.id='bc-payroll-admin-host';panel.insertBefore(target,panel.firstChild);}
    if(loading)return;loading=true;lastHost=target;
    try{await refreshAdmin(target);}catch(error){target.innerHTML='<section id="bc-payroll-admin" class="bc-bloque"><h3>💰 Nómina</h3><p class="lista-estado">No se pudo verificar la nómina: '+esc(error.message||error)+'</p></section>';}
    finally{loading=false;}
  }
  async function processAutomatic(){
    if(autoProcessing)return {ok:true,skipped:true};
    autoProcessing=true;
    try{return await invoke({action:'process_automatic'});}
    finally{autoProcessing=false;}
  }
  async function click(event){
    const tab=event.target.closest?.('[data-bcpay-tab]');
    if(tab){selectPayrollTab(tab.closest('#bc-payroll-admin-host'),tab.dataset.bcpayTab);return;} 
    const discountOpen=event.target.closest?.('[data-bcpay-discount-open]');
    if(discountOpen){
      event.preventDefault();
      const card=discountOpen.closest('.bc-payroll-salary');
      const choice=card?.querySelector('.bc-payroll-discount-choice');
      const form=card?.querySelector('[data-bcpay-discount-form]');
      if(choice&&form){choice.hidden=true;form.hidden=false;form.querySelector('[name="amount"]')?.focus();}
      return;
    }
    const discountCancel=event.target.closest?.('[data-bcpay-discount-cancel]');
    if(discountCancel){
      const card=discountCancel.closest('.bc-payroll-salary');
      const choice=card?.querySelector('.bc-payroll-discount-choice');
      const form=card?.querySelector('[data-bcpay-discount-form]');
      if(form){form.hidden=true;form.reset();delete form.dataset.idempotencyKey;}
      if(choice)choice.hidden=false;
      return;
    }
    const closeButton=event.target.closest?.('[data-bcpay-admin-close]');
    if(closeButton){closeAdminModal();return;}
    const openButton=event.target.closest?.('[data-bcpay-open-admin]');
    if(openButton){
      event.preventDefault();
      if(openButton.disabled)return;
      openButton.disabled=true;
      try{await openAdminModal(openButton);}
      catch(error){alert('No se pudo abrir Nómina: '+(error.message||error));}
      finally{openButton.disabled=false;}
      return;
    }
    const button=event.target.closest?.('[data-bcpay-pay],[data-bcpay-credit],[data-bcpay-withdraw],[data-bcpay-reject],[data-bcpay-map-save],[data-bcpay-mode-save],[data-bcpay-discount-none]');
    if(!button)return;
    const target=button.closest('#bc-payroll-admin-host')||lastHost||document.getElementById('bc-payroll-admin-host');
    const status=target?.querySelector('[data-bcpay-status]');
    button.disabled=true;
    try{
      if(button.hasAttribute('data-bcpay-pay')){
        const DOLLAR=String.fromCharCode(36),salaryId=button.dataset.bcpayPay,card=button.closest('.bc-payroll-salary'),decision=String(button.dataset.decision||'PENDIENTE').toUpperCase();
        const gross=Number(button.dataset.baseGross),baseDiscount=Number(button.dataset.baseDiscount||0),discountInput=card?.querySelector('[data-bcpay-discount-input]');
        const amount=decision==='PENDIENTE'?(discountInput?.value===''?Number(discountInput?.min||0):Number(discountInput?.value??baseDiscount)):baseDiscount;
        const minimum=decision==='PENDIENTE'?Number(discountInput?.min||0):baseDiscount;
        if(!Number.isFinite(gross)||gross<=0)throw new Error('El salario bruto no es válido.');
        if(decision==='PENDIENTE'&&(!Number.isFinite(amount)||amount<minimum||amount>=gross||Math.abs(amount*100-Math.round(amount*100))>0.0001))throw new Error('El descuento total debe ser válido, no inferior a los descuentos ya registrados y menor que el salario bruto.');
        const netToPay=Math.round((gross-amount)*100)/100;
        if(netToPay<=0)throw new Error('El salario debe conservar un importe positivo.');
        const employee=card?.querySelector('.bc-payroll-person h5')?.textContent||'la dependienta';
        if(!confirm('¿Pagar a '+employee+' '+DOLLAR+money(netToPay)+' en CuevaCoin?'+(decision==='PENDIENTE'?' Descuento total: '+DOLLAR+money(amount)+'. El balance económico se recalculará en la misma operación.':'')))return;
        if(decision==='PENDIENTE'){
          let key=null;
          if(amount>0){key=button.dataset.idempotencyKey||window.crypto?.randomUUID?.();if(!key)throw new Error('El navegador no permite generar la referencia segura del descuento.');button.dataset.idempotencyKey=key;}
          const prepared=await rpc('bc7_payroll_prepare_manual_credit',{
            p_salary_id:salaryId,
            p_total_discount:amount,
            p_idempotency_key:key
          });
          if(!prepared?.ok)throw new Error('BattleCruiser no confirmó el descuento y el cuadre económico.');
          if(status)status.textContent='Descuento y balance confirmados. Acreditando en CuevaCoin…';
        }
        await invoke({action:'credit_salary',salary_id:salaryId});
        if(status)status.textContent='Salario acreditado en CuevaCoin y conciliado con BattleCruiser.';
      }else if(button.hasAttribute('data-bcpay-map-save')){
        const bcId=button.dataset.bcpayMapSave;
        const select=target.querySelector('[data-bcpay-map-select="'+bcId+'"]');
        if(!select?.value)throw new Error('Selecciona una cuenta dependiente activa de CuevaCoin.');
        if(!confirm('¿Confirmas que esta cuenta CuevaCoin pertenece a '+(select.closest('article')?.querySelector('strong')?.textContent||'esta persona')+'?'))return;
        await invoke({action:'save_mapping',bc_usuario_id:bcId,cc_perfil_id:select.value});
        if(status)status.textContent='Vínculo de nómina guardado por el Dueño.';
      }else if(button.hasAttribute('data-bcpay-mode-save')){
        const select=target.querySelector('[data-bcpay-mode]');
        const mode=select?.value||'MANUAL';
        if(mode==='AUTOMATICO'&&!confirm('La nómina se acreditará automáticamente cuando el siguiente turno del mismo almacén sea aprobado y la entrega física quede aceptada. ¿Activar modo automático?'))return;
        await invoke({action:'set_mode',mode});
        if(status)status.textContent='Modalidad guardada: '+(mode==='MANUAL'?'Manual':'Automática')+'.';
      }else if(button.hasAttribute('data-bcpay-discount-none')){
        const result=await rpc('bc7_payroll_confirm_discount_decision',{
          p_salary_id:button.dataset.bcpayDiscountNone,
          p_amount:null,
          p_idempotency_key:null
        });
        if(status)status.textContent=result.decision==='SIN_DESCUENTO'?'Decisión guardada. Se continuará sin descuento adicional.':'La decisión ya estaba guardada.';
      }else if(button.hasAttribute('data-bcpay-credit')){
        if(!confirm('¿Acreditar este salario en la cuenta CuevaCoin vinculada?'))return;
        await invoke({action:'credit_salary',salary_id:button.dataset.bcpayCredit});
        if(status)status.textContent='Salario acreditado en CuevaCoin y conciliado con BattleCruiser.';
      }else if(button.hasAttribute('data-bcpay-withdraw')){
        if(!confirm('Confirma que el efectivo fue entregado a la dependienta. Si el importe ya está reservado en CuevaCoin, no se descontará otra vez.'))return;
        await invoke({action:'withdraw_salary',expense_id:button.dataset.bcpayWithdraw});
        if(status)status.textContent='Gasto aprobado y débito salarial confirmado en CuevaCoin.';
      }else if(button.hasAttribute('data-bcpay-reject')){
        const reason=prompt('Motivo obligatorio del rechazo:');
        if(!reason||!reason.trim())return;
        await invokeReservation({action:'reject_salary',expense_id:button.dataset.bcpayReject,reason:reason.trim()});
        if(status)status.textContent='Retiro rechazado; CuevaCoin confirmó la devolución si existía una reserva.';
      }
      if(target)await refreshAdmin(target);
      if(typeof window.refrescarAprobacionesAdmin==='function')await window.refrescarAprobacionesAdmin();
    }catch(error){const current=target?.querySelector('[data-bcpay-status]')||status;if(current)current.textContent='No se completó la operación: '+(error.message||error);else alert(error.message||error);}
    finally{button.disabled=false;}
  }
  document.addEventListener('keydown',function(event){
    const tab=event.target.closest?.('[data-bcpay-tab]');if(!tab||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    const target=tab.closest('#bc-payroll-admin-host'),tabs=Array.from(target.querySelectorAll('[data-bcpay-tab]'));
    const i=tabs.indexOf(tab),next=event.key==='Home'?0:event.key==='End'?tabs.length-1:(i+(event.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;
    event.preventDefault();selectPayrollTab(target,tabs[next].dataset.bcpayTab,true);
  });
  document.addEventListener('change',async function(event){
    const category=event.target.closest?.('[data-bc7-expense-category]');
    if(!category)return;
    const form=category.closest('form');
    const wrap=form?.querySelector('[data-bc7-expense-beneficiary-wrap]');
    const select=form?.querySelector('[data-bc7-expense-beneficiary]');
    const help=form?.querySelector('[data-bc7-expense-type-help]');
    const concept=form?.querySelector('[data-bc7-expense-concept]');
    const value=category.value;
    if(wrap)wrap.hidden=value!=='SALARIOS';
    if(select){select.disabled=value!=='SALARIOS';select.required=value==='SALARIOS';}
    if(value==='SALARIOS'){
      if(help)help.textContent='Al guardar, el importe se reserva inmediatamente en CuevaCoin de la dependienta seleccionada. El Dueño confirma la entrega del efectivo; si rechaza la solicitud, se devuelve la reserva. La aprobación no descuenta dos veces.';
      if(concept&&!concept.value)concept.value='Retiro de salario acumulado';
      if(select){
        select.innerHTML='<option value="">Cargando dependientas vinculadas…</option>';
        try{
          const people=await rpc('bc7_payroll_list_mapped_employees');
          select.innerHTML='<option value="">Selecciona una dependienta</option>'+
            (Array.isArray(people)?people:[]).map(person=>'<option value="'+esc(person.bc_usuario_id)+'">'+esc(person.nombre)+'</option>').join('');
          if(!people?.length){
            select.innerHTML='<option value="">No hay cuentas vinculadas</option>';
            if(help)help.textContent='El Dueño debe confirmar primero el vínculo de esta persona con CuevaCoin en Administración → Nómina.';
          }
        }catch(error){
          select.innerHTML='<option value="">No se pudieron consultar las cuentas</option>';
          if(help)help.textContent='No se pudo cargar la lista: '+(error.message||error);
        }
      }
    }else if(value==='UTILES_DE_LA_CAFETERIA'){
      if(help)help.textContent='Compra de escoba, detergente, agua, trapeador y otros útiles. Es un gasto normal y no modifica CuevaCoin.';
      if(concept)concept.placeholder='Ej. Escoba, detergente, agua o trapeador';
      if(select){select.value='';select.innerHTML='<option value="">No requiere beneficiario</option>';}
    }else{
      if(help)help.textContent='Gasto del Jefe. No modifica CuevaCoin ni el saldo de ninguna dependienta.';
      if(concept)concept.placeholder='Motivo del gasto';
      if(select){select.value='';select.innerHTML='<option value="">No requiere beneficiario</option>';}
    }
  });
  document.addEventListener('submit',async event=>{
    const form=event.target.closest?.('[data-bcpay-discount-form]');
    if(!form)return;
    event.preventDefault();
    const input=form.querySelector('[name="amount"]');
    if(!input||!form.reportValidity())return;
    const amount=Number(input.value);
    if(!Number.isFinite(amount)||amount<=0)return;
    const submit=form.querySelector('[type="submit"]');
    const target=form.closest('#bc-payroll-admin-host')||lastHost||document.getElementById('bc-payroll-admin-host');
    const status=target?.querySelector('[data-bcpay-status]');
    if(submit)submit.disabled=true;
    try{
      let key=form.dataset.idempotencyKey;
      if(!key){
        if(typeof window.crypto?.randomUUID!=='function')throw new Error('Actualiza el navegador para aplicar el descuento de forma segura.');
        key=window.crypto.randomUUID();
        form.dataset.idempotencyKey=key;
      }
      const result=await rpc('bc7_payroll_confirm_discount_decision',{
        p_salary_id:form.dataset.bcpayDiscountForm,
        p_amount:amount,
        p_idempotency_key:key
      });
      if(status)status.textContent='Descuento aplicado: '+money(result.descuento)+' CUP. Nuevo neto: '+money(result.salario_neto)+' CUP.';
      if(target)await refreshAdmin(target);
      if(typeof window.refrescarAprobacionesAdmin==='function')await window.refrescarAprobacionesAdmin();
    }catch(error){
      const current=target?.querySelector('[data-bcpay-status]')||status;
      if(current)current.textContent='No se aplicó el descuento: '+(error.message||error);
    }finally{
      if(submit&&submit.isConnected)submit.disabled=false;
    }
  });
  document.addEventListener('click',click);
  document.addEventListener('keydown',event=>{if(event.key==='Escape')closeAdminModal();});
  document.addEventListener('input',function(event){
    const input=event.target.closest?.('[data-bcpay-discount-input]');if(!input)return;
    const card=input.closest('.bc-payroll-salary'),preview=card?.querySelector('[data-bcpay-net-preview]'),button=card?.querySelector('[data-bcpay-pay]');
    const DOLLAR=String.fromCharCode(36),baseGross=Number(input.dataset.baseGross),amount=input.value===''?Number(input.min||0):Number(input.value),min=Number(input.min||0),max=Number(input.max);
    const valid=Number.isFinite(baseGross)&&baseGross>0&&Number.isFinite(amount)&&amount>=min&&amount<=max&&amount<baseGross&&Math.abs(amount*100-Math.round(amount*100))<=0.0001;
    if(preview)preview.textContent=valid?DOLLAR+money(Math.round((baseGross-amount)*100)/100):'—';
    if(button)button.disabled=button.dataset.allowed!=='true'||!valid;
  });
  window.BCPayrollBridge={invoke,rpc,registerSalary,mountAdminPanel,openAdminModal,closeAdminModal,processAutomatic,refresh:()=>lastHost?refreshAdmin(lastHost):Promise.resolve()};
})();