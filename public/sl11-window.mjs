// SL11 cross-window transport. No secrets in the URL or messages.
export const sourceOrigins=Object.freeze({battlecruiser:'https://battlecruiser.robvg9.workers.dev',cuevacoin:'https://cuevacoin.robvg9.workers.dev'});
export const labels=Object.freeze({inventory_value:'Valor de inventario',closed_sales_total:'Ventas estimadas por periodo',closed_jornada_sales:'Ventas estimadas por jornada',payable_contact_total:'Deuda pendiente por contacto'});
export const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(x);
export const destinationOrigin=x=>typeof x==='string'&&/^https:\/\/[a-z0-9-]+-simplelife-inbox-p2-preview\.robvg9\.workers\.dev$/.test(x);
export const sourceFor=m=>m==='payable_contact_total'?'cuevacoin':Object.hasOwn(labels,m)?'battlecruiser':null;
const exact=(o,k)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===k.length&&k.every(x=>Object.hasOwn(o,x));
const day=x=>typeof x==='string'&&/^\d{4}-\d\d-\d\d$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(Date.parse(x)).toISOString().slice(0,10)===x;
export function validRequest(x){
 return exact(x,['flow','destination','source','metric','unit'])&&uuid(x.flow)&&destinationOrigin(x.destination)&&sourceFor(x.metric)===x.source&&Object.hasOwn(sourceOrigins,x.source)&&['CUP','USD','EUR'].includes(x.unit)&&(x.source==='cuevacoin'||x.unit==='CUP');
}
export function validSelection(req,x){
 if(!validRequest(req)||!exact(x,['scope','from','to'])||!day(x.from)||!day(x.to)||x.from>x.to||Date.parse(x.to)-Date.parse(x.from)>366*86400000)return false;
 const s=x.scope;
 if(req.source==='cuevacoin')return exact(s,['contactId'])&&uuid(s.contactId)&&x.from===x.to;
 if(req.metric==='closed_jornada_sales')return exact(s,['warehouseId','jornadaId'])&&uuid(s.warehouseId)&&uuid(s.jornadaId);
 return exact(s,['warehouseId'])&&uuid(s.warehouseId)&&(req.metric!=='inventory_value'||x.from===x.to);
}
export function sameScope(a,b){return !!a&&!!b&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>a[k]===b[k]);}
export function matchesChallenge(req,selection,c){return validSelection(req,selection)&&c?.audience==='simplelife-dev'&&c.source===req.source&&c.metric===req.metric&&c.unit===req.unit&&sameScope(c.scope,selection.scope)&&c.period?.from===selection.from&&c.period?.to===selection.to;}
export function pack(req,type,payload=null){return {protocol:'sl11-window-v1',flow:req.flow,type,payload};}
export function receive(event,peer,origin,req,type){const d=event.data;return !!peer&&event.source===peer&&event.origin===origin&&exact(d,['protocol','flow','type','payload'])&&d.protocol==='sl11-window-v1'&&d.flow===req.flow&&d.type===type;}
export function popupUrl(req){if(!validRequest(req))throw Error('invalid_connection');return sourceOrigins[req.source]+'/sl11-consent.html#'+new URLSearchParams(req).toString();}
export function parsePopup(hash,source){try{const p=new URLSearchParams(hash.slice(1)),r=Object.fromEntries(p);return p.size===5&&r.source===source&&validRequest(r)?r:null;}catch{return null;}}
