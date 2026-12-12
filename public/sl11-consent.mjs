import {createConsentController} from './sl11-consent-controller.mjs';
import {parsePopup,validSelection,matchesChallenge,pack,receive,labels} from './sl11-window.mjs';
const source='battlecruiser',project='https://papxnkkjtkxsitcsvcme.supabase.co',origin='https://battlecruiser.robvg9.workers.dev';
const by=id=>document.getElementById(id),status=by('session'),scopes=by('scopes'),resources=by('resources'),jornadas=by('jornadas'),result=by('result'),authorize=by('authorize');
const req=parsePopup(location.hash,source),peer=window.opener;
if(location.origin!==origin||!req||!peer||!window.supabase?.createClient){
 status.textContent='Inicia la conexión desde Estadísticas de SimpleLife, con el botón Conectar. No tienes que copiar códigos.';
}else{
 const sb=window.supabase.createClient(project,"sb_publishable_pczHaS1JDPGrEA31vdbOLg_1l2qFhbm",{auth:{detectSessionInUrl:false}});
 let owner=null,epoch=0,pending=null,timer=null,finished=false,loading=false,verifying=false;
 const list=by('warehouse-list'),hint=by('warehouse-state'),dropdown=by('warehouse-dropdown');
 function resetWarehouses(){
  list.replaceChildren(list.querySelector('legend'));list.hidden=true;
  dropdown.hidden=true;resources.disabled=true;hint.textContent='';
  resources.replaceChildren(new Option('Elegir',''));
 }
 function displayWarehouses(rows){
  if(!rows.every(r=>typeof r?.id==='string'&&/^[0-9a-f-]{36}$/.test(r.id)&&typeof r.nombre==='string'&&r.nombre.trim()))throw Error('invalid_list');
  if(!rows.length){hint.textContent='No tienes almacenes activos visibles en esta sesión.';return;}
  const compact=rows.length<=8;
  for(const row of rows){
   resources.add(new Option(row.nombre,row.id));
   if(!compact)continue;
   const label=document.createElement('label'),radio=document.createElement('input');
   radio.type='radio';radio.name='warehouse';radio.value=row.id;
   radio.checked=rows.length===1;

   radio.addEventListener('change',()=>{
    if(!radio.checked||pending||finished||!owner||list.disabled)return;
    resources.value=row.id;resources.dispatchEvent(new Event('change'));
   });
   label.append(radio,document.createTextNode(row.nombre));list.append(label);
  }
  if(rows.length===1)resources.selectedIndex=1;
  list.hidden=!compact;dropdown.hidden=compact;
  hint.textContent=rows.length===1?'Un almacén disponible.':rows.length+' almacenes disponibles. Elige uno.';
 }
 const today=()=>new Date().toISOString().slice(0,10);
 by('from').value=today();by('to').value=today();by('to').max=today();by('from').max=today();
 by('metric').textContent=labels[req.metric]+' · '+req.unit;
 by('dates').hidden=!['closed_sales_total','closed_jornada_sales'].includes(req.metric);
 by('jornada').hidden=req.metric!=='closed_jornada_sales';
 const verified=async()=>{const x=await sb.auth.getUser();return !x.error&&x.data.user?.id||null};
 const send=(type,payload=null)=>peer.postMessage(pack(req,type,payload),req.destination);
 const control=createConsentController({source,invoke:async body=>{if(!owner||await verified()!==owner)throw Error('session_changed');const x=await sb.functions.invoke('sl11-source-metrics',{body});if(x.error)throw Error('source_unavailable');return x.data;}});
 function clear(){epoch++;pending=null;loading=false;control.reset();clearTimeout(timer);resetWarehouses();jornadas.replaceChildren(new Option('Elegir',''));authorize.disabled=true;scopes.hidden=true;}
 function selection(){const id=resources.value;let from=today(),to=from,scope=source==='cuevacoin'?{contactId:id}:{warehouseId:id};
  if(req.metric==='closed_sales_total'){from=by('from').value;to=by('to').value}
  if(req.metric==='closed_jornada_sales'){const option=jornadas.selectedOptions[0];scope.jornadaId=jornadas.value;from=option?.dataset.from;to=option?.dataset.to}
  const s={scope,from,to};return validSelection(req,s)?s:null;
 }
 function update(){const s=selection();authorize.disabled=!owner||!s||!!pending||finished||loading;
  by('summary').textContent=s?labels[req.metric]+' · '+resources.selectedOptions[0].textContent+' · '+req.unit+' · '+s.from+(s.to===s.from?'':' a '+s.to):'Selecciona el alcance de la lectura.';
 }
 function lock(value){list.disabled=value;for(const id of ['resources','load','from','to','load-jornadas','jornadas'])by(id).disabled=value;authorize.disabled=value||!selection();}
 function reject(msg){pending=null;control.reset();clearTimeout(timer);if(owner&&!finished)lock(false);result.textContent=msg;update();}
 async function load(){if(pending||finished||loading||!owner)return;const current=++epoch,actor=owner;loading=true;resetWarehouses();lock(true);hint.textContent='Consultando almacenes…';result.textContent='';jornadas.replaceChildren(new Option('Elegir',''));update();try{
  if(await verified()!==actor)throw Error('session_changed');
  const x=await sb.from('almacenes').select('id,nombre').eq('activo',true).order('nombre').limit(200);
  if(current!==epoch||actor!==owner)return;if(x.error||!Array.isArray(x.data)||x.data.length>=200)throw Error('incomplete');
  displayWarehouses(x.data);
 }catch{if(current===epoch){resetWarehouses();hint.textContent='No se pudo consultar la lista. Pulsa Consultar almacenes para reintentar.'}}
 finally{if(current===epoch){loading=false;if(owner===actor&&!finished)lock(false);update()}}}
 async function start(){if(verifying||finished)return;verifying=true;try{const id=await verified();if(!id){owner=null;clear();status.textContent='Inicia sesión en BattleCruiser en otra pestaña de este mismo navegador y vuelve aquí; después recarga esta página.';return}if(owner===id)return;clear();owner=id;status.textContent='Sesión verificada. Selecciona y autoriza la lectura.';scopes.hidden=false;lock(false);await load();}catch{owner=null;clear();status.textContent='No se confirmó la sesión.'}finally{verifying=false}}
 sb.auth.onAuthStateChange((event,session)=>{if(event==='SIGNED_OUT'||!session||owner&&session.user?.id!==owner){if(pending)send('cancel');owner=null;clear();status.textContent='Sesión cerrada. Inicia sesión en la aplicación y recarga.';}if(session&&!owner)setTimeout(start,0);});
 resources.addEventListener('change',()=>{epoch++;loading=false;jornadas.replaceChildren(new Option('Elegir',''));update()});
 for(const id of ['from','to'])by(id).addEventListener('change',()=>{if(by(id).disabled)return;epoch++;loading=false;jornadas.replaceChildren(new Option('Elegir',''));update()});
 jornadas.addEventListener('change',update);by('load').addEventListener('click',load);
 by('load-jornadas').addEventListener('click',async()=>{if(pending||loading||!owner||req.metric!=='closed_jornada_sales')return;const actor=owner,current=++epoch,warehouse=resources.value,from=by('from').value,to=by('to').value;loading=true;jornadas.replaceChildren(new Option('Elegir',''));update();try{
  if(await verified()!==actor||!warehouse||!from||!to||from>to||Date.parse(to)-Date.parse(from)>366*86400000)throw Error('scope');
  const x=await sb.rpc('bc_reportes_jornadas_cerradas',{p_almacen_id:warehouse,p_desde:from,p_hasta:to});
  if(current!==epoch||owner!==actor)return;if(x.error||!Array.isArray(x.data?.jornadas)||x.data.jornadas.length>=1000)throw Error('incomplete');
  for(const j of x.data.jornadas){if(typeof j.id!=='string'||typeof j.fecha!=='string')continue;const o=new Option((j.fecha_inicio||j.fecha)+' — '+j.fecha,j.id);o.dataset.from=j.fecha_inicio||j.fecha;o.dataset.to=j.fecha;jornadas.add(o)}
  if(jornadas.options.length===2)jornadas.selectedIndex=1;result.textContent='';
 }catch{if(current===epoch)result.textContent='No se confirmó el reporte de jornadas.'}finally{if(current===epoch){loading=false;update()}}});
 authorize.addEventListener('click',()=>{const s=selection();if(!s||!owner||pending||finished||loading)return;pending={selection:s,actor:owner,stage:'challenge'};lock(true);result.textContent='Autorización en curso…';send('selection',s);timer=setTimeout(()=>{send('cancel');reject('La lectura caducó. Inicia otra conexión desde SimpleLife.');finished=true;lock(true)},120000)});
 by('cancel').addEventListener('click',()=>{finished=true;send('cancel');clear();window.close();});
 window.addEventListener('message',async e=>{
  if(receive(e,peer,req.destination,req,'error')){reject('SimpleLife no confirmó la lectura. Inicia otra conexión.');finished=true;lock(true);return}
  if(receive(e,peer,req.destination,req,'complete')&&pending?.stage==='receipt'){finished=true;clearTimeout(timer);pending=null;result.textContent='¡Lectura conectada! Puedes volver a SimpleLife.';lock(true);by('cancel').textContent='Cerrar';return}
  if(!receive(e,peer,req.destination,req,'challenge')||pending?.stage!=='challenge')return;
  const p=pending;p.stage='verifying';
  try{const envelope=e.data.payload;if(!matchesChallenge(req,p.selection,envelope?.challenge)||await verified()!==p.actor||pending!==p)throw Error('mismatch');
   await control.inspect(JSON.stringify(envelope));if(pending!==p||owner!==p.actor)throw Error('session_changed');
   // The user's button approved this exact selection, not arbitrary challenge data.
   const receipt=JSON.parse(await control.approve(true));if(pending!==p||owner!==p.actor)throw Error('session_changed');
   p.stage='receipt';send('receipt',receipt);result.textContent='Verificando lectura en SimpleLife…';
  }catch{send('error');reject('No se confirmó la lectura. No se compartió un valor sin verificar.');finished=true;lock(true)}
 });
 await start();
}
