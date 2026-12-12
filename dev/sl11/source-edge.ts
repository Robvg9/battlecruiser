// Candidate deployed in the SOURCE application's backend, never in SimpleLife.
// A real user authorizes the exact challenge in the source UI. No service key.
import {createClient} from 'npm:@supabase/supabase-js@2.119.2';
import {createSourceHandler} from './receipt-handlers.mjs';
const env=(k:string)=>Deno.env.get(k)||'';
const source=env('SL11_SOURCE_KIND');
const project=env('SUPABASE_URL');
const expected=env('SL11_SOURCE_DEV_URL');
const origin=env('SL11_SOURCE_ORIGIN');
const production=new Set(['https://papxnkkjtkxsitcsvcme.supabase.co','https://zqgmjwfvluboiporytcq.supabase.co']);
const destination='https://iybnjrnysiikbtokyshg.supabase.co';
const isEnabled=()=>env('SL11_DEV_ENABLED')==='true'&&['battlecruiser','cuevacoin'].includes(source)&&project===expected&&/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(project)&&project!==destination&&!production.has(project)&&/^https:\/\/[a-z0-9.-]+$/.test(origin);
const hex=(s:string)=>{if(!/^(?:[0-9a-f]{2})+$/.test(s))throw Error('key_unavailable');return Uint8Array.from(s.match(/../g)!,p=>parseInt(p,16));};
const cors={'access-control-allow-origin':origin,'access-control-allow-methods':'POST,OPTIONS','access-control-allow-headers':'authorization,apikey,x-client-info,content-type','vary':'Origin','cache-control':'no-store'};
function publicApiKey(){const configured=env('SUPABASE_PUBLISHABLE_KEYS');try{if(configured){const parsed=JSON.parse(configured);if(typeof parsed.default==='string')return parsed.default;}}catch{}return env('SUPABASE_ANON_KEY');}
Deno.serve(async req=>{
 if(!isEnabled()||req.headers.get('origin')!==origin)return new Response(null,{status:403});
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
 try{
  const handler=createSourceHandler({source,origin,enabled:true,
   authenticate:async (r:Request)=>{
    const token=r.headers.get('authorization')||'';
    if(!/^Bearer \S+$/.test(token))return null;
    const sb=createClient(project,publicApiKey(),{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},db:{retry:false},global:{headers:{Authorization:token}}});
    const {data,error}=await sb.auth.getUser(token.slice(7));if(error||!data.user)return null;
    return {id:data.user.id,rpc:(name:string,args:Record<string,unknown>)=>source==='cuevacoin'?sb.schema('api').rpc(name,args):sb.rpc(name,args)};
   },
   // Only the source's own authenticated RPC may attest resource permissions.
   // A valid signed challenge + explicit approval cannot elevate that session.
   authorize:async (user:any,c:any)=>Boolean(user.id)&&c.source===source,
   inventorySnapshot:async (user:any,c:any)=>{
    const response=await user.rpc('sl11_inventory_snapshot_v1',{p_almacen_id:c.scope.warehouseId});
    if(response.error||response.data?.warehouseId!==c.scope.warehouseId||response.data?.complete!==true)throw Error('snapshot_unavailable');
    return response.data;
   },
   keys:{destinationPublicKey:await crypto.subtle.importKey('raw',hex(env('SL11_DEST_PUBLIC_KEY_HEX')),'Ed25519',false,['verify']),sourcePrivateKey:await crypto.subtle.importKey('pkcs8',hex(env('SL11_SOURCE_PRIVATE_KEY_PKCS8_HEX')),'Ed25519',false,['sign']),sourceKeyId:env('SL11_SOURCE_KEY_ID')}
  });
  const result=await handler(req);const headers=new Headers(result.headers);for(const [k,v] of Object.entries(cors))headers.set(k,v);
  return new Response(result.body,{status:result.status,headers});
 }catch{return new Response(JSON.stringify({error:'integration_unavailable'}),{status:503,headers:{...cors,'content-type':'application/json'}});}
});
