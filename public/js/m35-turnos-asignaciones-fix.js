// BattleCruiser — M35.2 fix asignaciones Turnos
(function(){
'use strict';
if(window.__bcM35AsignacionesFix)return;window.__bcM35AsignacionesFix=true;
let users=[];
function clientOk(){return typeof client!=='undefined'&&client&&typeof client.rpc==='function'}
function authReady(){const guard=window.__BC_AUTH_REQUEST_GUARD__;return !!(guard&&guard.isAuthenticated())}
function normalize(r){if(!r)return[];if(Array.isArray(r))return r;if(Array.isArray(r.data))return r.data;if(Array.isArray(r.items))return r.items;return[r]}
function esc(v){return String(v==null?'':v).replace(/[&<>\"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',"'":'&#39;'}[c]))}
async function cargarUsuarios(){
 if(!authReady()||!clientOk())return;
 try{
  const r=await client.rpc('listar_usuarios_admin',{p_incluir_archivados:false});
  if(r&&r.error)throw r.error;
  users=normalize(r.data).filter(u=>u&&u.activo===true&&u.archivado!==true&&String(u.rol||'').toLowerCase()==='dependienta');
  hydrate();
 }catch(e){console.warn('[M35] no se pudieron cargar dependientas',e)}
}
function hydrate(){
 if(!users.length)return;
 document.querySelectorAll('select[data-m33-sid]').forEach(sel=>{
  if(sel.dataset.m35Hydrated==='1' && sel.options.length===users.length+1)return;
  const current=sel.value;
  const html='<option value="">Sin asignar aún</option>'+users.map(u=>'<option value="'+esc(u.id)+'">'+esc(u.nombre||u.id)+'</option>').join('');
  sel.innerHTML=html;
  if(current)sel.value=current;
  sel.dataset.m35Hydrated='1';
 });
}
function clearUsers(){users=[];document.querySelectorAll('select[data-m33-sid]').forEach(sel=>{sel.innerHTML='<option value="">Sin asignar aún</option>';delete sel.dataset.m35Hydrated;});}
function boot(){
 if(authReady())cargarUsuarios();
 window.addEventListener('bc:auth-session-state',function(event){if(event&&event.detail&&event.detail.authenticated)window.setTimeout(cargarUsuarios,250);else clearUsers();});
 const obs=new MutationObserver(()=>hydrate());
 obs.observe(document.body,{childList:true,subtree:true});
 window.__BC_M35_OBSERVER=obs;
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
})();
