// Source-owned UI controller. Uses the already-authenticated source client.
// No cross-app JWT, localStorage, private keys or automatic approvals.
const HEX=/^[a-f0-9]{64}$/;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const choices={battlecruiser:{closed_sales_total:'Ventas estimadas por periodo',closed_jornada_sales:'Ventas estimadas por jornada',inventory_value:'Valor de inventario'},cuevacoin:{payable_contact_total:'Deuda pendiente por contacto'}};
const unavailable=()=>Error('source_consent_unavailable');
const iso=x=>typeof x==='string'&&Number.isFinite(Date.parse(x))&&new Date(Date.parse(x)).toISOString()===x;
export function createConsentController({source,invoke,clock=()=>Date.now()}){
 if(!Object.hasOwn(choices,source)||typeof invoke!=='function')throw unavailable();
 let revision=0,pending=null,inFlight=false;
 const reset=()=>{revision++;pending=null;inFlight=false};
 async function inspect(raw){
  reset();const current=revision;
  if(typeof raw!=='string'||raw.length>24000)throw unavailable();
  const envelope=JSON.parse(raw),c=envelope?.challenge;
  if(c?.source!==source||!Object.hasOwn(choices[source],c.metric)||!HEX.test(c.nonce||'')||!iso(c.expiresAt)||Date.parse(c.expiresAt)<=clock())throw unavailable();
  const response=await invoke({action:'inspect',envelope});
  if(current!==revision)throw unavailable();
  if(response?.verified!==true||response.source!==source||response.metric!==c.metric||response.nonce!==c.nonce||response.unit!==c.unit||JSON.stringify(response.scope)!==JSON.stringify(c.scope)||JSON.stringify(response.period)!==JSON.stringify(c.period)||response.expiresAt!==c.expiresAt||Date.parse(c.expiresAt)<=clock())throw unavailable();
  const scope=response.scope;
  if(source==='cuevacoin'?!UUID.test(scope?.contactId||''):!UUID.test(scope?.warehouseId||''))throw unavailable();
  if(c.metric==='closed_jornada_sales'&&!UUID.test(scope?.jornadaId||''))throw unavailable();
  pending={envelope,expiresAt:c.expiresAt,nonce:c.nonce};
  return Object.freeze({label:choices[source][c.metric],source,scope:Object.freeze({...scope}),unit:c.unit,period:Object.freeze({...c.period}),expiresAt:c.expiresAt});
 }
 async function approve(confirmed){
  if(confirmed!==true||!pending||inFlight||Date.parse(pending.expiresAt)<=clock())throw unavailable();
  const current=revision,selected=pending;inFlight=true;
  try{
   const response=await invoke({envelope:selected.envelope,approve:true});
   if(current!==revision||Date.parse(selected.expiresAt)<=clock()||response?.receipt?.nonce!==selected.nonce||response.receipt.source!==source||typeof response.signature!=='string'||!/^[a-f0-9]{128}$/.test(response.signature))throw unavailable();
   reset();return JSON.stringify(response);
  }catch(e){if(current===revision)reset();throw unavailable();}
 }
 return Object.freeze({inspect,approve,reset});
}
export function mountSourceConsent(root,{source,invoke,clock}){
 const control=createConsentController({source,invoke,clock});
 const doc=root.ownerDocument;
 const element=(tag,copy)=>{const e=doc.createElement(tag);if(copy)e.textContent=copy;return e};
 const title=element('h2','Autorizar lectura para SimpleLife DEV');
 const info=element('p','No se envían contraseñas, sesiones ni filas privadas. La autorización solo permite el indicador, alcance, moneda y periodo mostrado.');
 const input=element('textarea');input.maxLength=24000;input.setAttribute('aria-label','Desafío firmado de SimpleLife');
 const inspect=element('button','Verificar desafío');inspect.type='button';
 const preview=element('pre');preview.hidden=true;
 const check=element('input');check.type='checkbox';check.disabled=true;
 const label=element('label','Autorizo exactamente esta lectura de solo lectura');label.prepend(check);
 const approve=element('button','Emitir recibo firmado');approve.type='button';approve.disabled=true;
 const cancel=element('button','Cancelar');cancel.type='button';
 const output=element('textarea');output.readOnly=true;output.hidden=true;output.setAttribute('aria-label','Recibo firmado para SimpleLife');
 const status=element('p');status.setAttribute('role','status');
 let verified=false,generation=0;
 function clear(){generation++;control.reset();verified=false;check.checked=false;check.disabled=true;approve.disabled=true;inspect.disabled=false;preview.hidden=true;preview.textContent='';output.hidden=true;output.value='';status.textContent=''}
 input.addEventListener('input',clear);
 check.addEventListener('change',()=>{approve.disabled=!verified||!check.checked});
 inspect.addEventListener('click',async()=>{clear();const current=generation;inspect.disabled=true;try{const p=await control.inspect(input.value);if(current!==generation)return;preview.textContent=[p.label,p.source,JSON.stringify(p.scope),p.unit,p.period.from+' — '+p.period.to,'Caduca: '+p.expiresAt].join('\n');preview.hidden=false;verified=true;check.disabled=false;status.textContent='Firma comprobada. Revisa el alcance antes de autorizar.';}catch{if(current===generation)status.textContent='Desafío no confirmado.'}finally{if(current===generation)inspect.disabled=false}});
 approve.addEventListener('click',async()=>{if(!verified||!check.checked)return;const current=generation;approve.disabled=true;check.disabled=true;inspect.disabled=true;try{const receipt=await control.approve(true);if(current!==generation)return;verified=false;check.checked=false;preview.hidden=true;output.value=receipt;output.hidden=false;status.textContent='Recibo firmado. Copia solamente este recibo en SimpleLife.';}catch{if(current===generation){verified=false;status.textContent='No se confirmó la lectura. Verifica un nuevo desafío.'}}finally{if(current===generation)inspect.disabled=false}});
 cancel.addEventListener('click',()=>{input.value='';clear()});
 root.replaceChildren(title,info,input,inspect,preview,label,approve,cancel,output,status);
 return ()=>{clear();root.replaceChildren()};
}
