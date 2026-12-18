"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");

const MODULE_PATH = path.join(__dirname, "..", "public", "js", "bc7-visual-intelligent-planner.js");
const MODULE = fs.readFileSync(MODULE_PATH, "utf8");
const APP = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
const SW = fs.readFileSync(path.join(__dirname, "..", "public", "service-worker.js"), "utf8");

const DAYS = ["2099-01-05","2099-01-06","2099-01-07","2099-01-08","2099-01-09","2099-01-10"];

function enableTouchLayout(window) {
  const doc=window.document;
  const layout=doc.createElement("div");layout.className="bc7-visual-calendar-layout";
  const main=doc.createElement("section");main.className="bc7-visual-calendar-main";
  const toggle=doc.createElement("button");toggle.type="button";toggle.setAttribute("data-bc7-vp-tools-toggle","");
  const hint=doc.createElement("p");hint.id="bc7-vp-placement-hint";hint.hidden=true;
  main.append(toggle,hint,doc.getElementById("bc7-month-board"));
  const side=doc.createElement("aside");side.id="bc7-visual-calendar-side";side.className="bc7-visual-calendar-side";
  const sideHeader=doc.createElement("div");sideHeader.className="bc7-visual-calendar-side-title bc7-visual-calendar-side-heading";
  sideHeader.innerHTML="<div><span>HERRAMIENTAS</span><h3>Planificador visual</h3></div>";
  const inspectorHeading=doc.createElement("div");inspectorHeading.className="bc7-visual-calendar-side-title";
  inspectorHeading.innerHTML="<span>INSPECTOR</span><h3>Jornada seleccionada</h3>";
  const detail=doc.createElement("section");detail.id="bc7-calendar-detail";
  const backdrop=doc.createElement("button");backdrop.type="button";backdrop.hidden=true;backdrop.setAttribute("data-bc7-vp-tools-close","");
  const legend=doc.createElement("div");legend.className="bc7-visual-calendar-legend";
  const actions=doc.createElement("button");actions.type="button";actions.className="bc7-visual-calendar-create";actions.textContent="Programar jornada";
  side.append(sideHeader,doc.getElementById("bc7-visual-tools"),doc.getElementById("bc7-visual-draft-panel"),inspectorHeading,detail,doc.getElementById("bc7-visual-activity"),doc.getElementById("bc7-visual-history-panel"),legend,actions);
  layout.append(main,backdrop,side);doc.body.append(layout);
  window.dispatchEvent(new window.Event("bc7:visual-calendar-updated"));
  return layout;
}
function setup(t, overrides = {}) {
  const dom = new JSDOM(
    "<!doctype html><html><head></head><body>" +
      '<div id="bc7-visual-tools"></div>' +
      '<section id="bc7-visual-draft-panel" hidden></section>' +
      '<section id="bc7-visual-activity"></section>' +
      '<section id="bc7-visual-history-panel"></section>' +
      '<div id="bc7-month-board" role="grid">' +
        DAYS.map(date =>
          '<div class="bc7-month-day" data-date="' + date + '"><div class="bc7-month-day-events"></div></div>'
        ).join("") +
      "</div>" +
    "</body></html>",
    { url: "https://battlecruiser-visual-planner.test/", runScripts: "outside-only", pretendToBeVisual: true }
  );
  const { window } = dom;
  Object.defineProperty(window.navigator, "onLine", { configurable: true, value: overrides.online !== false });
  window.confirm = () => true;
  window.alert = () => {};
  window.matchMedia = () => ({ matches: overrides.touch === true });

  const calls = { preview: [], create: [], movements: [], open: [] };
  const runtimeErrors = [];
  window.addEventListener("error", event => runtimeErrors.push(String(event.message||"window error")));
  const model = {
    admin: overrides.admin !== false,
    profileAdmin: overrides.profileAdmin === true,
    online: overrides.online !== false,
    month: "2099-01",
    selectedDate: "2099-01-05",
    warehouseId: "warehouse-1",
    warehouses: [{ id: "warehouse-1", name: "La Cueva" }],
    staff: [
      { id: "staff-1", name: "Adriana" },
      { id: "staff-2", name: "Sheyla" }
    ],
    rows: [],
    selectedRows: []
  };
  if (overrides.model) Object.assign(model, overrides.model);

  const bridge = {
    getSnapshot: () => model,
    selectDate(date) {
      model.selectedDate = date;
      model.selectedRows = model.rows.filter(row => row.fecha === date);
    },
    previewDraft: async payload => {
      calls.preview.push(payload);
      if (overrides.preview) return overrides.preview;
      return {
        valid: true,
        conflicts: [],
        note: "Conflictos visibles revisados; la validación definitiva ocurre en el servidor."
      };
    },
    createDraft: async payload => {
      calls.create.push(payload);
      return overrides.createResult || { ok: true, message: "Programación creada." };
    },
    loadMovements: async sessionId => {
      calls.movements.push(sessionId);
      return overrides.movements || [];
    },
    openSessionMovements: async sessionId => {
      calls.open.push(sessionId);
      return true;
    }
  };
  window.__BC7_JORNADA__ = { visualPlanner: bridge };
  window.eval(MODULE);

  t.after(() => window.close());
  return { window, model, calls, bridge, runtimeErrors };
}

function startDrag(window, target) {
  const event = new window.Event("dragstart", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      effectAllowed: "",
      dropEffect: "",
      values: {},
      setData(key, value) { this.values[key] = value; },
      getData(key) { return this.values[key] || ""; }
    }
  });
  target.dispatchEvent(event);
  return event;
}
function dragOver(window, target) {
  const event = new window.Event("dragover", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { dropEffect: "" } });
  target.dispatchEvent(event);
  return event;
}
function drop(window, target) {
  const event = new window.Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { dropEffect: "" } });
  target.dispatchEvent(event);
  return event;
}
function draftSegments(window) {
  return Array.from(window.document.querySelectorAll("[data-bc7-vp-draft-segment]"));
}
async function waitFor(predicate, timeoutMs = 1000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (predicate()) return true;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  return !!predicate();
}

