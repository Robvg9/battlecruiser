const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const auth=fs.readFileSync('public/js/auth.js','utf8');
const ui=fs.readFileSync('public/js/bc7-jornada-ui.js','utf8');
test('automatic entry uses only matching credentials and stops after logout or user edits',async()=>{
 for(const scenario of ['saved','other','logout','editing']){
  let submits=0;
  const form={dataset:{edited:scenario==='editing'?'1':''},getClientRects:()=>[1],requestSubmit:()=>submits++};
  const pass={value:'',addEventListener(){}};
  const document={getElementById:id=>({email:{value:'worker'},password:pass,'bc-remember-access':{checked:true}})[id]};
  const window={addEventListener(){},PasswordCredential:class{},localStorage:{getItem:key=>key==='key'?'worker':scenario==='logout'?'1':null}};
  const navigator={credentials:{get:async()=>({id:scenario==='other'?'someone':'worker',password:'fixture'})}};
  const run=new Function('document','window','navigator','loginForm',
   "const BC_REMEMBERED_USERNAME_KEY='key',loginBtn={},_bcRecoveryMode=false,_bcSesionActivaId=null,_bcPendingSession=null;"+
   auth.slice(auth.indexOf('async function bcTryRememberedLogin'),auth.indexOf('safeInit("login",'))+';return bcTryRememberedLogin;')(document,window,navigator,form);
  await run();
  assert.equal(submits,scenario==='saved'?1:0);
  assert.equal(pass.value,scenario==='saved'?'fixture':'');
 }
});
test('stalled Jornada reads terminate and only complete matching snapshots are shown',async()=>{
 const state={workspaceOperationPrefetch:null},currentUser=()=>null;
 const load=new Function('rpc','readJornadaSnapshot','offlineReadAvailable','setTimeout','clearTimeout','state','quickPortal','currentUser','window',
 ui.slice(ui.indexOf('function boundedWorkspaceRead'),ui.indexOf('async function openWorkspace(sessionId)'))+';return readWorkspacePair;');
 const read=id=>load(()=>new Promise(()=>{}),async()=>({data:{sesion:{id}}}),()=>false,(f)=>setTimeout(f,10),clearTimeout,state,null,currentUser,{BC_NETWORK_TIMEOUT_MS:12000})('current');
 assert.equal((await read('current')).local,true);
 await assert.rejects(read('other'),e=>e.bcTimeout);
});