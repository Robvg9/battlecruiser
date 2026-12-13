// BattleCruiser server coordinator. The browser never supplies a CuevaCoin receipt.
const CC_URL="https://zqgmjwfvluboiporytcq.supabase.co/functions/v1/bc-payroll-bridge";
const CC_KEY="sb_publishable_fyqk_L78-Kv--pmzbIsqPw_iWFjVLug";
const LIVE_ORIGIN="https://battlecruiser.robvg9.workers.dev";
const allowed=new Set([LIVE_ORIGIN,"https://bc-pr-224-battlecruiser.robvg9.workers.dev"]);
const uuid=(x:unknown)=>typeof x==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x);
function env(k:string){const v=Deno.env.get(k);if(!v)throw new Error("Servicio de nómina sin configurar.");return v;}
function reply(origin:string|null,status:number,data:unknown){return new Response(data===null?null:JSON.stringify(data),{status,headers:{
 "Access-Control-Allow-Origin":origin&&allowed.has(origin)?origin:"null",
 "Access-Control-Allow-Headers":"authorization,apikey,content-type","Access-Control-Allow-Methods":"POST,OPTIONS",
 "Vary":"Origin","Cache-Control":"no-store","Content-Type":"application/json"
}});}
async function request(url:string,key:string,token:string,data?:unknown,origin?:string){
 const response=await fetch(url,{method:data===undefined?"GET":"POST",headers:{apikey:key,Authorization:"Bearer "+token,...(origin?{Origin:origin}:{}),...(data===undefined?{}:{"Content-Type":"application/json"})},...(data===undefined?{}:{body:JSON.stringify(data)}),signal:AbortSignal.timeout(25000)});
 const body=await response.json().catch(()=>null);
 if(!response.ok||body?.ok===false)throw new Error(String(body?.error||body?.message||"El servidor no confirmó el retiro."));
 return body;
}
Deno.serve(async(req:Request)=>{
 const origin=req.headers.get("origin");
 if(req.method==="OPTIONS")return reply(origin,204,null);
 if(req.method!=="POST"||!origin||!allowed.has(origin))return reply(origin,403,{ok:false,error:"Origen o método no autorizado."});
 const token=req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
 if(!token)return reply(origin,401,{ok:false,error:"Inicia sesión en BattleCruiser."});
 try{
  const url=env("SUPABASE_URL"),anon=env("SUPABASE_ANON_KEY"),service=env("SUPABASE_SERVICE_ROLE_KEY");
  const user=await request(url+"/auth/v1/user",anon,token);
  if(!uuid(user?.id))return reply(origin,401,{ok:false,error:"Sesión no válida."});
  const body=await req.json();
  const rpc=(name:string,args:unknown)=>request(url+"/rest/v1/rpc/"+name,anon,token,args);
  const serviceRpc=(name:string,args:unknown)=>request(url+"/rest/v1/rpc/"+name,service,service,args);
  const cc=(args:unknown)=>request(CC_URL,CC_KEY,token,args,LIVE_ORIGIN);
  if(body?.action==="register_salary"){
   const p=body.payload||{},amount=Number(p.p_monto),concept=String(p.p_concepto||"").trim();
   if(!uuid(p.p_turno_sesion_id)||!uuid(p.p_beneficiario_usuario_id)||!uuid(p.p_idempotency_key)||!concept||concept.length>450||!Number.isFinite(amount)||amount<=0||Math.abs(amount*100-Math.round(amount*100))>1e-6)
    return reply(origin,400,{ok:false,error:"Completa beneficiario, concepto e importe con hasta dos decimales."});
   const expense=await serviceRpc("bc7_payroll_register_salary_service",{p_actor:user.id,p_turno_sesion_id:p.p_turno_sesion_id,p_beneficiario_usuario_id:p.p_beneficiario_usuario_id,p_concepto:concept,p_monto:amount,p_descripcion:typeof p.p_descripcion==="string"?p.p_descripcion:null,p_idempotency_key:p.p_idempotency_key});
   if(!uuid(expense))throw new Error("No se confirmó el expediente salarial.");
   const receipt=await cc({action:"reserve_salary",expense_id:expense});
   if(receipt?.id!==expense||!["RESERVADO","APROBADO"].includes(receipt?.estado)||!uuid(receipt?.transaccion_id))throw new Error("CuevaCoin todavía no confirmó la reserva.");
   const confirmation=await serviceRpc("bc7_payroll_confirm_reservation_service",{p_gasto_id:expense,p_actor:user.id,p_cc_tx:receipt.transaccion_id});
   if(confirmation?.ok!==true)throw new Error("Reserva pendiente de conciliación.");
   return reply(origin,200,{ok:true,expense_id:expense,estado:confirmation.estado});
  }
  if(body?.action==="reject_salary"){
   const expense=body.expense_id,reason=String(body.reason||"").trim();
   if(!uuid(expense)||!reason||reason.length>500)return reply(origin,400,{ok:false,error:"Motivo de rechazo obligatorio."});
   const prepared=await rpc("bc7_payroll_prepare_rejection",{p_gasto_id:expense,p_reason:reason});
   if(prepared?.already_rejected)return reply(origin,200,{ok:true,estado:"RECHAZADO",already:true});
   const receipt=await cc({action:"reject_salary",expense_id:expense,reason});
   if(receipt?.id!==expense||receipt?.estado!=="RECHAZADO"||
      (receipt.transaccion_id!=null&&!uuid(receipt.transaccion_id))||
      (receipt.refund_tx!=null&&!uuid(receipt.refund_tx))||
      ((receipt.transaccion_id==null)!==(receipt.refund_tx==null)))throw new Error("CuevaCoin no confirmó la devolución.");
   const confirmation=await serviceRpc("bc7_payroll_confirm_rejection_service",{p_gasto_id:expense,p_actor:user.id,p_reason:reason,p_cc_tx:receipt.transaccion_id??null,p_refund_tx:receipt.refund_tx??null});
   return reply(origin,200,confirmation);
  }
  return reply(origin,400,{ok:false,error:"Acción no reconocida."});
 }catch(e){return reply(origin,400,{ok:false,error:String((e as Error)?.message||"No se pudo confirmar. Reintenta con la misma referencia.")});}
});