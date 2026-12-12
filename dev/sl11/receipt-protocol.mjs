// SL-11 signed, short-lived source receipts. Server-side only. No source
// credentials, raw reports or private names in the cross-project payload.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX=/^[0-9a-f]{64}$/;
const SIG=/^[0-9a-f]{128}$/;
const KEY=/^[a-z0-9_-]{1,64}$/;
const CURRENCY=new Set(['CUP','USD','EUR']);
const MAX_MINOR=100000000000000n;
const TTL=300000;
const enc=new TextEncoder();
const fail=()=>{throw new Error('external_receipt_rejected')};
const exact=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const uuid=x=>typeof x==='string'&&UUID.test(x)?x:fail();
const hex=x=>typeof x==='string'&&HEX.test(x)?x:fail();
function ms(x){
 if(typeof x!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(x))return fail();
 const n=Date.parse(x);return Number.isFinite(n)&&new Date(n).toISOString()===x?n:fail();
}
function date(x){
 if(typeof x!=='string'||!/^\d{4}-\d\d-\d\d$/.test(x))return fail();
 return ms(x+'T00:00:00.000Z');
}
function metricSpec(source,metric,scope){
 if(source==='battlecruiser'&&metric==='closed_sales_total'&&exact(scope,['warehouseId']))return [uuid(scope.warehouseId)];
 if(source==='battlecruiser'&&metric==='closed_jornada_sales'&&exact(scope,['warehouseId','jornadaId']))return [uuid(scope.warehouseId),uuid(scope.jornadaId)];
 if(source==='battlecruiser'&&metric==='inventory_value'&&exact(scope,['warehouseId']))return [uuid(scope.warehouseId)];
 if(source==='cuevacoin'&&metric==='payable_contact_total'&&exact(scope,['contactId']))return [uuid(scope.contactId)];
 return fail();
}
const periodParts=p=>{if(!exact(p,['from','to'])||date(p.from)>date(p.to)||date(p.to)-date(p.from)>366*86400000)return fail();return [p.from,p.to]};
const money=x=>{if(!CURRENCY.has(x))return fail();return x};
const minor=x=>{if(typeof x!=='string'||! /^(0|[1-9][0-9]{0,14})$/.test(x)||BigInt(x)>MAX_MINOR)return fail();return x};
const challengeFields=['v','audience','nonce','binding','source','metric','scope','unit','period','issuedAt','expiresAt'];
const receiptFields=['v','audience','nonce','binding','source','metric','scope','unit','period','observedAt','issuedAt','expiresAt','valueMinor','minorUnitScale','quality','receiptId','keyId'];
const keyId=x=>typeof x==='string'&&KEY.test(x)?x:fail();
function challengeArray(c){
 if(!exact(c,challengeFields)||c.v!==1||c.audience!=='simplelife-dev')return fail();
 if(ms(c.expiresAt)<=ms(c.issuedAt)||ms(c.expiresAt)-ms(c.issuedAt)>TTL)return fail();
 return [c.v,c.audience,hex(c.nonce),hex(c.binding),c.source,c.metric,metricSpec(c.source,c.metric,c.scope),money(c.unit),periodParts(c.period),c.issuedAt,c.expiresAt];
}
function receiptArray(r){
 if(!exact(r,receiptFields)||r.v!==1||r.audience!=='simplelife-dev'||r.minorUnitScale!==2)return fail();
 const expectedQuality=r.metric==='closed_sales_total'||r.metric==='closed_jornada_sales'?'source_reported_estimate':'source_reported';
 if(r.quality!==expectedQuality||ms(r.observedAt)>ms(r.issuedAt)||ms(r.expiresAt)<=ms(r.issuedAt)||ms(r.expiresAt)-ms(r.issuedAt)>TTL)return fail();
 return [r.v,r.audience,hex(r.nonce),hex(r.binding),r.source,r.metric,metricSpec(r.source,r.metric,r.scope),money(r.unit),periodParts(r.period),r.observedAt,r.issuedAt,r.expiresAt,minor(r.valueMinor),r.minorUnitScale,r.quality,uuid(r.receiptId),keyId(r.keyId)];
}
const bytes=a=>enc.encode(JSON.stringify(a));
const toHex=a=>Array.from(new Uint8Array(a),b=>b.toString(16).padStart(2,'0')).join('');
const fromHex=x=>Uint8Array.from(x.match(/../g),p=>parseInt(p,16));
function live(c,now){challengeArray(c);const n=ms(now);if(n<ms(c.issuedAt)||n>=ms(c.expiresAt))return fail();}
function sameScope(a,b){return JSON.stringify(metricSpec(a.source,a.metric,a.scope))===JSON.stringify(metricSpec(b.source,b.metric,b.scope))}
function matches(a,b){return a.source===b.source&&a.metric===b.metric&&a.unit===b.unit&&sameScope(a,b)&&JSON.stringify(periodParts(a.period))===JSON.stringify(periodParts(b.period))}
function sameKey(k,usage){if(!k||k.algorithm?.name!=='Ed25519'||!k.usages?.includes(usage)||k.type!==(usage==='sign'?'private':'public'))return fail();return k}
export async function verifyChallenge(envelope,{destinationPublicKey,now}){
 if(!exact(envelope,['challenge','signature'])||typeof envelope.signature!=='string'||!SIG.test(envelope.signature))return fail();
 const c=envelope.challenge;live(c,now);
 if(!await crypto.subtle.verify('Ed25519',sameKey(destinationPublicKey,'verify'),fromHex(envelope.signature),bytes(challengeArray(c))))return fail();
 return c;
}
export async function signChallenge(challenge,privateKey){
 return {challenge,signature:toHex(await crypto.subtle.sign('Ed25519',sameKey(privateKey,'sign'),bytes(challengeArray(challenge))))};
}
// authorizeAndRead is mandatory server-owned code on the source side. It
// authenticates source session, confirms the explicit challenge/scope, verifies
// source permission and returns a fresh bounded projection, not caller input.
export async function issueReceipt(envelope,{destinationPublicKey,sourcePrivateKey,sourceKeyId,expectedSource,now,authorizeAndRead}){
 if(!exact(envelope,['challenge','signature'])||typeof envelope.signature!=='string'||!SIG.test(envelope.signature)||typeof authorizeAndRead!=='function')return fail();
 const readTime=typeof now==='function'?now:()=>now;
 const c=await verifyChallenge(envelope,{destinationPublicKey,now:readTime()});
 if(c.source!==expectedSource)return fail();
 const o=await authorizeAndRead(c);
 now=readTime();live(c,now);
 if(!o||!matches(o,c)||o.minorUnitScale!==2)return fail();
 if(ms(o.observedAt)<ms(c.issuedAt)||ms(o.observedAt)>ms(now))return fail();
 const r={v:1,audience:c.audience,nonce:c.nonce,binding:c.binding,source:c.source,metric:c.metric,scope:c.scope,unit:c.unit,period:c.period,observedAt:o.observedAt,issuedAt:now,expiresAt:c.expiresAt,valueMinor:o.valueMinor,minorUnitScale:2,quality:o.quality,receiptId:crypto.randomUUID(),keyId:sourceKeyId};
 return {receipt:r,signature:toHex(await crypto.subtle.sign('Ed25519',sameKey(sourcePrivateKey,'sign'),bytes(receiptArray(r))))};
}
// Verify only on destination server, against its own stored pending challenge
// and configured source key. Never trust public keys supplied by the client.
// Atomic redemption/persistence must consume nonce and receipt ID together;
// this pure function cannot itself enforce replay or consent revocation.
export async function verifyReceipt(envelope,{pendingChallenge,sourcePublicKey,expectedKeyId,now}){
 if(!exact(envelope,['receipt','signature'])||typeof envelope.signature!=='string'||!SIG.test(envelope.signature))return fail();
 live(pendingChallenge,now);const r=envelope.receipt;const payload=receiptArray(r);
 if(r.keyId!==expectedKeyId||r.nonce!==pendingChallenge.nonce||r.binding!==pendingChallenge.binding||r.expiresAt!==pendingChallenge.expiresAt||!matches(r,pendingChallenge)||ms(r.issuedAt)<ms(pendingChallenge.issuedAt)||ms(r.issuedAt)>ms(now)||ms(r.observedAt)<ms(pendingChallenge.issuedAt))return fail();
 if(!await crypto.subtle.verify('Ed25519',sameKey(sourcePublicKey,'verify'),fromHex(envelope.signature),bytes(payload)))return fail();
 return Object.freeze({receipt:r,receiptSha256:toHex(await crypto.subtle.digest('SHA-256',bytes(payload)))});
}
