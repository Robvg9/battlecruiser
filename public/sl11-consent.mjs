import {mountSourceConsent} from './sl11-consent-controller.mjs';
const project='https://papxnkkjtkxsitcsvcme.supabase.co',origin='https://battlecruiser.robvg9.workers.dev',source='battlecruiser';
const by=id=>document.getElementById(id),status=by('session'),scopes=by('scopes'),consent=by('consent'),resource=by('resources'),scope=by('scope'),scopeStatus=by('scope-status');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
let unmount=null,owner=null,generation=0;
function clear(){generation++;owner=null;unmount?.();unmount=null;scopes.hidden=true;consent.hidden=true;resource.replaceChildren(new Option('Elegir',''));scope.value='';scopeStatus.textContent='';by('jornadas').replaceChildren(new Option('Elegir',''));by('jornada-id').value='';}
if(location.origin!==origin||!window.supabase?.createClient){status.textContent='Esta página solo funciona en el origen oficial de la aplicación.';}
else{
 const sb=window.supabase.createClient(project,"sb_publishable_pczHaS1JDPGrEA31vdbOLg_1l2qFhbm",{auth:{detectSessionInUrl:false}});
 const verified=async()=>{const x=await sb.auth.getUser();return !x.error&&uuid.test(x.data.user?.id||'')?x.data.user.id:null};
 async function start(){const id=++generation;try{const u=await verified();if(id!==generation)return;if(!u){clear();status.textContent='Inicia sesión en la aplicación y vuelve a abrir esta página.';return}if(owner===u)return;clear();owner=u;status.textContent='Sesión de origen verificada. Autoriza solo la lectura que reconozcas.';scopes.hidden=false;consent.hidden=false;
  unmount=mountSourceConsent(consent,{source,invoke:async body=>{if(!owner||await verified()!==owner)throw Error('session_changed');const result=await sb.functions.invoke('sl11-source-metrics',{body});if(result.error)throw Error('source_unavailable');return result.data;}});
 }catch{clear();status.textContent='No se confirmó la sesión.'}}
 sb.auth.onAuthStateChange((event,session)=>{if(event==='SIGNED_OUT'||!session){clear();status.textContent='Sesión cerrada. Inicia sesión en la aplicación.';return}if(owner&&session.user?.id!==owner){clear();status.textContent='La sesión cambió. Recargando autorización.'}if(!owner)setTimeout(start,0)});
 resource.addEventListener('change',()=>{scope.value=resource.value;by('jornadas').replaceChildren(new Option('Elegir',''));by('jornada-id').value='';});
 by('load').addEventListener('click',async()=>{const expected=owner,epoch=generation;resource.replaceChildren(new Option('Elegir',''));scope.value='';scopeStatus.textContent='Consultando…';try{if(!expected||await verified()!==expected)throw Error('session_changed');
  const response=await sb.from('almacenes').select('id,nombre').eq('activo',true).order('nombre').limit(200);
  if(epoch!==generation||owner!==expected)return;
  if(response.error||!Array.isArray(response.data)||response.data.length>=200)throw Error('incomplete');
  for(const row of response.data){const id=row.id,label=row.nombre;if(uuid.test(id)&&typeof label==='string')resource.add(new Option(label,id))}
  scopeStatus.textContent='Selecciona el recurso. Sus nombres no se envían a SimpleLife.';
 }catch{if(epoch===generation)scopeStatus.textContent='No se confirmó una lista completa autorizada.'}});
 const today=new Date().toISOString().slice(0,10);by('from').value=today;by('to').value=today;
 by('jornadas').addEventListener('change',()=>{by('jornada-id').value=by('jornadas').value});
 by('load-jornadas').addEventListener('click',async()=>{const expected=owner,epoch=generation,warehouse=scope.value,from=by('from').value,to=by('to').value;by('jornadas').replaceChildren(new Option('Elegir',''));by('jornada-id').value='';try{if(!expected||await verified()!==expected||!uuid.test(warehouse)||!from||!to||from>to||Date.parse(to)-Date.parse(from)>366*86400000)throw Error('scope');const r=await sb.rpc('bc_reportes_jornadas_cerradas',{p_almacen_id:warehouse,p_desde:from,p_hasta:to});if(epoch!==generation||scope.value!==warehouse)return;if(r.error||!Array.isArray(r.data?.jornadas)||r.data.jornadas.length>=1000)throw Error('report');for(const j of r.data.jornadas){if(uuid.test(j.id)&&typeof j.fecha==='string')by('jornadas').add(new Option((j.fecha_inicio||j.fecha)+' — '+j.fecha,j.id))}scopeStatus.textContent='Selecciona una jornada y copia su identificador y periodo.'}catch{if(epoch===generation)scopeStatus.textContent='No se confirmó el reporte autorizado.'}});
 await start();
}
