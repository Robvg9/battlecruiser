// Narrow production source adapter. The service client only reads its own connector config;
// all business reads retain the caller's original source JWT and RPC permissions.
import {createClient} from 'npm:@supabase/supabase-js@2.119.2';
import {createSourceHandler} from './receipt-handlers.mjs';
const env=(k:string)=>Deno.env.get(k)||'';
const project="https://papxnkkjtkxsitcsvcme.supabase.co",source="battlecruiser",origin="https://battlecruiser.robvg9.workers.dev",keyId="sl11-live-bc-v1";
const hex=(s:string)=>{if(!/^(?:[0-9a-f]{2})+$/.test(s))throw Error('key_unavailable');return Uint8Array.from(s.match(/../g)!,p=>parseInt(p,16));};
const asHex=(x:Uint8Array)=>Array.from(x,v=>v.toString(16).padStart(2,'0')).join('');
const cors={'access-control-allow-origin':origin,'access-control-allow-methods':'POST,OPTIONS','access-control-allow-headers':'authorization,apikey,x-client-info,content-type','vary':'Origin','cache-control':'no-store'};
const reply=(b:unknown,status=200,headers:Record<string,string>={})=>new Response(JSON.stringify(b),{status,headers:{'content-type':'application/json','cache-control':'no-store',...headers}});
function publicApiKey(){try{const k=JSON.parse(env('SUPABASE_PUBLISHABLE_KEYS'));if(typeof k.default==='string')return k.default;}catch{}return env('SUPABASE_ANON_KEY');}
Deno.serve(async req=>{
 if(env('SUPABASE_URL')!==project)return reply({error:'unavailable'},403);
 if(req.method!=='GET'&&req.headers.get('origin')!==origin)return reply({error:'unavailable'},403);
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
 try{
 const service=createClient(project,env('SUPABASE_SERVICE_ROLE_KEY'),{auth:{persistSession:false,autoRefreshToken:false}});
 const cfg=await service.rpc('sl11_source_config_v1');const c=cfg.data;
 if(cfg.error||!c||!/^[0-9a-f]{96}$/.test(c.privateKey)||!/^[0-9a-f]{64}$/.test(c.destinationPublicKey))throw Error('config_unavailable');
 const key=await crypto.subtle.importKey('pkcs8',hex(c.privateKey),'Ed25519',true,['sign']);
 // Only public verification key is published, never the private seed/JWK.
 if(req.method==='GET'){
  const jwk=await crypto.subtle.exportKey('jwk',key);
  if(typeof jwk.x!=='string')throw Error('key_unavailable');
  const bytes=Uint8Array.from(atob(jwk.x.replace(/-/g,'+').replace(/_/g,'/')+'='),x=>x.charCodeAt(0));
  if(bytes.length!==32)throw Error('key_unavailable');
  return reply({source,keyId,publicKeyHex:asHex(bytes),enabled:c.enabled===true});
 }
 if(req.method!=='POST'||c.enabled!==true)return reply({error:'unavailable'},403,cors);
 const handler=createSourceHandler({source,origin,enabled:true,
  authenticate:async (r:Request)=>{
   const token=r.headers.get('authorization')||'';if(!/^Bearer \S+$/.test(token))return null;
   const sb=createClient(project,publicApiKey(),{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},db:{retry:false},global:{headers:{Authorization:token}}});
   const {data,error}=await sb.auth.getUser(token.slice(7));if(error||!data.user)return null;
   return {id:data.user.id,rpc:(name:string,args:Record<string,unknown>)=>source==='cuevacoin'?sb.schema('api').rpc(name,args):sb.rpc(name,args)};
  },
  authorize:async (user:any,c:any)=>Boolean(user.id)&&c.source===source,
  inventorySnapshot:async (user:any,c:any)=>{
   const x=await user.rpc('sl11_inventory_snapshot_v1',{p_almacen_id:c.scope.warehouseId});
   if(x.error||x.data?.warehouseId!==c.scope.warehouseId||x.data?.complete!==true)throw Error('snapshot_unavailable');
   return x.data;
  },
  keys:{destinationPublicKey:await crypto.subtle.importKey('raw',hex(c.destinationPublicKey),'Ed25519',false,['verify']),sourcePrivateKey:key,sourceKeyId:keyId}
 });
 const result=await handler(req);const headers=new Headers(result.headers);for(const [k,v] of Object.entries(cors))headers.set(k,v);
 return new Response(result.body,{status:result.status,headers});
 }catch{return reply({error:'integration_unavailable'},503,cors);}
});