test("desktop palette creates an ephemeral two-day draft, dims its source and cleans drag state", (t) => {
  const { window, calls, runtimeErrors } = setup(t);
  const tool = window.document.querySelector('[data-bc7-vp-tool="new"]');
  assert.ok(tool, "ADMIN should see the New Jornada amulet");
  startDrag(window, tool);
  assert.equal(tool.classList.contains("bc7-vp-drag-source"), true,
    "the source amulet should dim while the gesture is active");
  drop(window, window.document.querySelector('[data-date="2099-01-05"]'));

  assert.equal(window.document.getElementById("bc7-visual-draft-panel").hidden, false);
  assert.equal(draftSegments(window).length, 2);
  assert.equal(draftSegments(window)[0].getAttribute("aria-label").includes("Borrador"), true);
  assert.ok(draftSegments(window)[0].classList.contains("is-period-start"));
  assert.ok(draftSegments(window)[1].classList.contains("is-period-end"));
  assert.equal(draftSegments(window)[1].querySelector(".bc7-vp-draft-label").textContent,"",
    "one Jornada label spans the period instead of D2/D3 daily labels");
  assert.equal(window.document.querySelector("[data-bc7-vp-responsible]"),null,"the planner must not ask for an assignee per day");
  assert.equal(window.document.querySelector("[data-bc7-vp-toggle-rest]"),null,"no Jornada date can be changed into a rest day");
  assert.doesNotMatch(window.document.getElementById("bc7-visual-draft-panel").textContent,/descanso|laborable/i);
  assert.equal(tool.classList.contains("bc7-vp-drag-source"), false,
    "dropping the amulet must restore its original appearance");
  assert.deepEqual(runtimeErrors, [], "drop must not raise a runtime error while clearing drag state");
  assert.equal(calls.preview.length, 0, "dragging only creates a local draft");
  assert.equal(calls.create.length, 0, "dragging never writes a Jornada");
});

test("dragging over an unchanged calendar cell reuses the ghost instead of rebuilding the DOM", (t) => {
  const {window}=setup(t);
  const tool=window.document.querySelector('[data-bc7-vp-tool="new"]');
  const target=window.document.querySelector('[data-date="2099-01-05"]');
  startDrag(window,tool);
  dragOver(window,target);
  const ghost=window.document.querySelector("[data-bc7-vp-ghost]");
  assert.ok(ghost,"the first hover must render a preview");
  dragOver(window,target);
  assert.strictEqual(window.document.querySelector("[data-bc7-vp-ghost]"),ghost,
    "repeated dragover events over the same date must not replace preview nodes");
});

test("resize grips are independent draggable targets and compact desktop layouts stack the inspector", (t) => {
  const {window}=setup(t);
  const tool=window.document.querySelector('[data-bc7-vp-tool="new"]');
  startDrag(window,tool);
  drop(window,window.document.querySelector('[data-date="2099-01-05"]'));
  const first=draftSegments(window)[0];
  const last=draftSegments(window).at(-1);
  const start=first.querySelector('[data-bc7-vp-resize="start"]');
  const end=last.querySelector('[data-bc7-vp-resize="end"]');
  const move=first.querySelector('[data-bc7-vp-draft-move]');
  assert.equal(first.draggable,false,"the parent segment must not swallow drags from its edge controls");
  assert.equal(start.draggable,true);
  assert.equal(end.draggable,true);
  assert.equal(move.draggable,true);
  const css=window.document.getElementById("bc7-visual-planner-style").textContent;
  assert.match(css,/flex:0 0 40px/,"resize targets must be easy to grab on a laptop trackpad");
  assert.match(css,/@media\(max-width:1440px\)/,"small laptop widths must stack the inspector below the calendar");
});

test("Android selects the new-Jornada amulet, taps a date, assigns its responsible, and closes the drawer", (t) => {
  const {window,calls}=setup(t,{touch:true});
  const layout=enableTouchLayout(window);
  const tool=window.document.querySelector('[data-bc7-vp-tool="new"]');
  tool.click();
  assert.equal(draftSegments(window).length,0,"choosing the amulet only arms placement; it does not guess a date");
  assert.equal(window.document.getElementById("bc7-vp-placement-hint").hidden,false);
  assert.equal(layout.classList.contains("is-tools-open"),false,"the amulet drawer closes so the calendar can be tapped");
  window.document.querySelector('[data-date="2099-01-07"]').click();
  assert.equal(draftSegments(window).length,2,"the selected date anchors the local two-day draft");
  assert.equal(draftSegments(window)[0].closest("[data-date]").dataset.date,"2099-01-07");
  assert.equal(layout.classList.contains("is-tools-open"),true,"the responsible drawer reopens after date selection");
  window.document.querySelector('[data-bc7-vp-staff="staff-2"]').click();
  assert.equal(window.document.querySelector("[data-bc7-vp-period-responsible]").value,"staff-2");
  assert.equal(layout.classList.contains("is-tools-open"),false,"assigning the responsible closes the drawer again");
  assert.equal(calls.preview.length,0,"tap assignment does not send a server preflight");
  assert.equal(calls.create.length,0,"tap assignment never creates a real Jornada");
});

test("touch-first range controls move the complete draft without changing its duration or writing", (t) => {
  const {window,calls}=setup(t);
  window.document.querySelector('[data-bc7-vp-tool="new"]').click();
  const before=draftSegments(window).map(node=>node.closest("[data-date]").dataset.date);
  assert.deepEqual(before,["2099-01-05","2099-01-06"]);
  window.document.querySelector('[data-bc7-vp-shift="1"]').click();
  const after=draftSegments(window).map(node=>node.closest("[data-date]").dataset.date);
  assert.deepEqual(after,["2099-01-06","2099-01-07"]);
  assert.equal(calls.preview.length,0);
  assert.equal(calls.create.length,0);
});

