const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {JSDOM}=require('jsdom');
const source=name=>readFileSync('public/js/'+name+'.js','utf8');

test('Dependienta sees searchable retail prices without opening product management',async t=>{
  const dom=new JSDOM(readFileSync('public/index.html','utf8'),{runScripts:'outside-only',url:'https://example.org'});
  t.after(()=>dom.window.close());
  const w=dom.window;
  Object.assign(w,{_usuarioActual:{id:'a',rol:'Dependienta'},_permisosCargaExitosa:true,
    _permisosEfectivos:{turnos:{ver:true},bajas:{crear:true}},bcConTimeout:p=>p,
    client:{rpc:async name=>{assert.equal(name,'bc7_catalogo_precios');return {data:[{nombre:'Bombón',precio:180},{nombre:'Agua',precio:60}]};}}});
  w.eval(source('permisos-navegacion'));
  const tab=w.document.querySelector('[data-tab="precios"]');
  assert.equal(tab.hidden,false);
  assert.equal(w.__BC_ROUTE_CAN_VIEW__('productos'),false);
  assert.equal(w.__BC_ROUTE_CAN_VIEW__('operacion'),false);
  assert.equal(w.tienePermiso('productos','editar'),false);
  tab.click();
  await new Promise(resolve=>setImmediate(resolve));
  const panel=w.document.querySelector('#tab-precios');
  assert.match(panel.textContent,/Agua/);
  const input=panel.querySelector('input');
  input.value='bombon';input.dispatchEvent(new w.Event('input'));
  assert.match(panel.textContent,/Bombón.*180/);
  assert.doesNotMatch(panel.textContent,/Agua/);
  assert.equal(panel.querySelectorAll('form,[contenteditable],input:not([type=search])').length,0);
  w._usuarioActual={id:'b',rol:'Dueño'};w._permisosEfectivos={productos:{ver:true,editar:true}};
  w.aplicarPermisosAInterfaz();
  assert.equal(tab.hidden,true);assert.equal(w.__BC_ROUTE_CAN_VIEW__('productos'),true);
});

test('Quick baja verifies assignment independently and can recover from a rejected catalog',async()=>{
  const code=source('bc7-jornada-ui');
  const detail={sesion:{id:'s',es_minorista:true,estado:'EN_CURSO'}};
  const state={detail,selected:'s',workspaceRequestVersion:1};
  let fail=true;
  const calls=[];
  const rpc=async name=>{
    calls.push(name);
    if(name==='bc7_estado_confirmaciones_jornada')return {bajas:{completado:false}};
    if(name==='bc7_productos_ajuste_jornada'&&!fail)return [{nombre:'Agua'}];
    throw Error('offline');
  };
  const load=Function('state','rpc',`
    const quickPortal={kind:'worker',section:'bajas'},navigator={onLine:true},window={};
    const $=()=>null,currentUser=()=>({id:'a'}),boundedWorkspaceRead=p=>p,can=()=>true,renderWorkspace=()=>{};
    ${code.slice(code.indexOf('function ensureWorkspaceOperationData('),code.indexOf('function activateWorkspaceTab('))}
    return ensureWorkspaceOperationData;
  `)(state,rpc);
  assert.equal(await load(detail),false);
  assert.equal(state.workspaceOperationLoaded,false);
  fail=false;
  assert.equal(await load(detail),true);
  assert.equal(detail.server_responsible_access,true);
  assert.equal(detail.productos_ajuste.length,1);
  assert.deepEqual([...new Set(calls)].sort(),['bc7_estado_confirmaciones_jornada','bc7_productos_ajuste_jornada']);
});
