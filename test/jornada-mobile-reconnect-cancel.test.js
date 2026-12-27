"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),path=require("node:path");
const ui=fs.readFileSync(path.join(__dirname,"../public/js/bc7-jornada-ui.js"),"utf8");
const css=fs.readFileSync(path.join(__dirname,"../public/bc7-jornada-inventory-mobile.css"),"utf8");
test("workspace gives live RPC reads a real mobile-network timeout even when the probe is stale",()=>{
 assert.match(ui,/boundedWorkspaceRead\(read\(true\),Math\.max\(14000,Number\(window\.BC_NETWORK_TIMEOUT_MS\|\|12000\)\+2000\)\)/);
 assert.doesNotMatch(ui,/boundedWorkspaceRead\(read\(true\),offlineReadAvailable\(\)\?1200:5000\)/);
 assert.match(ui,/No se pudo actualizar la jornada\. Se conserva la última vista disponible/);
 assert.match(ui,/bc:backend-reconnected/);
});
test("workspace prefers live status even when the local connectivity probe is stale",()=>{
 const start=ui.indexOf("function boundedWorkspaceRead"),end=ui.indexOf("async function openWorkspace",start);
 const state={workspaceOperationPrefetch:null},currentUser=()=>null;
 const factory=new Function("rpc","offlineReadAvailable","esErrorDeRed","state","quickPortal","currentUser","readJornadaSnapshot","window",ui.slice(start,end)+";return readWorkspacePair");
 const calls=[];const read=factory(async(name,args,options)=>{calls.push(options.requireFresh);return {name}},()=>true,()=>true,state,null,currentUser,async()=>null,{BC_NETWORK_TIMEOUT_MS:12000});
 return read("session").then(result=>{assert.equal(result.local,false);assert.deepEqual(calls,[true,true]);});
});
test("offline fallback cannot authorize an opening, and start checks server before writing",()=>{
 const start=ui.indexOf("async function startSession(btn)"),end=ui.indexOf("async function saveCashDeclaration",start),body=ui.slice(start,end);
 assert.ok(body.indexOf("const before=await rpc('bc7_obtener_inventario_jornada'")<body.indexOf("await rpc('bc5_iniciar_jornada'"));
 assert.match(body,/if\(beforeState==='EN_CURSO'\)\{[\s\S]*?return;/);
 assert.match(body,/const d=await rpc\('bc7_obtener_inventario_jornada',\{p_turno_sesion_id:sessionId\},\{requireFresh:true\}\)/);
 assert.match(ui,/if\(detail.workspaceLocal&&\['PENDIENTE','PROGRAMADA'\].includes\(status\)\)/);
});
test("cash editor always stacks header, fields, and full-width save",()=>{
 assert.match(css,/\.bc7-cash-day-editable\{[\s\S]*?grid-template-columns:minmax\(0,1fr\)!important/);
 assert.match(css,/\.bc7-cash-day-actions \.bc7-btn\{[\s\S]*?width:100%!important/);
 assert.match(css,/@media\(max-width:480px\)\{[\s\S]*?grid-template-columns:minmax\(0,1fr\)!important/);
});
test("header X cancels a new record without a redundant confirmation, preserves uncertain writes",()=>{
 const start=ui.indexOf("function prepareStepRecords"),end=ui.indexOf("async function toggleChecklistBlock",start),body=ui.slice(start,end);
 assert.match(body,/if\(checklistModalContext\?\.composerModal&&!checklistModalContext\.composerModal\.hidden\)\{checklistModalContext.cancelComposer\?\.\(\);return;\}/);
 assert.match(body,/ref\?\.value&&form.dataset.bc7AttemptSent==='1'/);
 assert.doesNotMatch(body,/confirm\('¿Descartar los datos todavía no guardados\?'/);
});

test("physical receipt flag is read from the top-level RPC response, not only the nested session",()=>{
  assert.match(ui,/recepcionPendiente=detail\.recepcion_fisica_pendiente===true\|\|s\.recepcion_fisica_pendiente===true/);
  assert.match(ui,/const recepcionPendiente=detail\.recepcion_fisica_pendiente===true\|\|session\.recepcion_fisica_pendiente===true/);
  assert.match(ui,/state\.detail\?\.recepcion_fisica_pendiente===true/);
});


test("an uncertain start is re-read automatically after backend reconnect without replaying the write",()=>{
 assert.match(ui,/state\.workspaceStartVerificationSessionId=String\(sessionId\|\|''\)/);
 assert.match(ui,/pendingStartVerification=String\(state\.workspaceStartVerificationSessionId\|\|''\)===sessionId/);
 assert.match(ui,/Apertura comprobada al recuperar la conexión/);
 assert.match(ui,/La conexión volvió, pero el servidor mantiene la jornada/);
});