test("Android amulet tools use a right slide-out drawer and preserve the calendar as the work surface",()=>{
  assert.ok(MODULE.includes("#tab-jornada .bc7-visual-calendar-side{position:fixed!important"));
  assert.ok(MODULE.includes("transform:translateX(106%)!important"));
  assert.ok(MODULE.includes(".bc7-visual-calendar-layout.is-tools-open .bc7-visual-calendar-side{transform:translateX(0)!important"));
  assert.ok(MODULE.includes("grid-template-columns:42px minmax(0,1fr) 42px!important"));
  assert.ok(MODULE.includes("grid-template-rows:42px auto 38px 42px!important"));
  assert.ok(MODULE.includes(".bc7-visual-tools-backdrop{position:fixed!important"));
});

test("touch drawer does not move keyboard focus to Nueva jornada", async (t) => {
  const {window}=setup(t,{touch:true});
  const layout=enableTouchLayout(window);
  const toggle=layout.querySelector("[data-bc7-vp-tools-toggle]");
  const first=layout.querySelector('[data-bc7-vp-tool="new"]');
  assert.ok(toggle&&first);
  toggle.click();
  assert.equal(layout.classList.contains("is-tools-open"),true);
  await new Promise(resolve=>window.setTimeout(resolve,120));
  assert.notEqual(window.document.activeElement,first,
    "touch open must not draw a focus ring around the primary tile");
});

