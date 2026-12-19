const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs");
const {JSDOM}=require("jsdom");
const ui=fs.readFileSync("public/js/bc7-jornada-ui.js","utf8");
test("Mantecado can be found by name in worker composers, including with no stock estimate",()=>{
  const source=ui.slice(ui.indexOf("function attachProductSuggestions("),ui.indexOf("function prepareStepRecords("));
  const products=["Mantecado Gil","Mantecado Iskener","Mantecados estrella","Agua"].map((nombre,i)=>({nombre,producto_id:"p"+i}));
  // Bajas uses the shared product picker; this helper owns only the other Jornada composers.
  for(const field of ["reinvestment-product","expense-concept"]){
    const isExpense=field==="expense-concept";
    const control=isExpense?"<input data-bc7-expense-concept>":'<select data-bc7-'+field+'>'+products.map(p=>'<option value="'+p.producto_id+'">'+p.nombre+'</option>').join("")+'</select>';
    const dom=new JSDOM("<form><label>"+control+"</label></form>");
    const {document,Event}=dom.window;
    const attach=new Function("document","Event","state","arr",source+";return attachProductSuggestions")(document,Event,{detail:{productos_ajuste:products}},x=>x);
    const form=document.querySelector("form");attach(form);attach(form);
    const input=form.querySelector("input");input.value="mantecado";input.dispatchEvent(new Event("input"));
    const buttons=form.querySelectorAll("button");
    assert.equal(buttons.length,3);buttons[1].click();
    assert.equal(isExpense?input.value:form.querySelector("select").value,isExpense?"Mantecado Iskener":"p1");
    dom.window.close();
  }
});
test("worker history renders the saved account before a slow refresh",async()=>{
 const source=ui.slice(ui.indexOf("async function loadWorkerPersonalJornadas("),ui.indexOf("async function refreshTransferReceiptNotices("));
 let resolve;
 const request=new Promise(r=>{resolve=r;});
 const state={personalRows:[],personalRequestVersion:0};
 const load=new Function("state","currentUser","roleOf","renderWorkerDashboard","rpc","arr","window","authenticatedContextReady","readJornadaSnapshot","boundedWorkspaceRead","offlineReadAvailable",source+";return loadWorkerPersonalJornadas")(state,()=>({id:"worker"}),()=>"dependienta",()=>{},()=>request,x=>x,{bcOfflineReadRpcSnapshot:true},()=>true,async()=>({data:[{responsable_id:"worker",sesion_id:"saved"}]}),x=>x,()=>false);
 const pending=load(false);await new Promise(r=>setImmediate(r));
 assert.equal(state.personalRows[0].sesion_id,"saved");
 resolve([{responsable_id:"worker",sesion_id:"updated"}]);await pending;
 assert.equal(state.personalRows[0].sesion_id,"updated");
});
