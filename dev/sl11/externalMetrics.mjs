// SL-11 source-side projections. Never forward raw business rows to SimpleLife.
// These functions are not an authorization boundary; the source must authorize each read.
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURRENCIES=new Set(['CUP','USD','EUR']);
const MAX_MINOR=100000000000000n;
const fail=()=>{throw new Error('external_metric_unavailable');};
const id=value=>typeof value==='string'&&UUID.test(value)?value.toLowerCase():fail();
function day(value){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return fail();
 const ms=Date.parse(value+'T00:00:00Z');
 if(!Number.isFinite(ms)||new Date(ms).toISOString().slice(0,10)!==value)return fail();
 return ms;
}
function amountMinor(value){
 if(typeof value!=='string'||!/^\d{1,15}$/.test(value))return fail();
 const v=BigInt(value);return v<=MAX_MINOR?v:fail();
}
function decimalMinor(value){
 if(typeof value!=='string'&&typeof value!=='number')return fail();
 const text=String(value),m=/^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(text);
 if(!m)return fail();
 return amountMinor(String(BigInt(m[1])*100n+BigInt((m[2]||'').padEnd(2,'0'))));
}
const currency=value=>CURRENCIES.has(value)?value:fail();
const nonnegativeCount=value=>Number.isSafeInteger(value)&&value>=0?value:fail();
const checkedSum=values=>amountMinor(String(values.reduce((a,b)=>a+b,0n)));
function time(value){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value))return fail();
 day(value.slice(0,10));const ms=Date.parse(value);return Number.isFinite(ms)?ms:fail();
}
function uniqueRows(rows,key){
 if(!Array.isArray(rows))return fail();
 const seen=new Set();
 for(const row of rows){const k=key(row);if(seen.has(k))return fail();seen.add(k);}
 return rows;
}
function result(source,metric,scope,unit,period,observedAt,value,quality){
 time(observedAt);
 return Object.freeze({source,metric,scope:Object.freeze(scope),unit,minorUnitScale:2,period:Object.freeze(period),observedAt,valueMinor:String(value),quality});
}
// BC report uses frozen liquidation estimates, not a cash-receipt ledger.
// Reject partial coverage, duplicated jornadas, mismatched total and missing rows.
export function closedSales(report,{warehouseId,from,to,observedAt,sourceCurrency,jornadaId}){
 const warehouse=id(warehouseId),start=day(from),end=day(to);
 if(end<start||end-start>366*86400000||end>day(observedAt.slice(0,10)))return fail();
 const closed=nonnegativeCount(report?.jornadas_cerradas),usable=nonnegativeCount(report?.jornadas_con_datos),missing=nonnegativeCount(report?.jornadas_sin_datos);
 if(closed!==usable+missing||missing!==0||closed===0)return fail();
 const rows=uniqueRows(report.jornadas,r=>id(r?.id));
 if(rows.length!==closed)return fail();
 for(const r of rows){const date=day(r.fecha);if(date<start||date>end)return fail();}
 const sum=checkedSum(rows.map(r=>decimalMinor(r.total)));
 if(sum!==decimalMinor(report.ingresos))return fail();
 let value=sum,scope={warehouseId:warehouse},period={from,to};
 if(jornadaId!==undefined){
  const selected=id(jornadaId),row=rows.find(r=>id(r.id)===selected);
  if(!row)return fail();
  value=decimalMinor(row.total);scope={warehouseId:warehouse,jornadaId:selected};
  period={from:row.fecha_inicio||row.fecha,to:row.fecha};
  if(day(period.from)>day(period.to))return fail();
 }
 return result('battlecruiser',jornadaId===undefined?'closed_sales_total':'closed_jornada_sales',scope,currency(sourceCurrency),period,observedAt,value,'source_reported_estimate');
}
// Source inventory RPCs are queried for ONE warehouse. Mixed parent totals
// already contain their children. Never sum both. No cached/partial catalogue.
export function inventoryValue(ordinary,mixed,{warehouseId,observedAt,sourceCurrency,complete}){
 const warehouse=id(warehouseId);
 if(complete!==true||!Array.isArray(ordinary)||!Array.isArray(mixed)||ordinary.length>=1000||mixed.length>=1000)return fail();
 const parents=new Set(),variants=new Set();
 uniqueRows(mixed,r=>id(r?.producto_id));
 for(const row of mixed){
  let unallocatedSeen=false;
  const parent=id(row.producto_id);
  if(variants.has(parent))return fail();
  parents.add(parent);
  if(!Array.isArray(row.variantes))return fail();
  for(const child of row.variantes){
   // The canonical BC projection may include one undistributed parent opening row.
   // Its value is already part of the parent aggregate; never add it separately.
   if(child?.producto_id===null){
    if(unallocatedSeen||child.nombre!=='Inventario inicial sin distribuir')return fail();
    unallocatedSeen=true;continue;
   }
   const key=id(child?.producto_id);
   if(key===parent||variants.has(key)||parents.has(key))return fail();
   variants.add(key);
  }
 }
 uniqueRows(ordinary,r=>id(r?.producto_id));
 if(ordinary.length+mixed.length===0)return fail(); // absence is not verified zero
 const canonical=ordinary.filter(r=>!parents.has(id(r.producto_id))&&!variants.has(id(r.producto_id))).concat(mixed);
 const total=checkedSum(canonical.map(r=>{
  if(typeof r.cantidad!=='number'&&typeof r.cantidad!=='string')return fail();
  const quantity=Number(r.cantidad);
  if(String(r.cantidad).trim()===''||!Number.isFinite(quantity)||quantity<0)return fail();
  // For positive stock an absent cost is not a zero-valued observation.
  if(quantity>0&&(r.costo_promedio==null||Number(r.costo_promedio)<=0||!Number.isFinite(Number(r.costo_promedio))))return fail();
  return decimalMinor(r.valor_inventario);
 }));
 const date=observedAt.slice(0,10);day(date);
 return result('battlecruiser','inventory_value',{warehouseId:warehouse},currency(sourceCurrency),{from:date,to:date},observedAt,total,'source_reported');
}
// FORTUNA list_obligations confirms the contact exists in the caller's book,
// but returns only open obligations. The empty list is a zero aggregate for
// that exact contact/currency/direction, NOT proof of a particular debt paid.
export function payableByContact(rows,{contactId,unit,observedAt,contactAuthorized}){
 const contact=id(contactId),money=currency(unit);
 if(contactAuthorized!==true||!Array.isArray(rows)||rows.length>=1000)return fail();
 uniqueRows(rows,r=>id(r?.obligation_id));
 const total=checkedSum(rows.map(r=>{
  if(id(r.contact_id)!==contact||r.currency!==money||r.direction!=='payable')return fail();
  const remaining=amountMinor(r.remaining_minor);
  if(remaining===0n)return fail();
  return remaining;
 }));
 const date=observedAt.slice(0,10);day(date);
 return result('cuevacoin','payable_contact_total',{contactId:contact},money,{from:date,to:date},observedAt,total,'source_reported');
}
// A receipt must be authenticated and bound to a goal by a separate server
// gate before this comparison is used. Matching a number alone proves nothing.
export function compareConnectedMetric(observation,criterion,{now,maxAgeMs,sourceReceiptVerified}){
 if(sourceReceiptVerified!==true||observation?.quality!=='source_reported')return 'unproven';
 try{
  if(!Number.isSafeInteger(maxAgeMs)||maxAgeMs<=0||maxAgeMs>86400000)return 'unproven';
  if(time(now)<time(observation.observedAt)||time(now)-time(observation.observedAt)>maxAgeMs)return 'unproven';
  if(observation.unit!==criterion.unit||observation.minorUnitScale!==2||criterion.minorUnitScale!==2||observation.source!==criterion.source||observation.metric!==criterion.metric)return 'unproven';
  const same=(a,b)=>a&&b&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.hasOwn(b,k)&&a[k]===b[k]);
  if(!same(observation.scope,criterion.scope)||!same(observation.period,criterion.period))return 'unproven';
  const value=amountMinor(observation.valueMinor),target=amountMinor(criterion.targetMinor);
  if(criterion.comparison==='gte')return value>=target?'satisfied':'unproven';
  if(criterion.comparison==='lte')return value<=target?'satisfied':'unproven';
 }catch{}
 return 'unproven';
}
