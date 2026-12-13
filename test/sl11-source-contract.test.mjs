import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createConsentController} from '../dev/sl11/source-consent-ui.mjs';
import {createSourceHandler} from '../dev/sl11/receipt-handlers.mjs';
import {signChallenge} from '../dev/sl11/receipt-protocol.mjs';
const source='battlecruiser',origin='https://source.example.invalid',actor='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',resource='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const now='2026-12-12T10:00:00.000Z';
const challenge={v:1,audience:'simplelife-dev',nonce:'a'.repeat(64),binding:'b'.repeat(64),source,metric:source==='battlecruiser'?'inventory_value':'payable_contact_total',scope:source==='battlecruiser'?{warehouseId:resource}:{contactId:resource},unit:'CUP',period:{from:'2026-12-12',to:'2026-12-12'},issuedAt:now,expiresAt:'2026-12-12T10:05:00.000Z'};
test('source page is source-origin only, no login fields or cross-project credential transport',()=>{
 const h=readFileSync('public/sl11-consent.html','utf8'),j=readFileSync('public/sl11-consent.mjs','utf8');
 assert.match(h,/No introduzcas contraseñas/);assert.match(h,/Autorizar lectura/);assert.doesNotMatch(h,/textarea/);assert.doesNotMatch(h,/type=["']password/);
 assert.match(j,/location\.origin!==origin/);assert.match(j,/auth\.getUser\(/);assert.match(j,/await verified\(\)!==owner/);assert.match(j,/matchesChallenge/);assert.match(j,/functions\.invoke\('sl11-source-metrics'/);
 assert.doesNotMatch(j,/localStorage|service_role|access_token|fetch\(/);
 assert.equal(readFileSync('public/sl11-consent-controller.mjs','utf8'),readFileSync('dev/sl11/source-consent-ui.mjs','utf8'));
});
test('signed source inspect, explicit consent, owner-bound read and invalid signature rejection',async()=>{
 const dest=await crypto.subtle.generateKey('Ed25519',false,['sign','verify']),src=await crypto.subtle.generateKey('Ed25519',false,['sign','verify']);
 const envelope=await signChallenge(challenge,dest.privateKey);let reads=0;
 const opts={source,origin,enabled:true,authenticate:async()=>({id:actor,rpc:async(name,args)=>{reads++;assert.equal(name,'list_obligations');assert.equal(args.p_contact_id,resource);return {data:[{obligation_id:actor,contact_id:resource,currency:'CUP',direction:'payable',remaining_minor:'123'}]}}}),authorize:async(u,c)=>u.id===actor&&(c.scope.contactId||c.scope.warehouseId)===resource,inventorySnapshot:async()=>{reads++;return {ordinary:[{producto_id:actor,cantidad:1,costo_promedio:8,valor_inventario:8}],mixed:[],complete:true}},keys:{destinationPublicKey:dest.publicKey,sourcePrivateKey:src.privateKey,sourceKeyId:'fixture-v1'},clock:()=>now};
 const post=(h,b,o=origin)=>h(new Request(origin,{method:'POST',headers:{origin:o,'content-type':'application/json'},body:JSON.stringify(b)}));
 const h=createSourceHandler(opts);assert.equal((await post(h,{action:'inspect',envelope},'https://other.invalid')).status,403);
 assert.equal((await post(createSourceHandler({...opts,authenticate:async()=>null}),{action:'inspect',envelope})).status,403);
 const control=createConsentController({source,clock:()=>Date.parse(now),invoke:async b=>{const r=await post(h,b);if(!r.ok)throw Error('denied');return r.json()}});
 await assert.rejects(control.approve(true));const preview=await control.inspect(JSON.stringify(envelope));assert.equal(preview.unit,'CUP');assert.equal(reads,0);
 await assert.rejects(control.approve(false));assert.equal(reads,0);
 const receipt=JSON.parse(await control.approve(true));assert.equal(receipt.receipt.valueMinor,source==='battlecruiser'?'800':'123');assert.equal(reads,1);
 assert.equal((await post(h,{envelope:{...envelope,challenge:{...challenge,unit:'USD'}},approve:true})).status,403);assert.equal(reads,1);
});

test('warehouse list survives slow loading, exposes both names and never auto-authorizes',async t=>{
 class Element extends EventTarget {
  constructor(){super();this.value='';this.options=[];this.children=[];}
  append(...nodes){this.children.push(...nodes)}
  querySelector(){return new Element()}
  replaceChildren(...nodes){this.children=nodes;this.options=[...nodes];this.value=''}
  add(o){this.options.push(o)}
  get selectedOptions(){return this.options.filter(o=>o.value===this.value)}
  set selectedIndex(i){this.value=this.options[i].value}
 }
 const nodes={},by=id=>nodes[id]??=new Element();
 const globals={document:{getElementById:by,createElement:()=>new Element(),createTextNode:x=>x},
  Option:class{constructor(text,value){this.textContent=text;this.value=value}},
  location:{origin:'https://battlecruiser.robvg9.workers.dev',hash:'#'+new URLSearchParams({flow:actor,source,metric:'closed_sales_total',unit:'CUP',destination:'https://fixture-simplelife-inbox-p2-preview.robvg9.workers.dev'})}};
 let reads=0,sent=0;
 const query={select(){return this},eq(){return this},order(){return this},async limit(){
  reads++;assert.equal(by('resources').disabled,true);assert.equal(by('from').disabled,true);
  by('from').dispatchEvent(new Event('change'));
  return {data:[{id:actor,nombre:'A'},{id:resource,nombre:'B'}]};
 }};
 globals.window={opener:{postMessage(){sent++}},addEventListener(){},supabase:{createClient:()=>({
  auth:{getUser:async()=>({data:{user:{id:actor}}}),onAuthStateChange(){}},from:()=>query
 })}};
 for(const [k,v] of Object.entries(globals)){const old=Object.getOwnPropertyDescriptor(globalThis,k);Object.defineProperty(globalThis,k,{configurable:true,value:v});t.after(()=>{if(old)Object.defineProperty(globalThis,k,old);else delete globalThis[k]})}
 await import('../public/sl11-consent.mjs?warehouse-test');
 assert.equal(reads,1);assert.equal(by('warehouse-list').hidden,false);
 const labels=by('warehouse-list').children.slice(1);
 assert.deepEqual(labels.map(l=>l.children[1]),['A','B']);
 assert.equal(by('authorize').disabled,true);
 const radio=labels[1].children[0];radio.checked=true;radio.dispatchEvent(new Event('change'));
 assert.equal(by('resources').value,resource);assert.equal(by('authorize').disabled,false);
 assert.equal(sent,0);
});
