// Run the actual CC bridge source with real, independent PostgREST endpoints.
// Only the Auth /user route is replaced by a JWT-verified test RPC, and an
// optional transport fault drops a response after the real DB commits.
import assert from 'node:assert/strict';
import {createHmac,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import vm from 'node:vm';
const bc='10000000-0000-4000-8000-000000000002',cc='20000000-0000-4000-8000-000000000002';
const payrollBc='10000000-0000-4000-8000-000000000003',payrollCc='20000000-0000-4000-8000-000000000003';
const bo='10000000-0000-4000-8000-000000000001',co='20000000-0000-4000-8000-000000000001';
const bs='30000000-0000-4000-8000-000000000002',cs='40000000-0000-4000-8000-000000000002';
const salary='50000000-0000-4000-8000-000000000003',expense='50000000-0000-4000-8000-000000000004';
const salaryKey='60000000-0000-4000-8000-000000000003',expenseKey='60000000-0000-4000-8000-000000000004';
const key='42'.repeat(32),payrollKey='43'.repeat(32),jwtKey=process.env.F_QA_JWT_KEY;
const urls={bc:'http://127.0.0.1:38081',cc:'http://127.0.0.1:38082'};
function token(sub,session_id,role='authenticated'){
 const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
 const msg=enc({alg:'HS256',typ:'JWT'})+'.'+enc({sub,session_id,role,exp:Math.floor(Date.now()/1000)+3600});
 return msg+'.'+createHmac('sha256',jwtKey).update(msg).digest('base64url');
}
const owner=token(bo,'30000000-0000-4000-8000-000000000001'),worker=token(bc,bs);
const ccOwner=token(co,'40000000-0000-4000-8000-000000000001'),ccWorker=token(cc,cs),service=token(co,null,'service_role');
function sql(side,s){return execFileSync('docker',['exec','-i','f-qa-'+side,'psql','-X','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-Atc',s],{encoding:'utf8'}).trim()}
async function req(side,path,t,body,method=body===undefined?'GET':'POST',schema){
 const r=await fetch(urls[side]+path,{method,headers:{Authorization:'Bearer '+t,'Content-Type':'application/json',...(schema?{'Accept-Profile':schema}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
 const raw=await r.text();let data;try{data=JSON.parse(raw)}catch{data=raw}return {ok:r.ok,status:r.status,data};
}
async function rpc(side,name,t,body){return req(side,'/rpc/'+name,t,body)}
async function ok(p){const r=await p;assert.ok(r.ok,JSON.stringify(r));return r.data}
async function denied(p){const r=await p;assert.equal(r.ok,false,JSON.stringify(r));return r}
let handler,drop=null,ccCalls=0;
const bridge=stripTypeScriptTypes(readFileSync('cc-candidate/supabase/functions/bc-payroll-bridge/index.ts','utf8'),{mode:'strip'});
const transport=async(url,init)=>{
 const u=new URL(url),side=u.hostname==='papxnkkjtkxsitcsvcme.supabase.co'?'bc':u.hostname==='cc.qa.invalid'?'cc':null;
 assert.ok(side,'unexpected external URL '+u.hostname);
 let path=u.pathname.replace(/^\/rest\/v1/,'');
 let options=init;
 if(path==='/auth/v1/user'){path='/rpc/qa_auth_user';options={...init,method:'POST',headers:{...init.headers,'Content-Type':'application/json'},body:'{}'}}
 const r=await fetch(urls[side]+path+u.search,options);
 const action=init.body?JSON.parse(init.body).p_accion:null;
 if(side==='cc'&&path==='/rpc/cc_bc_employee_archive')ccCalls++;
 if(drop&&drop.side===side&&drop.path===path&&(!drop.action||drop.action===action)&&r.ok){drop=null;return new Response(JSON.stringify({message:'QA lost response after commit'}),{status:503})}
 return r;
};
vm.runInNewContext(bridge,{Deno:{serve:f=>handler=f,env:{get:k=>({SUPABASE_URL:'https://cc.qa.invalid',SUPABASE_SERVICE_ROLE_KEY:service,BC_ARCHIVE_RECEIPT_KEY:key,BC_PAYROLL_RECEIPT_KEY:payrollKey})[k]}},fetch:transport,Request,Response,Headers,URL,console,crypto:globalThis.crypto,TextEncoder,Uint8Array});
async function call(action,t=owner,extra={}){const r=await handler(new Request('https://cc.qa.invalid/bridge',{method:'POST',headers:{origin:'https://battlecruiser.robvg9.workers.dev',authorization:'Bearer '+t,'content-type':'application/json'},body:JSON.stringify({action,bc_usuario_id:bc,...extra})}));return {status:r.status,body:await r.json()}}
async function payroll(action,extra){const r=await handler(new Request('https://cc.qa.invalid/bridge',{method:'POST',headers:{origin:'https://battlecruiser.robvg9.workers.dev',authorization:'Bearer '+owner,'content-type':'application/json'},body:JSON.stringify({action,...extra})}));return {status:r.status,body:await r.json()}}
async function success(action){const r=await call(action);assert.equal(r.body.ok,true,JSON.stringify(r))}
async function fail(action,t=owner){const r=await call(action,t);assert.equal(r.body.ok,false,JSON.stringify(r))}
// Exercise the real CC server RPC and its durable idempotency row through the
// actual Edge bridge, then the exact receipt-verified BC finish RPCs. The
// historical 9,113.50 salary and 5,960.00 withdrawal are synthetic references:
// this fixture inserts new disposable rows and never reads or changes LIVE pay.
sql('bc',"insert into auth.users(id) values('"+payrollBc+"')");
sql('bc',"insert into public.usuarios(id,nombre,role_id,activo) values('"+payrollBc+"','QA payroll worker','00000000-0000-4000-8000-000000000002',true)");
sql('bc',"insert into public.bc_cuevacoin_vinculos(bc_usuario_id,cc_perfil_id,activo) values('"+payrollBc+"','"+payrollCc+"',true)");
sql('cc',"insert into public.perfiles values('"+payrollCc+"',false,true,'activo',0,'QA payroll employee','qapayroll')");
sql('bc',"insert into public.bc_nomina_salarios(id,usuario_id,estado,cuevacoin_perfil_id,salario_neto,idempotency_key) values('"+salary+"','"+payrollBc+"','LISTO_PARA_PAGO','"+payrollCc+"',9113.50,'"+salaryKey+"')");
sql('bc',"insert into public.gastos(id,beneficiario_usuario_id,categoria_nomina,estado,cuevacoin_perfil_id,monto,idempotency_key,cuevacoin_pago_estado) values('"+expense+"','"+payrollBc+"','SALARIOS','PENDIENTE','"+payrollCc+"',5960.00,'"+expenseKey+"','PENDIENTE')");
await ok(rpc('bc','bc7_payroll_begin_credit',owner,{p_salary_id:salary}));
await denied(rpc('bc','bc7_payroll_finish_credit',owner,{p_salary_id:salary,p_cc_transaccion_id:randomUUID(),p_receipt:'0'.repeat(64)}));
drop={side:'cc',path:'/rpc/admin_operar_nomina_integrado'};
let payrollResult=await payroll('credit_salary',{salary_id:salary});assert.equal(payrollResult.body.ok,false,'Expected the simulated post-commit credit response loss');
assert.equal(sql('cc',"select count(*) from public.transacciones where usuario_id='"+payrollCc+"' and tipo='deposito_admin'"),'1');
payrollResult=await payroll('credit_salary',{salary_id:salary});assert.equal(payrollResult.body.ok,true,JSON.stringify(payrollResult));
assert.equal(sql('bc',"select estado from public.bc_nomina_salarios where id='"+salary+"'"),'PAGADO');
assert.equal(sql('cc',"select count(*) from public.transacciones where usuario_id='"+payrollCc+"' and tipo='deposito_admin'"),'1');
assert.equal(Number(sql('cc',"select cantidad from public.transacciones where usuario_id='"+payrollCc+"' and tipo='deposito_admin'")),9113.5);
assert.equal(Number(sql('cc',"select saldo_despues from public.transacciones where usuario_id='"+payrollCc+"' and tipo='deposito_admin'")),9113.5);
payrollResult=await payroll('credit_salary',{salary_id:salary});assert.equal(payrollResult.body.ok,true,JSON.stringify(payrollResult));
assert.equal(sql('cc',"select count(*) from public.transacciones where usuario_id='"+payrollCc+"' and tipo='deposito_admin'"),'1');
drop={side:'cc',path:'/rpc/admin_operar_nomina_integrado'};
payrollResult=await payroll('withdraw_salary',{expense_id:expense});assert.equal(payrollResult.body.ok,false,'Expected the simulated post-commit withdrawal response loss');
assert.equal(sql('cc',"select count(*) from public.transacciones where usuario_id='"+payrollCc+"' and tipo='retiro_admin'"),'1');
assert.equal(Number(sql('cc',"select saldo from public.perfiles where id='"+payrollCc+"'")),3153.5);
payrollResult=await payroll('withdraw_salary',{expense_id:expense});assert.equal(payrollResult.body.ok,true,JSON.stringify(payrollResult));
assert.equal(sql('bc',"select cuevacoin_pago_estado from public.gastos where id='"+expense+"'"),'APLICADO');
assert.equal(Number(sql('cc',"select cantidad from public.transacciones where usuario_id='"+payrollCc+"' and tipo='retiro_admin'")),-5960);
assert.equal(Number(sql('cc',"select saldo_antes from public.transacciones where usuario_id='"+payrollCc+"' and tipo='retiro_admin'")),9113.5);
assert.equal(Number(sql('cc',"select saldo_despues from public.transacciones where usuario_id='"+payrollCc+"' and tipo='retiro_admin'")),3153.5);
assert.equal(Number(sql('cc',"select saldo from public.perfiles where id='"+payrollCc+"'")),3153.5);
assert.equal(sql('cc',"select count(*) from public.transacciones where usuario_id='"+payrollCc+"'"),'2');
payrollResult=await payroll('withdraw_salary',{expense_id:expense});assert.equal(payrollResult.body.ok,true,JSON.stringify(payrollResult));
assert.equal(sql('cc',"select count(*) from public.transacciones where usuario_id='"+payrollCc+"' and tipo='retiro_admin'"),'1');
assert.equal(Number(sql('cc',"select saldo from public.perfiles where id='"+payrollCc+"'")),3153.5);
const ctx=()=>ok(rpc('bc','bc7_employee_archive_context',owner,{p_usuario_id:bc}));
const ccArgs=(act,id)=>({p_admin_id:co,p_perfil_id:cc,p_bc_usuario_id:bc,p_accion:act,p_archivo_id:id});
const bcActivate=()=>req('bc','/usuarios?id=eq.'+bc,owner,{activo:true},'PATCH');
const ccActivate=()=>req('cc','/perfiles?id=eq.'+cc,ccOwner,{estado:'activo'},'PATCH');
await ok(rpc('cc','cc_bc_employee_archive',service,ccArgs('VINCULAR',null)));
assert.equal((await ok(req('bc','/usuarios?id=eq.'+bc,worker))).length,1);
assert.equal((await ok(req('cc','/perfiles?id=eq.'+cc,ccWorker))).length,1);
await fail('archive_employee',worker);assert.equal(ccCalls,0);
drop={side:'cc',path:'/rpc/cc_bc_employee_archive',action:'ARCHIVAR'};
await fail('archive_employee');let c=await ctx(),job1=c.archivo_id;
assert.equal(c.estado_sync,'PENDIENTE');
await denied(req('bc','/usuarios?id=eq.'+bc,worker));
await denied(req('cc','/perfiles?id=eq.'+cc,ccWorker));
await denied(rpc('bc','bc7_employee_archive_confirm',owner,{p_usuario_id:bc,p_cc_perfil_id:cc,p_archivo_id:job1}));
await denied(rpc('bc','bc_block_f_archive_receipt',owner,{p_usuario_id:bc,p_cc_perfil_id:cc,p_archivo_id:job1,p_accion:'ARCHIVAR',p_receipt:'0'.repeat(64)}));
await success('retry_employee_sync');assert.equal((await ctx()).estado_sync,'CONFIRMADO');
drop={side:'cc',path:'/rpc/cc_bc_employee_archive',action:'RESTAURAR'};
await fail('restore_employee');assert.equal((await ctx()).estado_sync,'RESTAURANDO');
await denied(bcActivate());await denied(ccActivate());
drop={side:'bc',path:'/rpc/bc_block_f_archive_receipt',action:'FINALIZAR_RESTAURACION'};
await fail('retry_employee_sync');assert.equal((await ctx()).estado_sync,'RESTAURADO');
await denied(bcActivate());await denied(ccActivate());
drop={side:'cc',path:'/rpc/cc_block_f_confirm_bc_restore'};
await fail('retry_employee_sync');await denied(bcActivate());
await success('retry_employee_sync');await success('retry_employee_sync');
assert.equal(sql('bc',"select cc_release_confirmed from private.bc_employee_archive_sync where usuario_id='"+bc+"'"),'t');
assert.equal(sql('cc',"select bc_restore_confirmed from fortuna_private.bc_employee_archive_link where perfil_id='"+cc+"'"),'t');
assert.equal(sql('bc',"select activo from usuarios where id='"+bc+"'"),'f');
assert.equal(sql('cc',"select estado from perfiles where id='"+cc+"'"),'inactivo');
await ok(bcActivate());await ok(ccActivate());
await denied(req('bc','/usuarios?id=eq.'+bc,worker));await denied(req('cc','/perfiles?id=eq.'+cc,ccWorker));
const bnew=randomUUID(),cnew=randomUUID();
sql('bc',"insert into auth.sessions(id,user_id) values('"+bnew+"','"+bc+"')");
sql('cc',"insert into auth.sessions(id,user_id) values('"+cnew+"','"+cc+"')");
const bt=token(bc,bnew),ct=token(cc,cnew);
assert.equal((await ok(req('bc','/usuarios?id=eq.'+bc,bt))).length,1);
assert.equal((await ok(req('cc','/perfiles?id=eq.'+cc,ct))).length,1);
assert.equal((await ok(req('bc','/objects',bt,undefined,'GET','storage'))).length,1);
assert.equal((await ok(req('cc','/objects',ct,undefined,'GET','storage'))).length,1);
sql('bc',"delete from auth.sessions where id='"+bnew+"'");sql('cc',"delete from auth.sessions where id='"+cnew+"'");
await denied(req('bc','/usuarios?id=eq.'+bc,bt));await denied(req('cc','/perfiles?id=eq.'+cc,ct));
await denied(req('bc','/objects',bt,undefined,'GET','storage'));await denied(req('cc','/objects',ct,undefined,'GET','storage'));
await success('archive_employee');const job2=(await ctx()).archivo_id;assert.notEqual(job1,job2);
await success('restore_employee');
await denied(rpc('cc','cc_bc_employee_archive',service,ccArgs('ARCHIVAR',job1)));
await denied(rpc('cc','cc_block_f_confirm_bc_restore',ccOwner,{p_perfil_id:cc,p_bc_usuario_id:bc,p_archivo_id:job2}));
assert.equal(sql('cc',"select count(*) from fortuna_private.bc_employee_archive_operation_ids where perfil_id='"+cc+"'"),'2');
assert.equal(Number(sql('cc',"select saldo from perfiles where id='"+cc+"'")),0);
assert.equal(Number(sql('cc',"select saldo from perfiles where id='"+payrollCc+"'")),3153.5);
assert.equal(sql('cc',"select count(*) from auditoria where accion like 'Archivó mediante BattleCruiser:%'"),'2');
assert.equal(sql('bc',"select count(*) from private.qa_audit where tipo='usuario_archivo'"),'2');
assert.equal(sql('cc',"select count(*) from perfiles"),'3');
console.log('G_HISTORICAL_AMOUNTS_SYNTHETIC_PASS: 9113.50 credit, 5960.00 partial withdrawal, 3153.50 ending balance; lost-response retries remained idempotent; no LIVE operation');
console.log('BLOCK_F_DUAL_POSTGREST_PASS: actual SQL, bridge, distinct JWT APIs, multi-cycle replay, lost responses, reciprocal activation, old and revoked sessions, Storage RLS and unchanged payroll balance');
