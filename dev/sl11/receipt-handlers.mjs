import {signChallenge,verifyChallenge,issueReceipt,verifyReceipt} from './receipt-protocol.mjs';
import {closedSales,inventoryValue,payableByContact} from './externalMetrics.mjs';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const fail=()=>{throw Error('external_metric_unavailable')};
const date=()=>new Date().toISOString();
const body=async req=>{const raw=await req.text();if(raw.length>24000)return fail();return JSON.parse(raw)};
function response(data,status=200){return new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json','cache-control':'no-store'}})}
function allowedRequest(req,origin){return req.method==='POST'&&typeof origin==='string'&&req.headers.get('origin')===origin}
const user=async (req,authenticate)=>{const u=await authenticate(req);if(!u||!UUID.test(u.id))return fail();return u};
const result=async p=>{const x=await p;if(x?.error||x?.data===undefined||x?.data===null)return fail();return x.data};
// The real application must install the handler on its own authenticated
// origin. Authenticate via the source session, not a SimpleLife token.
// The per-request approval is displayed in that source application BEFORE
// POST. The source authorization callback must also validate scope and actor.
export function createSourceHandler({source,origin,enabled=false,authenticate,authorize,keys,clock=date,inventorySnapshot}){
 return async req=>{
  if(!enabled||!allowedRequest(req,origin))return response({error:'unavailable'},403);
  try{
   const u=await user(req,authenticate),b=await body(req);
   if(exact(b,['action','envelope'])&&b.action==='inspect'){
    const c=await verifyChallenge(b.envelope,{destinationPublicKey:keys.destinationPublicKey,now:clock()});
    if(c.source!==source||!await authorize(u,c))return fail();
    // No operational read or source receipt is generated in this step.
    return response({verified:true,source:c.source,metric:c.metric,scope:c.scope,unit:c.unit,period:c.period,expiresAt:c.expiresAt,nonce:c.nonce});
   }
   if(!exact(b,['envelope','approve'])||b.approve!==true)return response({error:'approval_required'},400);
   const receipt=await issueReceipt(b.envelope,{...keys,expectedSource:source,now:clock,authorizeAndRead:async c=>{
    if(!await authorize(u,c)||typeof u.rpc!=='function')return fail();
    if(source==='cuevacoin'){
     const rows=await result(u.rpc('list_obligations',{p_contact_id:c.scope.contactId,p_currency_code:c.unit,p_direction:'payable'}));
     return payableByContact(rows,{contactId:c.scope.contactId,unit:c.unit,observedAt:clock(),contactAuthorized:true});
    }
    if(source!=='battlecruiser'||c.unit!=='CUP')return fail();
    const args={p_almacen_id:c.scope.warehouseId};
    if(c.metric==='inventory_value'){
     // An independent complete-read gate is mandatory. Two successful RPCs
     // alone do not establish snapshot consistency or coverage.
     if(typeof inventorySnapshot!=='function')return fail();
     const snapshot=await inventorySnapshot(u,c);
     return inventoryValue(snapshot?.ordinary,snapshot?.mixed,{warehouseId:c.scope.warehouseId,observedAt:clock(),sourceCurrency:c.unit,complete:snapshot?.complete});
    }
    const report=await result(u.rpc('bc_reportes_jornadas_cerradas',{...args,p_desde:c.period.from,p_hasta:c.period.to}));
    return closedSales(report,{warehouseId:c.scope.warehouseId,from:c.period.from,to:c.period.to,observedAt:clock(),sourceCurrency:c.unit,...(c.metric==='closed_jornada_sales'?{jornadaId:c.scope.jornadaId}:{})});
   }});
   return response(receipt);
  }catch{return response({error:'external_metric_unavailable'},403)}
 };
}
// Destination server uses authenticated SimpleLife identity plus privileged
// RPC adapter. Never return source credentials or accept keys from browser.
export function createDestinationHandler({origin,enabled=false,authenticate,serviceRpc,destinationPrivateKey,destinationPublicKey,sourceKeys,clock=date}){
 return async req=>{
  if(!enabled||!allowedRequest(req,origin))return response({error:'unavailable'},403);
  try{
   const u=await user(req,authenticate),b=await body(req);
   if(!UUID.test(b?.linkId||''))return fail();
   if(exact(b,['action','linkId','from','to'])&&b.action==='issue'){
    if(!/^\d{4}-\d\d-\d\d$/.test(b.from)||!/^\d{4}-\d\d-\d\d$/.test(b.to))return fail();
    const c=await result(serviceRpc('sl11_issue_metric_challenge',{p_auth_user_id:u.id,p_link_id:b.linkId,p_from:b.from,p_to:b.to}));
    return response(await signChallenge(c,destinationPrivateKey));
   }
   if(exact(b,['action','linkId','challengeEnvelope','receiptEnvelope'])&&b.action==='redeem'){
    const pending=await verifyChallenge(b.challengeEnvelope,{destinationPublicKey,now:clock()});
    const pinned=sourceKeys[pending.source];if(!pinned)return fail();
    const accepted=await verifyReceipt(b.receiptEnvelope,{pendingChallenge:pending,sourcePublicKey:pinned.publicKey,expectedKeyId:pinned.keyId,now:clock()});
    const receiptId=await result(serviceRpc('sl11_redeem_verified_metric',{p_auth_user_id:u.id,p_link_id:b.linkId,p_receipt:accepted.receipt,p_digest:accepted.receiptSha256}));
    if(!UUID.test(receiptId))return fail();
    return response({receiptId});
   }
   return response({error:'invalid_request'},400);
  }catch{return response({error:'external_metric_unavailable'},403)}
 };
}