test("desktop drawer sends keyboard focus to Nueva jornada", async (t) => {
  const {window}=setup(t,{touch:false});
  const layout=enableTouchLayout(window);
  const toggle=layout.querySelector("[data-bc7-vp-tools-toggle]");
  const first=layout.querySelector('[data-bc7-vp-tool="new"]');
  assert.ok(toggle&&first);
  toggle.click();
  await new Promise(resolve=>window.setTimeout(resolve,120));
  assert.equal(window.document.activeElement,first,
    "desktop users retain direct keyboard focus to the primary action");
});
test("compact touch layout keeps the advanced calendar visible and fits responsible names inside cells", (t) => {
  const {window}=setup(t);
  const css=window.document.getElementById("bc7-visual-planner-style").textContent;
  assert.match(css,/#tab-jornada \.bc7-visual-calendar-modal:not\(\[hidden\]\)\{display:grid!important/,
    "the touch layout must display the opened advanced calendar instead of hiding it");
  assert.match(css,/grid-template-rows:24px repeat\(var\(--bc7-month-week-rows,6\),minmax\(76px,clamp\(76px,9dvh,84px\)\)\)/,
    "mobile weeks reserve enough height for day labels without clipping the final row");
  assert.ok(css.includes("#tab-jornada .bc7-visual-calendar-layout{display:flex!important;position:relative!important;flex-direction:column!important;flex:1 1 auto!important;min-height:0!important;overflow-y:auto!important;overflow-x:hidden!important;overscroll-behavior:contain!important;padding:7px!important}"),
    "the six-week mobile calendar remains vertically scrollable so the final week and day 30 are reachable");
  assert.match(css,/bc7-month-day-events\{display:flex!important;flex-direction:column!important;align-items:stretch!important;justify-content:flex-start!important;gap:3px!important;min-height:0!important;max-height:none!important;overflow:visible!important/,
    "draft labels remain inside the visible day content area rather than being clipped");
  assert.match(css,/grid-template-columns:42px minmax\(0,1fr\) 42px!important;grid-template-rows:42px auto 38px 42px!important/,
    "month controls use a spaced touch-first grid instead of compressing all buttons in one row");
  assert.match(css,/#tab-jornada \.bc7-visual-calendar-main \.bc7-month-date\{[^}]*min-height:16px!important;[^}]*max-height:16px!important;[^}]*flex:0 0 16px!important/,
    "the day number button must remain inside the compact date header");
  assert.match(css,/#tab-jornada \.bc7-visual-calendar-main \.bc7-month-today-tag\{[^}]*font-size:6px!important/,
    "HOY and the daily count must fit narrow seven-column cells");
  assert.match(css,/\.bc7-vp-disclosure\{display:block;flex:0 0 auto;min-height:44px;/,
    "secondary drawer summaries must not flex-shrink below their 44px touch target");
  assert.match(css,/\.bc7-visual-calendar-side\{position:fixed!important;[^}]*overflow-y:auto!important/,
    "the drawer must scroll internally when preserved disclosure headers extend beyond the viewport");
  assert.match(css,/#tab-jornada #bc7-visual-draft-panel\[hidden\]\{display:none!important\}/,
    "an empty local draft host stays hidden instead of leaving a blank bordered slot in the mobile drawer");
  assert.match(css,/font-size:clamp\(7px,2\.2vw,8\.5px\)!important;line-height:1\.05/,
    "responsible labels use the available cell width and can wrap to two lines");
  assert.ok(css.includes(".bc7-month-chip.is-range-middle,#tab-jornada .bc7-visual-calendar-modal:not([hidden]) .bc7-visual-calendar-main .bc7-month-chip.is-range-end{width:100%!important;margin:0!important;border-radius:4px!important"),
    "multi-day pills must stay inside each narrow touch cell rather than overflowing neighboring dates");
  window.document.querySelector('[data-bc7-vp-tool="new"]').click();
  assert.ok(window.document.querySelector('[data-bc7-vp-shift="-1"]'));
  assert.ok(window.document.querySelector('[data-bc7-vp-shift="1"]'));
});

test("touch draft badge stays compact and readable inside its day cell", (t) => {
  const {window}=setup(t,{touch:true});
  window.document.querySelector('[data-bc7-vp-tool="new"]').click();
  window.document.querySelector('[data-date="2099-01-05"]').click();
  const first=window.document.querySelector('[data-bc7-vp-draft-segment="1"]');
  assert.ok(first,"the local draft should render on the selected date");
  assert.equal(first.querySelector(".bc7-vp-draft-label").textContent,"Borrador",
    "Android shows a short badge instead of forcing the assignee name into a narrow cell");
  assert.match(first.getAttribute("aria-label"),/Borrador de una sola jornada/,
    "the full accessible description remains available to screen readers");
  assert.match(first.querySelector(".bc7-vp-draft-label").getAttribute("aria-label"),/Arrastrar para mover toda la jornada/);
});

test("secondary inspector panels are collapsed by default and activity loads only when opened", async (t) => {
  const {window,calls,model}=setup(t);
  model.selectedRows=[{sesion_id:"session-1",trabaja:true,fecha:"2099-01-05"}];
  const layout=enableTouchLayout(window);
  const side=layout.querySelector(".bc7-visual-calendar-side");
  for(const key of ["selected-day","activity","history","legend","extra-actions"]){
    const panel=side.querySelector('details[data-bc7-disclosure="'+key+'"]');
    assert.ok(panel,"secondary panel "+key+" should be discoverable");
    assert.equal(panel.open,false,"secondary panel "+key+" starts collapsed");
  }
  assert.ok(side.querySelector('[data-bc7-disclosure="selected-day"] #bc7-calendar-detail'));
  assert.ok(side.querySelector('[data-bc7-disclosure="history"] #bc7-visual-history-panel'));
  assert.equal(calls.movements.length,0,"collapsed activity does not start an unnecessary data read");
  const activity=side.querySelector('[data-bc7-disclosure="activity"]');
  activity.open=true;
  assert.equal(await waitFor(()=>calls.movements.includes("session-1")),true,
    "opening Activity triggers its read on demand");
});

test("draft advanced fields and server review remain optional while primary actions stay visible", (t) => {
  const {window}=setup(t,{touch:true});
  window.document.querySelector('[data-bc7-vp-tool="new"]').click();
  window.document.querySelector('[data-date="2099-01-05"]').click();
  const draft=window.document.getElementById("bc7-visual-draft-panel");
  const advanced=draft.querySelector("[data-bc7-vp-advanced]");
  const review=draft.querySelector("[data-bc7-vp-review]");
  assert.ok(advanced && review);
  assert.equal(advanced.open,false,"period movement controls and per-day detail stay tucked away");
  assert.equal(review.open,false,"validation explanation stays tucked away unless the owner opens it");
  assert.ok(draft.querySelector("[data-bc7-vp-start]"));
  assert.ok(draft.querySelector("[data-bc7-vp-days]"));
  assert.ok(draft.querySelector("[data-bc7-vp-period-responsible]"));
  assert.ok(draft.querySelector("[data-bc7-vp-preview]"));
  assert.ok(draft.querySelector("[data-bc7-vp-create]"));
});

test("touch grab animation clearly signals that a Jornada is picked up",()=>{
  assert.match(MODULE,/bc7-month-chip\.is-grabbed:after\{content:"MOVER JORNADA"/);
  assert.match(MODULE,/bc7-vp-draft-segment\.is-grabbed/);
});

test("Android long-press animation moves the entire local draft to the day under the finger", async (t) => {
  const {window,calls}=setup(t,{touch:true});enableTouchLayout(window);
  window.document.querySelector('[data-bc7-vp-tool="new"]').click();
  window.document.querySelector('[data-date="2099-01-05"]').click();
  window.document.querySelector('[data-bc7-vp-staff="staff-1"]').click();
  const segment=window.document.querySelector('[data-bc7-vp-draft-segment="1"]');
  function pointer(target,type,values){
    const event=new window.Event(type,{bubbles:true,cancelable:true});
    for(const [key,value] of Object.entries(values))Object.defineProperty(event,key,{value});
    target.dispatchEvent(event);
  }
  pointer(segment,"pointerdown",{pointerId:7,pointerType:"touch",clientX:10,clientY:10});
  await new Promise(resolve=>window.setTimeout(resolve,460));
  assert.equal(segment.classList.contains("is-grabbed"),true,"long-press shows the grabbed animation");
  const target=window.document.querySelector('[data-date="2099-01-08"]');
  window.document.elementFromPoint=()=>target;
  pointer(target,"pointermove",{pointerId:7,pointerType:"touch",clientX:180,clientY:120});
  pointer(target,"pointerup",{pointerId:7,pointerType:"touch",clientX:180,clientY:120});
  assert.deepEqual(draftSegments(window).map(node=>node.closest("[data-date]").dataset.date),["2099-01-08","2099-01-09"]);
  assert.equal(calls.preview.length,0,"moving a local draft never invokes the server");
  assert.equal(calls.create.length,0,"moving a local draft never creates a real Jornada");
});
test("draft end handle resizes the range live without a server write", (t) => {
  const { window, calls } = setup(t);
  const tool = window.document.querySelector('[data-bc7-vp-tool="new"]');
  startDrag(window, tool);
  drop(window, window.document.querySelector('[data-date="2099-01-05"]'));
  const last = draftSegments(window).at(-1);
  const handle = last.querySelector('[data-bc7-vp-resize="end"]');
  assert.ok(handle, "the final segment exposes a resize handle");
  assert.equal(last.draggable,false,"the parent segment cannot capture the edge gesture");
  assert.equal(handle.draggable,true);
  startDrag(window, handle);
  dragOver(window, window.document.querySelector('[data-date="2099-01-08"]'));
  assert.ok(window.document.querySelector('[data-bc7-vp-ghost]'), "a ghost range is drawn during the gesture");
  drop(window, window.document.querySelector('[data-date="2099-01-08"]'));
  assert.equal(draftSegments(window).length, 4);
  assert.equal(calls.create.length, 0);
  assert.equal(calls.preview.length, 0);
});

test("draft start handle resizes the beginning while preserving the final date", (t) => {
  const { window, calls } = setup(t);
  const tool = window.document.querySelector('[data-bc7-vp-tool="new"]');
  startDrag(window, tool);
  drop(window, window.document.querySelector('[data-date="2099-01-05"]'));
  const lastHandle = draftSegments(window).at(-1).querySelector('[data-bc7-vp-resize="end"]');
  startDrag(window, lastHandle);
  drop(window, window.document.querySelector('[data-date="2099-01-07"]'));
  const staffAmulet = window.document.querySelector('[data-bc7-vp-staff="staff-2"]');
  const secondDayCell = window.document.querySelector('[data-date="2099-01-06"]');
  startDrag(window, staffAmulet);
  dragOver(window, secondDayCell);
  drop(window, secondDayCell);
  const assignedPeriod = window.document.querySelector('[data-bc7-vp-period-responsible]');
  assert.equal(assignedPeriod.value, "staff-2",
    "dropping onto any covered day assigns the responsible to the complete parent Jornada");
  const firstHandle = draftSegments(window)[0].querySelector('[data-bc7-vp-resize="start"]');
  assert.ok(firstHandle);
  assert.equal(draftSegments(window)[0].draggable,false);
  assert.equal(firstHandle.draggable,true);
  startDrag(window, firstHandle);
  dragOver(window, window.document.querySelector('[data-date="2099-01-06"]'));
  drop(window, window.document.querySelector('[data-date="2099-01-06"]'));
  assert.equal(draftSegments(window).length, 2);
  assert.equal(draftSegments(window)[0].closest('[data-date]')?.dataset.date, "2099-01-06");
  assert.equal(draftSegments(window)[1].closest('[data-date]')?.dataset.date, "2099-01-07");
  assert.equal(window.document.querySelector("[data-bc7-vp-period-responsible]").value, "staff-2",
    "changing the range must preserve the single Jornada-level responsible");
  assert.equal(calls.create.length, 0);
});

test("dragging a draft segment moves the whole period without changing its duration", (t) => {
  const { window, calls } = setup(t);
  const tool = window.document.querySelector('[data-bc7-vp-tool="new"]');
  startDrag(window, tool);
  drop(window, window.document.querySelector('[data-date="2099-01-05"]'));
  const moveHandle=draftSegments(window)[0].querySelector("[data-bc7-vp-draft-move]");
  assert.ok(moveHandle,"moving a Jornada uses a dedicated grip, not the parent segment");
  startDrag(window,moveHandle);
  dragOver(window, window.document.querySelector('[data-date="2099-01-07"]'));
  drop(window, window.document.querySelector('[data-date="2099-01-07"]'));
  assert.equal(draftSegments(window).length, 2);
  assert.equal(draftSegments(window)[0].closest('[data-date]')?.dataset.date, "2099-01-07");
  assert.equal(draftSegments(window)[1].closest('[data-date]')?.dataset.date, "2099-01-08");
  assert.equal(calls.create.length, 0);
});

test("keyboard form controls change the date, duration and one responsible; no day can be marked as rest", async (t) => {
  const { window, calls } = setup(t);
  window.document.querySelector('[data-bc7-vp-tool="new"]').click();
  const start = window.document.querySelector("[data-bc7-vp-start]");
  start.value = "2099-01-06";
  start.dispatchEvent(new window.Event("change", { bubbles: true }));
  const days = window.document.querySelector("[data-bc7-vp-days]");
  days.value = "3";
  days.dispatchEvent(new window.Event("change", { bubbles: true }));
  const person = window.document.querySelector("[data-bc7-vp-period-responsible]");
  person.value = "staff-2";
  person.dispatchEvent(new window.Event("change", { bubbles: true }));
  const panel=window.document.getElementById("bc7-visual-draft-panel");
  assert.equal(window.document.querySelector('[data-bc7-vp-toggle-rest]'),null);
  assert.doesNotMatch(panel.textContent,/descanso|laborable/i);
  assert.equal(draftSegments(window).length, 3);
  assert.equal(draftSegments(window)[0].closest("[data-date]")?.dataset.date, "2099-01-06");
  assert.equal(window.document.querySelector("[data-bc7-vp-period-responsible]").value, "staff-2");
  window.document.querySelector("[data-bc7-vp-preview]").click();
  assert.equal(await waitFor(()=>calls.preview.length===1),true);
  assert.equal(calls.preview[0].schedule.every(day=>day.trabaja===true),true,
    "every date of the period is always laborable");
  assert.equal(calls.preview[0].schedule.map(day=>day.responsable_id).join(","),"staff-2,staff-2,staff-2",
    "one responsible is copied to every date");
  assert.equal(calls.create.length, 0, "editing and reviewing the keyboard-accessible form never writes");
});

test("arrow keys move and resize the draft with Alt and Shift modifiers", (t) => {
  const { window, calls } = setup(t);
  window.document.querySelector('[data-bc7-vp-tool="new"]').click();
  let segment=window.document.querySelector('[data-bc7-vp-draft-segment="1"]');
  assert.ok(segment);
  segment.focus();
  segment.dispatchEvent(new window.KeyboardEvent("keydown",{key:"ArrowRight",bubbles:true,cancelable:true}));
  assert.equal(draftSegments(window).length,2);
  assert.equal(draftSegments(window)[0].closest("[data-date]")?.dataset.date,"2099-01-06",
    "ArrowRight moves the complete draft by one day");

  segment=window.document.querySelector('[data-bc7-vp-draft-segment="1"]');
  segment.focus();
  segment.dispatchEvent(new window.KeyboardEvent("keydown",{key:"ArrowRight",shiftKey:true,bubbles:true,cancelable:true}));
  assert.equal(draftSegments(window).length,3,
    "Shift+ArrowRight extends the end without moving the start");
  assert.equal(draftSegments(window)[2].closest("[data-date]")?.dataset.date,"2099-01-08");

  segment=window.document.querySelector('[data-bc7-vp-draft-segment="1"]');
  segment.focus();
  segment.dispatchEvent(new window.KeyboardEvent("keydown",{key:"ArrowLeft",altKey:true,bubbles:true,cancelable:true}));
  assert.equal(draftSegments(window).length,4,
    "Alt+ArrowLeft moves the start earlier while preserving the end");
  assert.equal(draftSegments(window)[0].closest("[data-date]")?.dataset.date,"2099-01-05");
  assert.equal(draftSegments(window)[3].closest("[data-date]")?.dataset.date,"2099-01-08");
  assert.equal(calls.create.length,0,"keyboard gestures remain local until explicit confirmation");
});

test("a server preflight conflict keeps the draft local and disables confirmation", async (t) => {
  const { window, calls } = setup(t, {
    preview: {
      valid: false,
      conflicts: [{ date: "2099-01-05", kind: "warehouse", detail: "El almacén ya está ocupado." }],
      note: "Conflicto de programación."
    }
  });
  const tool = window.document.querySelector('[data-bc7-vp-tool="new"]');
  startDrag(window, tool);
  drop(window, window.document.querySelector('[data-date="2099-01-05"]'));
  const select = window.document.querySelector("[data-bc7-vp-period-responsible]");
  select.value = "staff-1";
  select.dispatchEvent(new window.Event("change", { bubbles: true }));
  window.document.querySelector("[data-bc7-vp-preview]").click();
  assert.equal(await waitFor(() => calls.preview.length === 1), true);
  assert.equal(await waitFor(() => /almacén ya está ocupado/i.test(window.document.getElementById("bc7-visual-draft-panel").textContent)), true,
    "the asynchronous preflight result must be rendered before the assertion");
  assert.equal(window.document.querySelector("[data-bc7-vp-create]").disabled, true);
  assert.match(window.document.getElementById("bc7-visual-draft-panel").textContent, /almacén ya está ocupado/i);
  assert.equal(calls.create.length, 0);
});

test("object-shaped preflight notes render as readable text, never [object Object]", async (t) => {
  const {window}=setup(t,{preview:{valid:true,conflicts:[],note:{detail:"Validación del período confirmada."}}});
  window.document.querySelector('[data-bc7-vp-tool="new"]').click();
  const responsible=window.document.querySelector("[data-bc7-vp-period-responsible]");
  responsible.value="staff-1";
  responsible.dispatchEvent(new window.Event("change",{bubbles:true}));
  window.document.querySelector("[data-bc7-vp-preview]").click();
  const panel=window.document.getElementById("bc7-visual-draft-panel");
  assert.equal(await waitFor(()=>panel.textContent.includes("Validación del período confirmada.")),true);
  assert.equal(panel.textContent.includes("[object Object]"),false);
});

test("a responsible amulet dropped onto any day assigns the whole Jornada", (t) => {
  const { window, calls } = setup(t);
  const tool = window.document.querySelector('[data-bc7-vp-tool="new"]');
  startDrag(window, tool);
  drop(window, window.document.querySelector('[data-date="2099-01-05"]'));

  const person = window.document.querySelector('[data-bc7-vp-staff="staff-1"]');
  const day = window.document.querySelector('[data-date="2099-01-06"]');
  startDrag(window, person);
  dragOver(window, day);
  drop(window, day);

  const select = window.document.querySelector("[data-bc7-vp-period-responsible]");
  assert.equal(select.value, "staff-1");
  assert.equal(window.document.querySelector("[data-bc7-vp-responsible]"),null);
  assert.equal(calls.create.length, 0);
});

test("explicit preview and confirmation delegate to the existing Jornada creation contract", async (t) => {
  const { window, calls } = setup(t);
  const tool = window.document.querySelector('[data-bc7-vp-tool="new"]');
  startDrag(window, tool);
  drop(window, window.document.querySelector('[data-date="2099-01-05"]'));

  const select = window.document.querySelector("[data-bc7-vp-period-responsible]");
  select.value = "staff-1";
  select.dispatchEvent(new window.Event("change", { bubbles: true }));
  window.document.querySelector("[data-bc7-vp-preview]").click();
  assert.equal(await waitFor(() => calls.preview.length === 1), true);
  assert.equal(calls.preview[0].warehouseId, "warehouse-1");
  assert.equal(calls.preview[0].schedule.length, 2);
  assert.equal(calls.preview[0].schedule.every(day=>day.trabaja===true),true);
  assert.equal(calls.preview[0].schedule.map(day=>day.responsable_id).join(","),"staff-1,staff-1");
  assert.equal(await waitFor(() => {
    const button=window.document.querySelector("[data-bc7-vp-create]");
    return button && button.disabled===false;
  }), true, "the asynchronous preflight must finish before the confirmation becomes enabled");

  window.document.querySelector("[data-bc7-vp-create]").click();
  assert.equal(await waitFor(() => calls.create.length === 1), true);
  assert.equal(await waitFor(() => window.document.getElementById("bc7-visual-draft-panel").hidden), true,
    "a successful server result should clear the ephemeral draft");
  assert.equal(
    calls.create[0].schedule.map(row => row.responsable_id).join(","),
    "staff-1,staff-1",
    "the server bridge receives the same responsible ID for every working day of one Jornada"
  );
  assert.equal(window.document.getElementById("bc7-visual-draft-panel").hidden, true,
    "the draft disappears only after the bridge confirms creation");
});

test("movement amulets show only real session rows and provide a read-only open action", async (t) => {
  const movements = [
    { tipo: "compra", producto: "Arroz", cantidad: 12, usuario: "Adriana" },
    { tipo: "venta", producto: "Café", cantidad: -2, usuario: "Adriana" }
  ];
  const { window, calls } = setup(t, {
    movements,
    model: {
      selectedRows: [{
        id: "program-1", turno_id: "turn-1", almacen_id: "warehouse-1",
        numero_dia: 1, fecha: "2099-01-05", trabaja: true,
        responsable_id: "staff-1", estado: "PROGRAMADA",
        sesion_id: "session-1", sesion_estado: "EN_CURSO"
      }]
    }
  });
  assert.equal(await waitFor(() => calls.movements.length === 1), true);
  assert.equal(await waitFor(() => /Arroz/.test(window.document.getElementById("bc7-visual-activity").textContent)), true);
  const activity = window.document.getElementById("bc7-visual-activity");
  assert.match(activity.textContent, /Compras/);
  assert.match(activity.textContent, /Ventas/);
  assert.equal(activity.querySelectorAll("form").length, 0);
  assert.equal(activity.querySelectorAll("input,select").length, 0);
  activity.querySelector("[data-bc7-vp-open-session]").click();
  assert.deepEqual(calls.open, ["session-1"]);
});

test("history panel groups completed Jornada periods and shows master-close status separately", (t) => {
  const period={
    id:"history-program",turno_id:"history-turno",almacen_id:"warehouse-1",
    fecha:"2099-01-03",fecha_fin:"2099-01-04",_periodDays:2,_responsibleLabel:"Adriana",
    _periodRows:[{id:"history-program",fecha:"2099-01-03",sesion_id:"history-session",
      sesion_estado:"COMPLETADA",turno_estado_maestro:"PENDIENTE_APROBACION",trabaja:true}]
  };
  const {window,calls}=setup(t,{model:{historyRows:[period]}});
  const history=window.document.getElementById("bc7-visual-history-panel");
  assert.match(history.textContent,/HISTORIAL DE JORNADAS/);
  assert.match(history.textContent,/Adriana/);
  assert.match(history.textContent,/Completada · cierre maestro por verificar/);
  history.querySelector("[data-bc7-vp-history-open]").click();
  assert.deepEqual(calls.open,["history-session"]);
});

test("profile Admin without effective Jornada permissions remains read-only and explains the server gate", (t) => {
  const { window, model } = setup(t, { admin: false, profileAdmin: true });
  const host = window.document.getElementById("bc7-visual-tools");
  assert.equal(model.admin, false, "the effective server permission remains the source of truth");
  assert.match(host.textContent, /Tu perfil muestra Admin/);
  assert.match(host.textContent, /turnos\.editar_any/);
  assert.equal(host.querySelector('[data-bc7-vp-tool="new"]'), null,
    "a profile badge cannot grant the creation tool without server authorization");
  assert.equal(host.querySelector('[data-bc7-vp-staff]'), null);
});

test("non-admin sees no creation palette or staff amulets", (t) => {
  const { window } = setup(t, { admin: false });
  assert.equal(window.document.querySelector('[data-bc7-vp-tool="new"]'), null);
  assert.equal(window.document.querySelector('[data-bc7-vp-staff]'), null);
  assert.match(window.document.getElementById("bc7-visual-tools").textContent, /Modo de consulta/);
});

test("offline admin can prepare a local draft and select staff, but never validate or create it", async(t) => {
  const {window,calls,model}=setup(t,{online:false,touch:true});
  enableTouchLayout(window);
  assert.match(window.document.getElementById("bc7-visual-tools").textContent,/Sin conexión/);
  window.document.querySelector('[data-bc7-vp-tool="new"]').click();
  window.document.querySelector('[data-date="2099-01-07"]').click();
  window.document.querySelector('[data-bc7-vp-picker-person="staff-2"]').click();
  assert.equal(window.document.querySelector('[data-bc7-vp-period-responsible]').value,"staff-2");
  const preview=window.document.querySelector('[data-bc7-vp-preview]');
  assert.equal(preview.disabled,true);
  preview.click();
  const create=window.document.querySelector('[data-bc7-vp-create]');
  if(create){assert.equal(create.disabled,true);create.click();}
  assert.equal(calls.preview.length,0);assert.equal(calls.create.length,0);
  model.online=true;window.dispatchEvent(new window.Event("bc7:visual-calendar-updated"));
  assert.equal(window.document.querySelector('[data-bc7-vp-period-responsible]').value,"staff-2");
  assert.equal(window.document.querySelector('[data-bc7-vp-preview]').disabled,false);
});

test("planner module is loaded immediately after Jornada and precached offline", () => {
  assert.ok(APP.includes('["bc7-jornada-ui.js","8.01"]'));
  assert.ok(APP.includes('["bc7-visual-intelligent-planner.js","1.13"]'));
  assert.ok(SW.includes('./js/bc7-jornada-ui.js?v=8.01'));
  assert.ok(SW.includes('./js/bc7-visual-intelligent-planner.js?v=1.13'));
  assert.ok(SW.includes('BC_SW_VERSION = "9.5.240"'));
});

test("explicit mobile responsible picker assigns without a native select",(t)=>{
  const {window,calls}=setup(t,{touch:true});
  enableTouchLayout(window);
  window.document.querySelector('[data-bc7-vp-tool="new"]').click();
  window.document.querySelector('[data-date="2099-01-07"]').click();
  const person=window.document.querySelector('[data-bc7-vp-picker-person="staff-2"]');
  assert.ok(person);person.click();
  assert.equal(window.document.querySelector('[data-bc7-vp-period-responsible]').value,"staff-2");
  assert.equal(window.document.querySelector('[data-bc7-vp-picker-toggle]').textContent,"Sheyla");
  assert.equal(calls.create.length,0);
});
test("empty staff catalog refresh preserves the draft",async(t)=>{
  const {window,model}=setup(t,{model:{staff:[]}});
  window.__BC7_JORNADA__.refreshResponsibleStaff=async()=>{model.staff=[{id:"staff-3",name:"Dahiana"}];return model.staff;};
  window.document.querySelector('[data-bc7-vp-tool="new"]').click();
  assert.ok(await waitFor(()=>window.document.querySelector('[data-bc7-vp-picker-person="staff-3"]')));
  window.document.querySelector('[data-bc7-vp-picker-person="staff-3"]').click();
  assert.equal(window.document.querySelector('[data-bc7-vp-period-responsible]').value,"staff-3");
});

function dayPointer(window,target,type,x=10,y=10){
  const e=new window.MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:y});
  Object.defineProperties(e,{pointerId:{value:31},pointerType:{value:'touch'},isPrimary:{value:true}});
  target.dispatchEvent(e);return e;
}
function dayMenu(window,target){
  target.dispatchEvent(new window.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
}
test("BC-09 long press selects exact day and opens tools without writing",async t=>{
  const {window,calls,model}=setup(t,{touch:true});const layout=enableTouchLayout(window);
  dayPointer(window,window.document.querySelector('[data-date="2099-01-07"]'),'pointerdown');
  await new Promise(resolve=>setTimeout(resolve,620));
  assert.equal(model.selectedDate,"2099-01-07");
  assert.equal(layout.classList.contains("is-tools-open"),true);
  assert.match(window.document.querySelector('#bc7-vp-day-context').textContent,/Asignar jornada/);
  assert.equal(calls.create.length,0);
});
test("BC-09 moving or releasing early cancels a day long press",async t=>{
  const {window}=setup(t,{touch:true});enableTouchLayout(window);
  const cell=window.document.querySelector('[data-date="2099-01-07"]');
  dayPointer(window,cell,'pointerdown');dayPointer(window,cell,'pointermove',10,35);
  await new Promise(resolve=>setTimeout(resolve,620));
  assert.equal(window.document.querySelector('#bc7-vp-day-context'),null);
  dayPointer(window,cell,'pointerdown');dayPointer(window,cell,'pointerup');
  await new Promise(resolve=>setTimeout(resolve,620));
  assert.equal(window.document.querySelector('#bc7-vp-day-context'),null);
});
test("BC-11/12 future day action opens a local draft with exact date, warehouse and selectable person",t=>{
  const {window,calls}=setup(t,{touch:true});enableTouchLayout(window);
  dayMenu(window,window.document.querySelector('[data-date="2099-01-07"]'));
  window.document.querySelector('[data-bc7-vp-day-action="new"]').click();
  assert.equal(window.document.querySelector('[data-bc7-vp-start]').value,"2099-01-07");
  assert.match(window.document.querySelector('#bc7-visual-draft-panel').textContent,/La Cueva/);
  assert.equal(window.document.querySelector('[data-bc7-vp-days]').value,"2");
  window.document.querySelector('[data-bc7-vp-picker-person="staff-2"]').click();
  assert.equal(window.document.querySelector('[data-bc7-vp-period-responsible]').value,"staff-2");
  assert.equal(calls.create.length,0);
});
test("BC-10 past day opens existing audited retroactive form bridge, without a write",async t=>{
  const {window,calls,bridge,model}=setup(t,{touch:true,model:{month:"2026-12"}});
  enableTouchLayout(window);
  const cell=window.document.querySelector('[data-date="2099-01-07"]');cell.dataset.date="2026-12-07";
  // Use a fixed business date, regardless of CI execution date.
  const RealDate=window.Date;window.Date=class extends RealDate{constructor(...a){super(...(a.length?a:["2026-12-08T16:00:00Z"]))}};
  const retro=[];bridge.openRetroactive=async (...a)=>{retro.push(a);return true;};
  dayMenu(window,cell);
  assert.match(window.document.querySelector('#bc7-vp-day-context').textContent,/Agregar jornada atrasada/);
  window.document.querySelector('[data-bc7-vp-day-action="retro"]').click();
  assert.deepEqual(retro,[["2026-12-07","warehouse-1"]]);assert.equal(calls.create.length,0);
});
test("BC-13/14 occupied date opens read-only day details, not a create action, and filters multi-day activity",async t=>{
  const {window,calls,model,bridge}=setup(t,{touch:true,movements:[
    {tipo:"entrega_diaria",fecha:"2099-01-09T18:00:00Z",producto:"Efectivo recogido · 2099-01-07",costo_unitario:500},
    {tipo:"gasto",fecha:"2099-01-07T19:00:00Z",producto:"Gasto de prueba",costo_unitario:25},
    {tipo:"baja",fecha:"2099-01-08T18:00:00Z",producto:"Baja del otro día",cantidad:2}
  ]});enableTouchLayout(window);
  model.rows=[{fecha:"2099-01-07",sesion_id:"session-1",trabaja:true}];
  const selectDate=bridge.selectDate;bridge.selectDate=(date)=>{selectDate(date);window.dispatchEvent(new window.Event('bc7:visual-calendar-updated'));};
  dayMenu(window,window.document.querySelector('[data-date="2099-01-07"]'));
  assert.ok(await waitFor(()=>window.document.querySelector('[data-bc7-vp-day-records]')?.textContent.includes("Efectivo recogido")));
  const host=window.document.querySelector('#bc7-vp-day-context');
  assert.match(host.textContent,/500 CUP/);assert.match(host.textContent,/Día operativo: 2099-01-07/);assert.match(host.textContent,/Gasto de prueba/);
  assert.doesNotMatch(host.querySelector('details[open]').textContent,/Baja del otro día/);assert.match(host.textContent,/otra fecha/);assert.ok(host.querySelector('details:not([open])').textContent.includes('Baja del otro día'));
  assert.equal(host.querySelector('[data-bc7-vp-day-action]'),null);
  assert.equal(window.document.querySelector('#bc7-calendar-detail').closest('details').open,true);
  assert.deepEqual(calls.movements,['session-1']);assert.equal(calls.create.length,0);
});
test("BC-09/13 no create actions for restricted user, or on a loading calendar",t=>{
  const {window,model}=setup(t,{touch:true,admin:false});enableTouchLayout(window);
  model.calendarLoading=true;const cell=window.document.querySelector('[data-date="2099-01-07"]');
  dayMenu(window,cell);assert.equal(window.document.querySelector('#bc7-vp-day-context'),null);
  // An independent interaction after the suppressed-click window.
  model.calendarLoading=false;
  const e=new window.KeyboardEvent('keydown',{key:'F10',shiftKey:true,bubbles:true,cancelable:true});cell.dispatchEvent(e);
  assert.ok(window.document.querySelector('#bc7-vp-day-context'));
  assert.equal(window.document.querySelector('[data-bc7-vp-day-action]'),null);
});
