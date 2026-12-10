// BattleCruiser — Intelligent Visual Planner for Jornada.
// Responsive desktop/touch planner. Gestures and tap controls operate on a local draft; no write occurs before explicit confirmation.
(function bc7VisualIntelligentPlanner(){
  'use strict';
  if(window.__BC7_VISUAL_INTELLIGENT_PLANNER__)return;
  window.__BC7_VISUAL_INTELLIGENT_PLANNER__=true;

  const $=id=>document.getElementById(id);
  const esc=value=>String(value==null?'':value).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const state={
    attached:false,
    draft:null,
    drag:null,
    ghost:null,
    movementCache:new Map(),
    movementLoading:new Set(),
    movementRequest:0,
    placementMode:null,
    staffPickerOpen:false,
    staffRefreshPending:false,
    staffRefreshError:'',
    touchDraftGesture:null,
    touchDraftSuppressClickUntil:0
  };
  const MIME='application/x-battlecruiser-visual-planner';

  function api(){
    return window.__BC7_JORNADA__&&window.__BC7_JORNADA__.visualPlanner
      ?window.__BC7_JORNADA__.visualPlanner:null;
  }
  function snapshot(){
    const bridge=api();
    return bridge?bridge.getSnapshot():null;
  }
  function isoDate(value){
    return /^\d{4}-\d{2}-\d{2}$/.test(String(value||''));
  }
  function ordinal(value){
    if(!isoDate(value))return NaN;
    const p=String(value).split('-').map(Number);
    return Math.floor(Date.UTC(p[0],p[1]-1,p[2],12)/86400000);
  }
  function addDays(value,offset){
    const n=ordinal(value);
    if(!Number.isFinite(n))return '';
    return new Date((n+Number(offset||0))*86400000).toISOString().slice(0,10);
  }
  function dayDelta(a,b){return ordinal(b)-ordinal(a);}
  function today(){
    return new Intl.DateTimeFormat('en-CA',{
      timeZone:'America/Havana',year:'numeric',month:'2-digit',day:'2-digit'
    }).format(new Date());
  }
  function humanDate(value){
    if(!isoDate(value))return String(value||'');
    return new Intl.DateTimeFormat('es-ES',{
      weekday:'short',day:'2-digit',month:'short',timeZone:'UTC'
    }).format(new Date(value+'T12:00:00Z'));
  }
  function personName(model,id){
    const person=(model&&model.staff||[]).find(row=>String(row.id)===String(id));
    return person?person.name:'Sin asignar';
  }
  function warehouseName(model,id){
    const item=(model&&model.warehouses||[]).find(row=>String(row.id)===String(id));
    return item?item.name:String(id||'Almacén');
  }
  function readableMessage(value,fallback){
    if(typeof value==='string'&&value.trim())return value.trim();
    if(value&&typeof value==='object'){
      for(const key of ['message','detail','details','error_description','hint','error']){
        const item=value[key];if(typeof item==='string'&&item.trim())return item.trim();
      }
      try{const json=JSON.stringify(value);if(json&&json!=='{}')return json;}catch(_){}
    }
    if(value!=null&&typeof value!=='object')return String(value);
    return fallback||'No se pudo completar la operación. Revisa los datos e inténtalo de nuevo.';
  }
  function makeDay(index){return {numero_dia:index+1,trabaja:true};}
  function normalizeSchedule(draft){
    while(draft.schedule.length<draft.days)draft.schedule.push(makeDay(draft.schedule.length));
    const responsibleId=draft.responsableId?String(draft.responsableId):null;
    draft.schedule=draft.schedule.slice(0,draft.days).map((item,index)=>({
      numero_dia:index+1,trabaja:true,responsable_id:responsibleId
    }));
  }
  function isComplete(draft){
    return !!draft&&draft.schedule.length===draft.days&&!!draft.responsableId;
  }
  function signature(draft){
    if(!draft)return '';
    return JSON.stringify({
      warehouseId:draft.warehouseId,
      startDate:draft.startDate,
      days:draft.days,
      responsableId:draft.responsableId||null,
      schedule:draft.schedule.map(day=>({trabaja:day.trabaja===true}))
    });
  }
  function invalidate(message){
    if(!state.draft)return;
    state.draft.validated=false;
    state.draft.validatedSignature='';
    state.draft.conflicts=[];
    state.draft.message=message||'El borrador cambió. Vuelve a revisar los conflictos.';
    state.draft.messageKind='';
  }
  function announce(message,kind){
    const status=$('bc7-vp-gesture-status');
    const readable=readableMessage(message,'');
    if(status){
      status.textContent=readable;
      status.className='bc7-vp-status '+(kind||'');
    }
    if(state.draft){
      state.draft.message=readable;
      state.draft.messageKind=kind||'';
      renderDraftPanel(snapshot());
    }
  }

  function ensureStyles(){
    if($('bc7-visual-planner-style'))return;
    const rules=[
      '.bc7-visual-calendar-dialog{width:min(96vw,1680px)!important;height:min(94dvh,980px)!important;max-width:calc(100vw - 18px)!important;max-height:calc(100dvh - 18px)!important;box-sizing:border-box}',
      '.bc7-visual-calendar-layout{grid-template-columns:minmax(0,1fr) minmax(270px,330px)!important;min-height:0!important;gap:clamp(8px,1.2vw,16px)!important;padding:clamp(8px,1.2vw,16px)!important}',
      '.bc7-visual-calendar-main{min-width:0;min-height:0;overflow:hidden}',
      '.bc7-visual-calendar-side{min-width:0;min-height:0;max-height:calc(94dvh - 130px);overflow:auto;overscroll-behavior:contain;padding:10px!important;overflow-wrap:anywhere}',
      '.bc7-visual-warehouse-picker{display:flex;flex-direction:column;gap:3px;min-width:145px}',
      '.bc7-visual-warehouse-picker span{font-size:9px;font-weight:800;letter-spacing:.08em;color:var(--mist)}',
      '.bc7-visual-warehouse-picker select{min-height:34px;max-width:190px}',
      '.bc7-visual-tools,.bc7-visual-draft-panel,.bc7-visual-activity{border:1px solid var(--gold-dim);border-radius:10px;padding:10px;margin:8px 0;background:rgba(255,255,255,.025)}',
      '.bc7-visual-draft-panel[hidden]{display:none!important}',
      '.bc7-vp-section-kicker{font-size:9px;letter-spacing:.12em;font-weight:800;color:var(--gold);text-transform:uppercase}',
      '.bc7-vp-palette-card{display:flex;align-items:center;gap:10px;width:100%;margin:7px 0;padding:10px;border:1px solid rgba(201,162,77,.48);border-radius:9px;background:linear-gradient(135deg,rgba(201,162,77,.15),rgba(95,89,177,.12));color:var(--text);text-align:left;cursor:grab}',
      '.bc7-vp-palette-card:active,.bc7-vp-staff-chip:active{cursor:grabbing}',
      '.bc7-vp-palette-icon{display:grid;place-items:center;flex:0 0 34px;height:34px;border-radius:8px;background:rgba(201,162,77,.18);font-size:19px}',
      '.bc7-vp-palette-copy{display:grid;gap:3px;min-width:0}',
      '.bc7-vp-palette-copy strong{font-size:12px}',
      '.bc7-vp-palette-copy small{font-size:10px;color:var(--mist);line-height:1.25}',
      '.bc7-vp-staff-list{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}',
      '.bc7-vp-staff-chip{border:1px solid rgba(117,171,219,.45);border-radius:999px;background:rgba(58,116,169,.14);padding:6px 9px;color:var(--text);font-size:10px;font-weight:700;cursor:grab}',
      '.bc7-vp-palette-hint,.bc7-vp-muted{color:var(--mist);font-size:10px;line-height:1.4}',
      '.bc7-vp-draft-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}',
      '.bc7-vp-draft-head h4{margin:3px 0;font-size:14px}',
      '.bc7-vp-draft-grid{display:grid;grid-template-columns:minmax(0,1fr) 90px;gap:7px;margin:9px 0}',
      '.bc7-vp-field{display:grid;gap:3px;min-width:0}',
      '.bc7-vp-field span{font-size:10px;color:var(--mist);font-weight:700}',
      '.bc7-vp-field input,.bc7-vp-field select{min-width:0;width:100%;min-height:34px;font-size:11px}',
      '.bc7-vp-day-list{display:grid;gap:6px;margin:8px 0}',
      '.bc7-vp-day-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px;align-items:center;padding:7px;border:1px solid rgba(201,162,77,.22);border-radius:8px;background:rgba(0,0,0,.12)}',
      '.bc7-vp-day-copy{display:grid;gap:3px;min-width:0}',
      '.bc7-vp-day-copy strong{font-size:11px}',
      '.bc7-vp-day-copy small{font-size:9px;color:var(--mist)}',
      '.bc7-vp-day-actions{display:flex;gap:4px;align-items:center}',
      '.bc7-vp-day-actions button{min-height:27px;padding:4px 6px;font-size:9px}',
      '.bc7-vp-day-person{grid-column:1/-1;display:grid;grid-template-columns:minmax(0,1fr);gap:3px}',
      '.bc7-vp-day-person select{width:100%;min-height:31px;font-size:10px}',
      '.bc7-vp-day-slot{grid-column:1/-1;border:1px dashed rgba(117,171,219,.4);border-radius:6px;padding:5px;color:var(--mist);font-size:9px}',
      '.bc7-vp-day-slot.is-drop-target{border-color:#67d4e9;background:rgba(65,183,207,.12)}',
      '.bc7-vp-draft-actions{display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-top:8px}',
      '.bc7-vp-draft-actions .primary{grid-column:1/-1}',
      '.bc7-vp-status{margin:7px 0 0;padding:7px;border-radius:7px;background:rgba(255,255,255,.035);font-size:10px;line-height:1.4}',
      '.bc7-vp-status.ok{color:#a6e3bc;border:1px solid rgba(90,183,125,.35)}',
      '.bc7-vp-status.error{color:#ffb5a7;border:1px solid rgba(205,88,76,.42)}',
      '.bc7-vp-conflicts{margin:7px 0;padding-left:17px;color:#ffb5a7;font-size:10px}',
      '.bc7-vp-period-responsible{display:grid;gap:5px;margin:9px 0;padding:9px;border:1px solid rgba(117,171,219,.3);border-radius:8px;background:rgba(58,116,169,.08)}',
      '.bc7-vp-period-responsible span{font-size:10px;font-weight:800;color:var(--mist)}',
      '.bc7-vp-period-responsible select{width:100%;min-height:34px;font-size:11px}',
      '.bc7-visual-history-panel{padding:10px;border:1px solid rgba(145,154,210,.22);border-radius:10px;background:rgba(4,10,21,.35);color:#eaf0ff}',
      '.bc7-vp-history-list{display:grid;gap:6px;margin-top:7px}',
      '.bc7-vp-history-item{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:8px;padding:7px;border:1px solid rgba(145,154,210,.16);border-radius:7px;background:rgba(255,255,255,.025)}',
      '.bc7-vp-history-item strong{font-size:10px;color:#eef2ff}',
      '.bc7-vp-history-item small{display:block;margin-top:3px;font-size:9px;color:#aebbd4}',
      '.bc7-vp-history-item button{min-height:27px;padding:4px 7px;font-size:9px}',
      '.bc7-vp-draft-segment{position:relative;display:flex;align-items:center;gap:3px;min-height:30px;margin:2px 0;padding:2px 4px;border:1px solid rgba(123,205,226,.7);border-radius:5px;background:rgba(57,160,184,.25);color:var(--text);font-size:9px;font-weight:800;cursor:default;overflow:visible;z-index:3;user-select:none;transition:background-color .12s ease,border-color .12s ease,opacity .12s ease}',
      '.bc7-vp-draft-segment.is-period-start:not(.is-period-end){width:calc(100% + 7px);margin-right:-7px;border-radius:6px 0 0 6px;border-right-color:transparent}',
      '.bc7-vp-draft-segment.is-period-middle{width:calc(100% + 14px);margin-left:-7px;margin-right:-7px;border-radius:0;border-left-color:transparent;border-right-color:transparent}',
      '.bc7-vp-draft-segment.is-period-end:not(.is-period-start){width:calc(100% + 7px);margin-left:-7px;border-radius:0 6px 6px 0;border-left-color:transparent}',
      '.bc7-vp-ghost-segment.is-period-start:not(.is-period-end){width:calc(100% + 7px);margin-right:-7px;border-radius:6px 0 0 6px}',
      '.bc7-vp-ghost-segment.is-period-middle{width:calc(100% + 14px);margin-left:-7px;margin-right:-7px;border-radius:0;border-left-color:transparent;border-right-color:transparent}',
      '.bc7-vp-ghost-segment.is-period-end:not(.is-period-start){width:calc(100% + 7px);margin-left:-7px;border-radius:0 6px 6px 0}',
      '#tab-jornada .bc7-visual-calendar-main .bc7-month-day-events{display:flex;flex-direction:column;gap:0!important;overflow:visible}',
      '#tab-jornada .bc7-visual-calendar-main .bc7-month-chip.is-multi-day.is-range-start:not(.is-range-end){width:calc(100% + 7px);margin-right:-7px;border-radius:7px 0 0 7px;border-right-color:transparent;position:relative;z-index:3}',
      '#tab-jornada .bc7-visual-calendar-main .bc7-month-chip.is-multi-day.is-range-middle{width:calc(100% + 14px);margin-left:-7px;margin-right:-7px;border-radius:0;border-left-color:transparent;border-right-color:transparent;position:relative;z-index:3}',
      '#tab-jornada .bc7-visual-calendar-main .bc7-month-chip.is-multi-day.is-range-end:not(.is-range-start){width:calc(100% + 7px);margin-left:-7px;border-radius:0 7px 7px 0;border-left-color:transparent;position:relative;z-index:3}',
      '.bc7-vp-draft-segment.is-unassigned{border-style:dashed;border-color:#e2ae58;background:rgba(201,145,52,.18)}',
      '.bc7-vp-drag-source{opacity:.34!important;filter:saturate(.42);transform:scale(.985)}',
      '.bc7-vp-draft-label{display:block;flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.bc7-vp-resize-handle{position:relative;z-index:12;flex:0 0 40px;width:40px;height:36px;min-height:36px;padding:0;border:2px solid rgba(221,237,255,.62);border-radius:7px;background:rgba(232,241,255,.42);color:#fff;font-size:16px;font-weight:900;line-height:1;cursor:ew-resize;touch-action:none;user-select:none}',
      '.bc7-vp-move-handle{display:inline-grid;flex:0 0 40px;place-items:center;width:40px;height:36px;border:2px solid rgba(221,237,255,.52);border-radius:7px;background:rgba(9,24,39,.72);color:#fff;font-size:19px;line-height:1;cursor:grab;touch-action:none;user-select:none}',
      '.bc7-vp-move-handle:active{cursor:grabbing}',
      '.bc7-vp-draft-label{cursor:grab;padding:3px 6px;min-height:28px;line-height:1.25}',
      '.bc7-vp-ghost-segment{min-height:20px;margin:2px 0;padding:3px 5px;border:1px dashed #67d4e9;border-radius:5px;background:rgba(65,183,207,.2);color:var(--text);font-size:9px;font-weight:800;pointer-events:none}',
      '.bc7-vp-ghost-segment.is-conflict{border-color:#ed746b;background:rgba(191,62,54,.24)}',
      '.bc7-vp-drop-target{outline:2px solid rgba(104,213,235,.78);outline-offset:-3px}',
      '.bc7-vp-movement-groups{display:flex;flex-wrap:wrap;gap:6px;margin:7px 0}',
      '.bc7-vp-movement-amulet{display:flex;align-items:center;gap:5px;border:1px solid rgba(122,169,202,.38);border-radius:999px;background:rgba(67,113,151,.12);padding:6px 8px;color:var(--text);font-size:10px}',
      '.bc7-vp-movement-amulet small{color:var(--mist);font-size:9px}',
      '.bc7-vp-movement-list{display:grid;gap:5px;margin:7px 0}',
      '.bc7-vp-movement-item{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:7px;padding:6px 7px;border-radius:6px;background:rgba(255,255,255,.025);font-size:10px}',
      '.bc7-vp-movement-item small{display:block;color:var(--mist);font-size:9px;margin-top:2px}',
      '.bc7-vp-movement-value{white-space:nowrap;font-weight:800}',
      '@media(max-width:1440px),(max-height:820px){.bc7-visual-calendar-modal{padding:8px!important;place-items:start center!important}.bc7-visual-calendar-dialog{width:calc(100vw - 16px)!important;height:calc(100dvh - 16px)!important;max-height:calc(100dvh - 16px)!important;border-radius:14px!important}.bc7-visual-calendar-header{padding:12px 16px!important}.bc7-visual-calendar-layout{display:grid!important;grid-template-columns:minmax(0,1fr)!important;grid-template-rows:auto auto!important;gap:10px!important;padding:10px!important;overflow-y:auto!important;overscroll-behavior:contain;align-content:start!important;min-height:0!important}.bc7-visual-calendar-main{min-height:0!important;overflow:visible!important;padding:10px!important}.bc7-visual-calendar-side{max-height:none!important;overflow:visible!important}.bc7-visual-calendar-main .bc7-month-board{flex:0 0 auto!important;min-height:0!important}}',
      '.bc7-visual-calendar-main .bc7-month-board{flex:0 0 auto!important;min-height:0!important;width:100%;box-sizing:border-box}',
      '.bc7-visual-calendar-main .bc7-month-weekday{height:32px!important;min-height:32px!important;box-sizing:border-box}',
      '.bc7-visual-calendar-main .bc7-month-day{height:108px!important;min-height:0!important;max-height:108px!important;padding:4px!important;box-sizing:border-box;overflow:visible}',
      '.bc7-visual-calendar-main .bc7-month-day-top{height:24px;min-height:24px;flex:0 0 24px;gap:4px}',
      '.bc7-visual-calendar-main .bc7-month-day-events{display:flex;flex-direction:column;gap:2px;min-height:0;max-height:74px;overflow:visible}',
      '.bc7-visual-calendar-main .bc7-month-chip{height:22px!important;min-height:22px!important;max-height:22px!important;flex:0 0 22px;box-sizing:border-box;padding:2px 4px}',
      '.bc7-visual-calendar-main .bc7-month-chip-grip{display:inline-grid;flex:0 0 22px;width:22px;height:18px;place-items:center;border-radius:4px;background:rgba(9,24,39,.7);color:#fff;font-size:14px;line-height:1}',
      '.bc7-month-loading{position:absolute;z-index:50;inset:32px 0 0;display:flex;align-items:center;justify-content:center;gap:10px;padding:16px;background:rgba(6,14,28,.78);backdrop-filter:blur(3px);color:#dce8ff;font-size:13px;font-weight:800;text-align:center;pointer-events:none}',
      '.bc7-month-loading.is-error{color:#ffcfbf}',
      '.bc7-month-loading-spinner{width:18px;height:18px;flex:0 0 18px;border:2px solid rgba(222,234,255,.25);border-top-color:#9cc6ff;border-radius:50%;animation:bc7-month-spin .8s linear infinite}',
      '@keyframes bc7-month-spin{to{transform:rotate(360deg)}}',
      '.bc7-visual-calendar-main .bc7-month-board{grid-template-rows:28px repeat(var(--bc7-month-week-rows,6),clamp(64px,8vh,80px))!important;height:auto!important}',
      '.bc7-visual-calendar-main .bc7-month-day{height:auto!important;min-height:0!important;max-height:none!important;box-sizing:border-box;overflow:hidden!important;padding:4px!important;gap:2px!important}',
      '.bc7-visual-calendar-main .bc7-month-weekday{height:28px!important;min-height:28px!important;box-sizing:border-box}',
      '.bc7-visual-calendar-main .bc7-month-day-top{height:20px;min-height:20px;flex:0 0 20px;gap:3px}',
      '.bc7-visual-calendar-main .bc7-month-date{width:23px;height:20px;font-size:10px}',
      '.bc7-visual-calendar-main .bc7-month-day-events{display:flex;flex-direction:column;gap:2px;min-height:0;max-height:none;overflow:hidden!important}',
      '.bc7-visual-calendar-main .bc7-month-chip{height:auto!important;min-height:19px!important;max-height:30px;flex:0 0 auto;box-sizing:border-box;padding:2px 4px;gap:3px}',
      '.bc7-visual-calendar-main .bc7-month-chip-person{font-size:8px!important;line-height:1.1;white-space:normal;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}',
      '.bc7-visual-calendar-main .bc7-month-chip-person.is-range-continuation{display:none}',
      '.bc7-vp-range-actions{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;margin:8px 0}',
      '.bc7-vp-range-actions button{min-height:38px;padding:6px 8px;font-size:10px}',
      '.bc7-vp-staff-chip.is-selected{border-color:#7ccba4!important;background:rgba(74,175,125,.22)!important;color:#e6ffef!important}',
      '@media(max-width:1120px),(max-height:760px){.bc7-visual-calendar-main .bc7-month-board{grid-template-rows:26px repeat(var(--bc7-month-week-rows,6),clamp(62px,8vh,74px))!important}.bc7-visual-calendar-main .bc7-month-weekday{height:26px!important;min-height:26px!important}.bc7-visual-calendar-main .bc7-month-day{padding:3px!important}}',
      '@media(max-width:760px),(hover:none) and (pointer:coarse){#tab-jornada .bc7-visual-calendar-open{display:inline-flex!important;align-items:center;justify-content:center;min-height:40px;padding:8px 11px}#tab-jornada .bc7-visual-calendar-modal:not([hidden]){display:grid!important;position:fixed!important;inset:0!important;z-index:101500!important;padding:0!important;place-items:stretch!important;background:#070d18!important}#tab-jornada .bc7-visual-calendar-modal:not([hidden]) .bc7-month-board{display:grid!important;grid-template-rows:24px repeat(var(--bc7-month-week-rows,6),clamp(56px,7.5dvh,66px))!important;height:auto!important;flex:none!important;min-height:0!important}#tab-jornada .bc7-visual-calendar-modal:not([hidden]) .bc7-calendar-detail{display:flex!important;min-height:0!important;max-height:none!important;overflow:visible!important}#tab-jornada .bc7-visual-calendar-dialog{width:100vw!important;height:100dvh!important;max-width:100vw!important;max-height:100dvh!important;border:0!important;border-radius:0!important;overflow:hidden!important}#tab-jornada .bc7-visual-calendar-header{gap:7px!important;padding:8px 10px!important;align-items:center!important}#tab-jornada .bc7-visual-calendar-header h2{font-size:16px!important;line-height:1.15!important;margin:3px 0!important}#tab-jornada .bc7-visual-calendar-header p{font-size:9px!important;line-height:1.2!important;max-width:48ch}#tab-jornada .bc7-visual-calendar-close{width:34px!important;height:34px!important;min-width:34px!important;font-size:23px!important}#tab-jornada .bc7-visual-calendar-layout{display:flex!important;flex:1 1 auto!important;flex-direction:column!important;gap:7px!important;padding:7px!important;min-height:0!important;overflow-y:auto!important;overflow-x:hidden!important;overscroll-behavior:contain!important;align-content:stretch!important}#tab-jornada .bc7-visual-calendar-main{display:flex!important;flex:0 0 auto!important;width:100%!important;min-height:0!important;padding:7px!important;overflow:visible!important;border-radius:10px!important}#tab-jornada .bc7-visual-calendar-main .bc7-month-nav{display:grid!important;grid-template-columns:34px minmax(0,1fr) 34px 38px!important;gap:4px!important;margin:0 0 7px!important;align-items:end!important}#tab-jornada .bc7-visual-calendar-main .bc7-visual-warehouse-picker{grid-column:1/-1!important;display:grid!important;grid-template-columns:auto minmax(0,1fr)!important;align-items:center!important;gap:5px!important;min-width:0!important;font-size:9px!important}#tab-jornada .bc7-visual-calendar-main .bc7-visual-warehouse-picker select{width:100%!important;max-width:none!important;min-width:0!important;min-height:32px!important;font-size:10px!important}#tab-jornada .bc7-visual-calendar-main .bc7-month-nav .bc7-btn{min-height:32px!important;padding:4px 6px!important;font-size:10px!important}#tab-jornada .bc7-visual-calendar-main .bc7-month-picker{min-width:0!important;flex:1 1 auto!important;font-size:9px!important}#tab-jornada .bc7-visual-calendar-main .bc7-month-picker input{width:100%!important;min-height:32px!important;padding:4px 6px!important;font-size:10px!important}#tab-jornada .bc7-visual-calendar-main .bc7-month-label{grid-column:1/-1!important;margin:0!important;font-size:12px!important}#tab-jornada .bc7-visual-calendar-main .bc7-month-weekday{height:24px!important;min-height:24px!important;padding:2px 0!important;font-size:8px!important;letter-spacing:0!important}#tab-jornada .bc7-visual-calendar-main .bc7-month-day{height:auto!important;min-height:0!important;max-height:none!important;overflow:hidden!important;padding:2px!important;gap:1px!important}#tab-jornada .bc7-visual-calendar-main .bc7-month-day-top{height:16px!important;min-height:16px!important;flex:0 0 16px!important;gap:1px!important}#tab-jornada .bc7-visual-calendar-main .bc7-month-date{width:16px!important;min-width:16px!important;max-width:16px!important;height:16px!important;min-height:16px!important;max-height:16px!important;flex:0 0 16px!important;box-sizing:border-box!important;padding:0!important;font-size:8px!important;line-height:16px!important;border-radius:4px!important}#tab-jornada .bc7-visual-calendar-main .bc7-month-today-tag{flex:0 0 auto!important;min-width:0!important;font-size:6px!important;line-height:1!important;letter-spacing:-.1px!important;white-space:nowrap!important}#tab-jornada .bc7-visual-calendar-main .bc7-month-count{flex:0 0 auto!important;min-width:0!important;font-size:7px!important;line-height:1!important}#tab-jornada .bc7-visual-calendar-main .bc7-month-day-events{display:flex!important;flex-direction:column!important;gap:1px!important;min-height:0!important;max-height:none!important;overflow:hidden!important}#tab-jornada .bc7-visual-calendar-main .bc7-month-chip{display:flex!important;align-items:center!important;justify-content:center!important;width:100%!important;min-width:0!important;height:auto!important;min-height:16px!important;max-height:20px!important;flex:0 0 auto!important;padding:1px!important;gap:0!important;border-radius:4px!important}#tab-jornada .bc7-visual-calendar-modal:not([hidden]) .bc7-visual-calendar-main .bc7-month-chip.is-range-start,#tab-jornada .bc7-visual-calendar-modal:not([hidden]) .bc7-visual-calendar-main .bc7-month-chip.is-range-middle,#tab-jornada .bc7-visual-calendar-modal:not([hidden]) .bc7-visual-calendar-main .bc7-month-chip.is-range-end{width:100%!important;margin:0!important;border-radius:4px!important;border:1px solid rgba(120,151,221,.25)!important}#tab-jornada .bc7-visual-calendar-main .bc7-month-chip-grip,#tab-jornada .bc7-visual-calendar-main .bc7-month-chip-dot{display:none!important}#tab-jornada .bc7-visual-calendar-main .bc7-month-chip-person{display:-webkit-box!important;-webkit-box-orient:vertical!important;-webkit-line-clamp:2!important;overflow:hidden!important;min-width:0!important;max-width:100%!important;white-space:normal!important;overflow-wrap:anywhere!important;text-overflow:clip!important;text-align:center!important;font-size:clamp(7px,2.2vw,8.5px)!important;line-height:1.05!important;letter-spacing:-.1px!important}#tab-jornada .bc7-visual-calendar-main .bc7-month-chip-status{display:none!important}#tab-jornada .bc7-visual-calendar-main .bc7-month-more{font-size:7px!important;line-height:1!important;padding:0!important}#tab-jornada .bc7-visual-calendar-side{display:flex!important;flex:0 0 auto!important;flex-direction:column!important;gap:8px!important;width:100%!important;min-height:0!important;max-height:none!important;overflow:visible!important;padding:8px!important;border-radius:10px!important}#tab-jornada .bc7-visual-calendar-side-title h3{font-size:14px!important;margin:3px 0!important}#tab-jornada .bc7-visual-calendar-side-title p{font-size:9px!important;line-height:1.35!important}#tab-jornada .bc7-visual-calendar-side .bc7-calendar-detail{min-height:0!important;max-height:none!important;overflow:visible!important;padding:8px!important}#tab-jornada .bc7-visual-calendar-side .bc7-calendar-detail .bc7-jornada{padding:8px!important}#tab-jornada .bc7-visual-calendar-side .bc7-calendar-detail .bc7-jornada strong{font-size:12px!important}#tab-jornada .bc7-visual-calendar-legend{display:flex!important;flex-wrap:wrap!important;gap:4px 8px!important;margin-top:0!important;padding:7px!important}#tab-jornada .bc7-visual-calendar-legend .bc7-visual-calendar-side-title{width:100%}#tab-jornada .bc7-visual-calendar-legend-row{gap:5px!important;margin:0!important;font-size:9px!important}#tab-jornada .bc7-vp-palette-card{min-height:48px!important;padding:8px!important;touch-action:manipulation}#tab-jornada .bc7-vp-staff-chip{min-height:38px!important;padding:7px 10px!important;touch-action:manipulation}#tab-jornada .bc7-vp-range-actions{gap:5px!important}#tab-jornada .bc7-vp-range-actions button{min-height:42px!important;padding:7px 5px!important;font-size:10px!important}#tab-jornada .bc7-vp-draft-grid{grid-template-columns:minmax(0,1fr) minmax(72px,.4fr)!important}#tab-jornada .bc7-vp-draft-actions button{min-height:42px!important;font-size:10px!important}#tab-jornada .bc7-vp-move-handle,#tab-jornada .bc7-vp-resize-handle{display:none!important}#tab-jornada .bc7-vp-draft-label{font-size:7px!important;padding:1px!important}#tab-jornada .bc7-visual-calendar-create{min-height:42px!important;font-size:11px!important}}'
      ];
      rules.push(
        '.bc7-visual-tools-backdrop[hidden]{display:none!important}',
        '.bc7-visual-calendar-side-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}',
        '.bc7-visual-tools-close{display:none;flex:0 0 34px;width:34px;height:34px;border:1px solid rgba(172,190,232,.28);border-radius:9px;background:rgba(255,255,255,.06);color:#fff;font-size:22px;line-height:1;cursor:pointer}',
        '.bc7-vp-tools-toggle{display:none!important}',
        '.bc7-vp-placement-hint{margin:0 0 7px;padding:8px 10px;border:1px solid rgba(216,181,92,.5);border-radius:8px;background:rgba(216,181,92,.1);color:#f3d58f;font-size:11px;line-height:1.35}',
        '.bc7-vp-placement-hint[hidden]{display:none!important}',
        '.bc7-month-chip.is-pressing{transform:scale(1.025);filter:brightness(1.35);transition:transform .12s ease,filter .12s ease}',
        '.bc7-month-chip.is-grabbed{position:relative;z-index:30;transform:scale(1.07);filter:brightness(1.42);box-shadow:0 0 0 2px #efd078,0 0 22px rgba(239,208,120,.55);animation:bc7-period-grab-pulse .72s ease-in-out infinite alternate}',
        '.bc7-month-chip.is-grabbed:after{content:"MOVER JORNADA";position:absolute;left:50%;top:-22px;transform:translateX(-50%);z-index:40;padding:3px 7px;border-radius:5px;background:#efd078;color:#111827;font-size:8px;font-weight:900;white-space:nowrap;pointer-events:none}',
        '@keyframes bc7-period-grab-pulse{from{box-shadow:0 0 0 2px #efd078,0 0 10px rgba(239,208,120,.25)}to{box-shadow:0 0 0 3px #efd078,0 0 24px rgba(239,208,120,.7)}}',
        '.bc7-vp-draft-segment.is-pressing{filter:brightness(1.28);transform:scale(1.02);transition:transform .16s ease,filter .16s ease}',
        '.bc7-vp-draft-segment.is-grabbed{position:relative;z-index:35;transform:scale(1.06);filter:brightness(1.4);box-shadow:0 0 0 2px #efd078,0 0 20px rgba(239,208,120,.5);animation:bc7-period-grab-pulse .72s ease-in-out infinite alternate}',
        '#tab-jornada .bc7-jornada-period .bc7-jornada-top{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:start;gap:8px}',
        '#tab-jornada .bc7-jornada-period .bc7-jornada-top>div{min-width:0}',
        '#tab-jornada .bc7-jornada-period .bc7-jornada-top>div strong{display:block;min-width:0;overflow-wrap:anywhere;line-height:1.28}',
        '#tab-jornada .bc7-jornada-period .bc7-jornada-top .bc7-pill{align-self:start;justify-self:end;max-width:min(42vw,190px);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:10px;line-height:1.2;padding:5px 8px}',
        '#tab-jornada .bc7-jornada-period{min-width:0}',
        '#tab-jornada .bc7-visual-calendar-side-title,#tab-jornada .bc7-visual-calendar-side-title p{position:relative;inset:auto;float:none;clear:both;max-width:100%;height:auto;line-height:1.4;overflow-wrap:anywhere}',
        '#tab-jornada #bc7-calendar-detail,#tab-jornada #bc7-visual-activity,#tab-jornada #bc7-visual-history-panel{position:relative!important;inset:auto!important;float:none!important;clear:both!important;display:block!important;width:100%!important;min-width:0!important;min-height:0!important;height:auto!important;max-height:none!important;overflow:visible!important;box-sizing:border-box!important;margin:0 0 10px!important;line-height:1.42!important}',
        '#tab-jornada #bc7-visual-activity p,#tab-jornada #bc7-visual-history-panel p,#tab-jornada #bc7-calendar-detail p{position:static!important;display:block!important;white-space:normal!important;overflow-wrap:anywhere!important;line-height:1.42!important;margin:5px 0!important}',
        '#tab-jornada #bc7-visual-activity h3,#tab-jornada #bc7-visual-history-panel h3,#tab-jornada #bc7-calendar-detail h3{position:static!important;margin:4px 0 8px!important;line-height:1.3!important}',
        '@media(max-width:760px),(hover:none) and (pointer:coarse){',
        '#tab-jornada .bc7-vp-tools-toggle{display:inline-flex!important;align-items:center;justify-content:center;min-height:34px!important;padding:4px 5px!important;font-size:9px!important;white-space:nowrap}',
        '#tab-jornada .bc7-visual-calendar-layout{display:flex!important;position:relative!important;flex-direction:column!important;flex:1 1 auto!important;min-height:0!important;overflow-y:auto!important;overflow-x:hidden!important;overscroll-behavior:contain!important;padding:7px!important}',
        '#tab-jornada .bc7-visual-calendar-main{display:flex!important;flex:0 0 auto!important;width:100%!important;min-width:0!important;min-height:0!important;overflow:visible!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav{display:grid!important;grid-template-columns:36px minmax(0,1fr) 36px 82px!important;grid-template-rows:36px 36px 30px!important;gap:4px!important;align-items:center!important;width:100%!important;min-width:0!important;margin:0 0 7px!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav [data-bc7-month-prev]{grid-column:1;grid-row:1}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav .bc7-month-picker{grid-column:2;grid-row:1;display:block!important;min-width:0!important;width:100%!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav [data-bc7-month-next]{grid-column:3;grid-row:1}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav .bc7-vp-tools-toggle{grid-column:4;grid-row:1}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav .bc7-visual-warehouse-picker{grid-column:1/-1;grid-row:2;display:grid!important;grid-template-columns:auto minmax(0,1fr)!important;min-width:0!important;width:100%!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav [data-bc7-month-today]{grid-column:1;grid-row:3}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav .bc7-month-label{grid-column:2/4;grid-row:3;justify-self:center!important;align-self:center!important;min-width:0!important;margin:0!important;font-size:11px!important;line-height:1.2!important;white-space:nowrap!important;text-align:center!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav [data-bc7-refresh]{grid-column:4;grid-row:3}',
        '#tab-jornada .bc7-visual-calendar-side{position:fixed!important;top:0!important;right:0!important;bottom:0!important;left:auto!important;z-index:101530!important;display:flex!important;flex-direction:column!important;gap:10px!important;width:min(90vw,370px)!important;max-width:100vw!important;height:100dvh!important;max-height:100dvh!important;min-height:0!important;overflow-x:hidden!important;overflow-y:auto!important;overscroll-behavior:contain!important;padding:14px!important;padding-bottom:calc(18px + env(safe-area-inset-bottom))!important;border:1px solid rgba(115,139,194,.45)!important;border-radius:14px 0 0 14px!important;background:linear-gradient(155deg,#142038 0%,#0b1220 78%,#0c1724 100%)!important;box-shadow:-18px 0 48px rgba(0,0,0,.52)!important;transform:translateX(106%)!important;transition:transform .24s ease!important;pointer-events:none!important}',
        '#tab-jornada .bc7-visual-calendar-layout.is-tools-open .bc7-visual-calendar-side{transform:translateX(0)!important;pointer-events:auto!important}',
        '#tab-jornada .bc7-visual-calendar-layout.is-tools-open{overflow:hidden!important}',
        '#tab-jornada .bc7-visual-calendar-layout.is-tools-open .bc7-visual-calendar-main{pointer-events:none!important;touch-action:none!important}',
        '#tab-jornada .bc7-visual-calendar-layout.is-tools-open .bc7-visual-calendar-side{touch-action:pan-y;overscroll-behavior:contain!important}',
        '#tab-jornada .bc7-visual-tools-backdrop{touch-action:none!important}',
        '#tab-jornada .bc7-visual-tools-backdrop{position:fixed!important;inset:0!important;z-index:101520!important;display:none!important;width:100vw!important;height:100dvh!important;border:0!important;border-radius:0!important;background:rgba(2,7,18,.68)!important;backdrop-filter:blur(2px)!important}',
        '#tab-jornada .bc7-visual-calendar-layout.is-tools-open .bc7-visual-tools-backdrop:not([hidden]){display:block!important}',
        '#tab-jornada .bc7-visual-calendar-side-heading{position:relative!important;display:flex!important;align-items:flex-start!important;justify-content:space-between!important;gap:8px!important;width:100%!important}',
        '#tab-jornada .bc7-visual-calendar-side-heading>div{min-width:0!important;flex:1 1 auto!important}',
        '#tab-jornada .bc7-visual-tools-close{display:grid!important;place-items:center!important}',
        '#tab-jornada .bc7-visual-calendar-side-title{display:block!important;position:relative!important;inset:auto!important;flex:none!important;min-width:0!important;width:100%!important;height:auto!important;max-height:none!important;overflow:visible!important;clear:both!important;margin:0!important;line-height:1.42!important}',
        '#tab-jornada .bc7-visual-calendar-side-title p{display:block!important;margin:5px 0!important;position:static!important;line-height:1.42!important;white-space:normal!important}',
        '#tab-jornada #bc7-visual-tools,#tab-jornada #bc7-visual-draft-panel,#tab-jornada #bc7-calendar-detail,#tab-jornada #bc7-visual-activity,#tab-jornada #bc7-visual-history-panel,#tab-jornada .bc7-visual-calendar-legend{position:relative!important;inset:auto!important;float:none!important;clear:both!important;display:block!important;flex:none!important;width:100%!important;min-width:0!important;min-height:0!important;height:auto!important;max-height:none!important;overflow:visible!important;box-sizing:border-box!important;margin:0 0 10px!important}',
        '#tab-jornada #bc7-visual-draft-panel[hidden]{display:none!important}',
        '#tab-jornada #bc7-visual-tools,#tab-jornada #bc7-visual-draft-panel,#tab-jornada #bc7-calendar-detail,#tab-jornada #bc7-visual-activity,#tab-jornada #bc7-visual-history-panel{padding:9px!important;border-radius:10px!important}',
        '#tab-jornada #bc7-visual-activity p,#tab-jornada #bc7-visual-history-panel p,#tab-jornada #bc7-calendar-detail p{display:block!important;position:static!important;inset:auto!important;float:none!important;clear:both!important;white-space:normal!important;line-height:1.42!important;margin:5px 0!important}',
        '#tab-jornada #bc7-visual-activity h3,#tab-jornada #bc7-visual-history-panel h3,#tab-jornada #bc7-calendar-detail h3{display:block!important;position:static!important;margin:4px 0 8px!important;line-height:1.3!important}',
        '#tab-jornada #bc7-visual-calendar-side .bc7-visual-calendar-create{display:block!important;flex:none!important;position:static!important;width:100%!important;min-height:44px!important;margin:6px 0 0!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-chip[data-bc7-period-drag]{touch-action:none!important;-webkit-user-drag:none!important;user-select:none!important}',
        '#tab-jornada .bc7-vp-draft-segment{touch-action:none!important;user-select:none!important;-webkit-user-select:none!important}',
        '#tab-jornada .bc7-vp-draft-segment *{-webkit-user-drag:none!important}',
        '}'
      );
      rules.push(
        '.bc7-vp-disclosure{display:block;flex:0 0 auto;min-height:44px;min-width:0;margin:0 0 8px;border:1px solid rgba(132,157,206,.22);border-radius:10px;background:rgba(255,255,255,.025);overflow:hidden}',
        '.bc7-vp-disclosure>summary{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:42px;padding:9px 12px;list-style:none;cursor:pointer;color:#e7edff;font-size:12px;font-weight:800;line-height:1.25}',
        '.bc7-vp-disclosure>summary::-webkit-details-marker{display:none}',
        '.bc7-vp-disclosure>summary:after{content:"+";display:grid;place-items:center;flex:0 0 22px;width:22px;height:22px;border-radius:7px;background:rgba(255,255,255,.06);color:#d7b968;font-size:17px;line-height:1}',
        '.bc7-vp-disclosure[open]>summary:after{content:"−"}',
        '.bc7-vp-disclosure:not([open])>.bc7-vp-disclosure-body{display:none!important}',
        '.bc7-vp-disclosure[open]>.bc7-vp-disclosure-body{display:grid!important;gap:8px;min-width:0;padding:0 10px 10px;overflow-wrap:anywhere}',
        '.bc7-vp-disclosure-body>*{min-width:0;max-width:100%;box-sizing:border-box}',
        '.bc7-vp-disclosure-body .bc7-visual-calendar-legend{margin:0!important}',
        '.bc7-vp-draft-head{align-items:center!important}',
        '.bc7-vp-draft-head [data-bc7-vp-discard]{flex:0 0 auto!important;min-width:max-content!important;white-space:nowrap!important;overflow-wrap:normal!important;min-height:40px!important;padding:7px 12px!important}',
        '.bc7-vp-gesture-status:empty{display:none!important}',
        '.bc7-vp-toolbar-note{margin:7px 0 0;color:var(--mist);font-size:9px;line-height:1.35}',
        '@media(max-width:760px),(hover:none) and (pointer:coarse){',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav{display:grid!important;grid-template-columns:42px minmax(0,1fr) 42px!important;grid-template-rows:42px auto 38px 42px!important;gap:7px!important;align-items:stretch!important;width:100%!important;min-width:0!important;padding:2px 0!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav [data-bc7-month-prev]{grid-column:1!important;grid-row:1!important;width:42px!important;min-width:42px!important;min-height:42px!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav .bc7-month-picker{grid-column:2!important;grid-row:1!important;display:flex!important;align-items:stretch!important;min-width:0!important;width:100%!important;margin:0!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav .bc7-month-picker>span{display:none!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav .bc7-month-picker input{display:block!important;width:100%!important;min-width:0!important;min-height:42px!important;box-sizing:border-box!important;padding:6px 9px!important;font-size:12px!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav [data-bc7-month-next]{grid-column:3!important;grid-row:1!important;width:42px!important;min-width:42px!important;min-height:42px!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav .bc7-visual-warehouse-picker{grid-column:1/-1!important;grid-row:2!important;display:grid!important;grid-template-columns:62px minmax(0,1fr)!important;align-items:center!important;gap:8px!important;width:100%!important;min-width:0!important;margin:0!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav .bc7-visual-warehouse-picker>span{display:block!important;font-size:9px!important;white-space:nowrap!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav .bc7-visual-warehouse-picker select{width:100%!important;max-width:none!important;min-width:0!important;min-height:40px!important;box-sizing:border-box!important;padding:6px 9px!important;font-size:11px!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav [data-bc7-month-today]{grid-column:1!important;grid-row:3!important;min-height:38px!important;white-space:nowrap!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav .bc7-month-label{grid-column:2!important;grid-row:3!important;align-self:center!important;justify-self:center!important;min-width:0!important;margin:0!important;font-size:11px!important;line-height:1.2!important;white-space:nowrap!important;text-align:center!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav [data-bc7-refresh]{grid-column:3!important;grid-row:3!important;min-height:38px!important;width:42px!important;min-width:42px!important;padding:4px!important;white-space:nowrap!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav .bc7-vp-tools-toggle{grid-column:1/-1!important;grid-row:4!important;display:flex!important;align-items:center!important;justify-content:center!important;width:100%!important;min-height:42px!important;padding:8px 12px!important;font-size:12px!important;white-space:nowrap!important;border-radius:10px!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-nav .bc7-btn{box-sizing:border-box!important;border-radius:10px!important;font-size:12px!important}',
        '#tab-jornada .bc7-visual-calendar-modal:not([hidden]) .bc7-month-board{grid-template-rows:24px repeat(var(--bc7-month-week-rows,6),minmax(76px,clamp(76px,9dvh,84px)))!important;align-content:start!important;height:auto!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-day{min-height:76px!important;overflow:visible!important;padding:5px 4px!important;gap:3px!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-day-top{height:18px!important;min-height:18px!important;flex:0 0 18px!important;gap:2px!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-month-day-events{display:flex!important;flex-direction:column!important;align-items:stretch!important;justify-content:flex-start!important;gap:3px!important;min-height:0!important;max-height:none!important;overflow:visible!important;padding-bottom:2px!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-vp-draft-segment{display:flex!important;align-items:center!important;width:100%!important;height:24px!important;min-height:24px!important;max-height:24px!important;flex:0 0 24px!important;box-sizing:border-box!important;margin:0!important;padding:2px 3px!important;border-radius:5px!important;overflow:hidden!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-vp-draft-segment.is-period-start:not(.is-period-end),#tab-jornada .bc7-visual-calendar-main .bc7-vp-draft-segment.is-period-middle,#tab-jornada .bc7-visual-calendar-main .bc7-vp-draft-segment.is-period-end:not(.is-period-start){width:100%!important;margin-left:0!important;margin-right:0!important;border:1px dashed rgba(226,174,88,.8)!important;border-radius:5px!important}',
        '#tab-jornada .bc7-visual-calendar-main .bc7-vp-draft-label{display:block!important;flex:1 1 auto!important;min-width:0!important;min-height:0!important;max-height:18px!important;padding:0!important;overflow:hidden!important;text-overflow:clip!important;white-space:nowrap!important;font-size:8px!important;line-height:1.1!important;text-align:center!important}',
        '#tab-jornada .bc7-vp-staff-list{display:grid!important;grid-template-columns:repeat(2,minmax(0,1fr))!important;gap:7px!important;margin-top:8px!important}',
        '#tab-jornada .bc7-vp-staff-chip{display:flex!important;align-items:center!important;justify-content:center!important;min-width:0!important;min-height:42px!important;padding:8px 7px!important;white-space:normal!important;overflow-wrap:anywhere!important;text-align:center!important;line-height:1.2!important;font-size:11px!important;touch-action:manipulation!important}',
        '#tab-jornada .bc7-vp-palette-card{min-height:54px!important;padding:9px!important;cursor:pointer!important}',
        '#tab-jornada .bc7-vp-palette-copy small{font-size:10px!important;line-height:1.3!important}',
        '#tab-jornada .bc7-vp-disclosure{margin:0 0 7px!important;border-color:rgba(132,157,206,.2)!important;background:rgba(255,255,255,.025)!important}',
        '#tab-jornada .bc7-vp-disclosure>summary{min-height:44px!important;padding:10px 12px!important;font-size:12px!important;touch-action:manipulation!important}',
        '#tab-jornada .bc7-vp-disclosure-body{gap:8px!important;padding:0 9px 10px!important}',
        '#tab-jornada .bc7-visual-calendar-side-heading{display:flex!important;flex-direction:row!important;flex-wrap:nowrap!important;align-items:flex-start!important;justify-content:space-between!important;gap:8px!important;width:100%!important}',
        '#tab-jornada .bc7-visual-calendar-side-heading>div{flex:1 1 0!important;width:auto!important;min-width:0!important}',
        '#tab-jornada .bc7-visual-calendar-side-heading .bc7-visual-tools-close{display:grid!important;flex:0 0 38px!important;width:38px!important;height:38px!important;min-width:38px!important;margin:0 0 0 auto!important;align-self:flex-start!important}',
        '#tab-jornada .bc7-vp-draft-head [data-bc7-vp-discard]{min-height:40px!important;padding:7px 12px!important;font-size:11px!important}',
        '#tab-jornada .bc7-vp-draft-grid{grid-template-columns:minmax(0,1fr) minmax(76px,.38fr)!important;gap:8px!important}',
        '#tab-jornada .bc7-vp-draft-actions{grid-template-columns:minmax(0,1fr)!important;gap:7px!important}',
        '#tab-jornada .bc7-vp-draft-actions .primary{grid-column:auto!important}',
        '#tab-jornada .bc7-vp-draft-actions button{min-height:44px!important;font-size:12px!important}',
        '#tab-jornada .bc7-vp-status{font-size:10px!important;line-height:1.35!important;padding:8px!important}',
        '#tab-jornada .bc7-vp-status:empty{display:none!important}',
        '}'
      );
      const style=document.createElement('style');
    style.id='bc7-visual-planner-style';
    style.textContent=rules.join('\n');
    document.head.appendChild(style);
  }

  function drawerOverlayMode(){
    try{return !!window.matchMedia?.('(max-width:760px),(hover:none) and (pointer:coarse)').matches;}catch(_){return false;}
  }
  function drawerBlocksCalendar(){return drawerOverlayMode()&&!!document.querySelector('.bc7-visual-calendar-layout.is-tools-open');}
  function setToolsOpen(open){
    const layout=document.querySelector('.bc7-visual-calendar-layout');
    const toggle=$('bc7-vp-tools-toggle');
    const backdrop=layout&&layout.querySelector('[data-bc7-vp-tools-close]');
    if(layout){
      layout.classList.toggle('is-tools-open',!!open);
      const main=layout.querySelector('.bc7-visual-calendar-main');
      if(main)main.inert=!!open&&drawerOverlayMode();
    }
    if(open){cancelDayPress();cancelDraftTouchGesture();}
    if(toggle)toggle.setAttribute('aria-expanded',open?'true':'false');
    if(backdrop)backdrop.hidden=!open;
    if(!open&&drawerOverlayMode()&&layout?.querySelector('.bc7-visual-calendar-side')?.contains(document.activeElement))toggle?.focus();
    if(open&&!usesTouchPlacement()){
      const first=layout&&layout.querySelector('[data-bc7-vp-tool="new"]');
      if(first&&typeof first.focus==='function')setTimeout(()=>first.focus(),80);
    }
  }
  function usesTouchPlacement(){
    try{return Number(navigator.maxTouchPoints||0)>0||(window.matchMedia&&window.matchMedia('(hover:none) and (pointer:coarse)').matches);}catch(_){return false;}
  }
  function setPlacementHint(text,visible){
    const hint=$('bc7-vp-placement-hint');
    if(!hint)return;
    hint.textContent=text||'';
    hint.hidden=!visible;
  }
  function newDraft(date,model){
    if(!model||!model.admin){announce('Solo Administración puede crear jornadas desde este tablero.','error');return false;}
    if(state.draft){announce('Ya tienes un borrador abierto. Complétalo o descártalo antes de crear otro.','error');return false;}
    if(!isoDate(date)||date<today()){announce('Elige hoy o una fecha futura para comenzar la jornada.','error');return false;}
    if(!model.warehouseId){announce('Selecciona primero un almacén en la parte superior del tablero.','error');return false;}
    state.draft={
      warehouseId:model.warehouseId,
      startDate:date,
      days:2,
      responsableId:null,
      schedule:[makeDay(0),makeDay(1)],
      validated:false,
      validatedSignature:'',
      conflicts:[],
      message:'Borrador local. Asigna una responsable a toda la jornada; todas sus fechas pertenecen al mismo período.',
      messageKind:''
    };
    state.staffPickerOpen=true;
    state.staffRefreshError='';
    api().selectDate(date);
    render();
    if(!(model.staff||[]).length)refreshStaffPicker();
    return true;
  }

  function clearGhost(){
    const board=$('bc7-month-board');
    if(board){
      board.querySelectorAll('[data-bc7-vp-ghost]').forEach(node=>node.remove());
      board.querySelectorAll('.bc7-vp-drop-target').forEach(node=>node.classList.remove('bc7-vp-drop-target'));
    }
    const panel=$('bc7-visual-draft-panel');
    if(panel)panel.querySelectorAll('.bc7-vp-day-slot.is-drop-target').forEach(node=>node.classList.remove('is-drop-target'));
    const status=$('bc7-vp-gesture-status');
    if(status)status.textContent='';
    state.ghost=null;
  }

  function renderToolbox(model){
    const host=$('bc7-visual-tools');
    if(!host||!model)return;
    if(!model.admin){
      const message=model.profileAdmin===true
        ?'Tu perfil muestra Admin, pero el servidor no confirma permisos efectivos para administrar Jornadas. Por seguridad esta vista permanece en solo lectura. Revisa los permisos turnos.editar_any o ciclos.editar_any.'
        :'Modo de consulta. Aquí se muestran jornadas y movimientos vinculados; la programación solo está disponible para Administración.';
      host.innerHTML='<p class="bc7-vp-muted">'+esc(message)+'</p>';
      return;
    }
    const staff=model.staff||[];
    host.innerHTML=
      (!model.online?'<p class="bc7-vp-muted">Sin conexión: puedes preparar el borrador local y elegir responsable. Para revisar conflictos y confirmar, recupera Internet.</p>':'')+
      '<div class="bc7-vp-section-kicker">CREAR</div>'+
      '<button type="button" class="bc7-vp-palette-card" draggable="true" data-bc7-vp-tool="new" aria-label="Nueva jornada. Pulsa para elegir el primer día en el calendario">'+
        '<span class="bc7-vp-palette-icon" aria-hidden="true">✦</span><span class="bc7-vp-palette-copy"><strong>Nueva jornada</strong><small>Toca aquí y después elige la fecha en el calendario.</small></span>'+
      '</button>'+
      '<div class="bc7-vp-section-kicker">RESPONSABLE DEL PERÍODO</div>'+
      '<p class="bc7-vp-palette-hint">Toca un nombre para asignarlo a toda la jornada.</p>'+
      (staff.length?'<div class="bc7-vp-staff-list">'+staff.map(person=>{
        const selected=!!(state.draft&&String(state.draft.responsableId||'')===String(person.id));
        return '<button type="button" class="bc7-vp-staff-chip'+(selected?' is-selected':'')+'" draggable="true" data-bc7-vp-staff="'+esc(person.id)+'" aria-pressed="'+(selected?'true':'false')+'" aria-label="Responsable '+esc(person.name)+'">'+esc(person.name)+'</button>';
      }).join('')+'</div>':'<div class="bc7-vp-muted">No hay responsables elegibles cargados. Actualiza el catálogo de responsables en Jornada.</div>')+
      '<details class="bc7-vp-disclosure bc7-vp-help"><summary>Cómo funciona</summary><div class="bc7-vp-disclosure-body"><p class="bc7-vp-muted">En Android toca Nueva jornada y luego la fecha de inicio. En computadora también puedes arrastrar. El borrador y la asignación no se guardan hasta confirmar.</p></div></details>';
    if(usesTouchPlacement())host.querySelectorAll('[draggable="true"]').forEach(node=>{node.draggable=false;});
  }

  function renderDraftSegments(model){
    const board=$('bc7-month-board');
    if(!board)return;
    board.querySelectorAll('[data-bc7-vp-draft-segment],[data-bc7-vp-ghost]').forEach(node=>node.remove());
    if(!state.draft||String(state.draft.warehouseId)!==String(model&&model.warehouseId||''))return;
    const draft=state.draft;
    normalizeSchedule(draft);
    for(let index=0;index<draft.days;index++){
      const date=addDays(draft.startDate,index);
      const cell=board.querySelector('[data-date="'+date+'"]');
      const events=cell&&cell.querySelector('.bc7-month-day-events');
      if(!events)continue;
      const first=index===0,last=index===draft.days-1;
      const label=personName(model,draft.responsableId);
      const segment=document.createElement('div');
      segment.className='bc7-vp-draft-segment'+
        (!draft.responsableId?' is-unassigned':'')+
        (first?' is-period-start':'')+(last?' is-period-end':'')+(!first&&!last?' is-period-middle':'');
      segment.draggable=false;
      segment.dataset.bc7VpDraftSegment=String(index+1);
      segment.dataset.bc7VpPeriodSegment='true';
      segment.setAttribute('role','button');
      segment.setAttribute('tabindex','0');
      segment.setAttribute('aria-label','Borrador de una sola jornada, día '+(index+1)+' de '+draft.days+', '+label+'. Usa el tirador central para moverla y los laterales para ajustar sus fechas.');
      if(first){
        const handle=document.createElement('button');
        handle.type='button';handle.className='bc7-vp-resize-handle';
        handle.draggable=true;handle.dataset.bc7VpResize='start';
        handle.setAttribute('aria-label','Cambiar el primer día del período');
        handle.textContent='⋮';segment.appendChild(handle);
      }
      const text=document.createElement('span');
      text.className='bc7-vp-draft-label';
      text.draggable=true;
      text.dataset.bc7VpDraftMove='true';
      text.setAttribute('aria-label','Arrastrar para mover toda la jornada');
      text.textContent=first?(usesTouchPlacement()?'Borrador':'Borrador · '+personName(model,draft.responsableId)):'';
      segment.appendChild(text);
      const moveHandle=document.createElement('span');
      moveHandle.className='bc7-vp-move-handle';
      moveHandle.draggable=true;
      moveHandle.dataset.bc7VpDraftMove='true';
      moveHandle.setAttribute('role','button');
      moveHandle.setAttribute('aria-label','Arrastrar para mover toda la jornada');
      moveHandle.title='Arrastrar para mover toda la jornada';
      moveHandle.textContent='⠿';
      segment.appendChild(moveHandle);
      if(last){
        const handle=document.createElement('button');
        handle.type='button';handle.className='bc7-vp-resize-handle';
        handle.draggable=true;handle.dataset.bc7VpResize='end';
        handle.setAttribute('aria-label','Cambiar el último día del período');
        handle.textContent='⋮';segment.appendChild(handle);
      }
      if(usesTouchPlacement())segment.querySelectorAll('[draggable="true"]').forEach(node=>{node.draggable=false;});
      events.appendChild(segment);
    }
  }

  function renderGhost(model,targetDate){
    clearGhost();
    if(!state.drag||!isoDate(targetDate))return;
    const board=$('bc7-month-board');
    if(!board)return;
    const draft=state.draft;
    let start='',days=2;
    if(state.drag.type==='new'){
      start=targetDate;days=2;
    }else if(state.drag.type==='resize-end'&&draft){
      start=draft.startDate;days=dayDelta(start,targetDate)+1;
    }else if(state.drag.type==='resize-start'&&draft){
      const end=addDays(draft.startDate,draft.days-1);
      start=targetDate;days=dayDelta(start,end)+1;
    }else if(state.drag.type==='move'&&draft){
      start=targetDate;days=draft.days;
    }else if(state.drag.type==='staff'&&draft){
      const index=dayDelta(draft.startDate,targetDate);
      const cell=board.querySelector('[data-date="'+targetDate+'"]');
      if(index>=0&&index<draft.days&&cell)cell.classList.add('bc7-vp-drop-target');
      const slot=$('bc7-visual-draft-panel')?.querySelector('[data-bc7-vp-day-slot="'+index+'"]');
      if(slot)slot.classList.add('is-drop-target');
      return;
    }else return;
    const valid=days>=2&&days<=31&&start>=today();
    const occupied=[];
    if(valid){
      for(let index=0;index<days;index++){
        const date=addDays(start,index);
        const blocked=(model.rows||[]).some(row=>
          String(row.almacen_id||'')===String(model.warehouseId||'')&&
          date>=String(row.fecha||'').slice(0,10)&&
          date<=String(row.fecha_fin||row.fecha||'').slice(0,10)&&
          !['CANCELADA','CANCELADO'].includes(String(row.sesion_estado||row.estado||'').toUpperCase())
        );
        if(blocked)occupied.push(date);
      }
    }
    state.ghost={startDate:start,days,valid:valid&&occupied.length===0,occupied};
    for(let index=0;index<days;index++){
      const date=addDays(start,index);
      const cell=board.querySelector('[data-date="'+date+'"]');
      const events=cell&&cell.querySelector('.bc7-month-day-events');
      if(!events)continue;
      cell.classList.add('bc7-vp-drop-target');
      const ghost=document.createElement('div');
      ghost.dataset.bc7VpGhost='true';
      ghost.className='bc7-vp-ghost-segment'+(valid&&occupied.length===0?'':' is-conflict')+
        (index===0?' is-period-start':'')+(index===days-1?' is-period-end':'')+(index>0&&index<days-1?' is-period-middle':'');
      ghost.textContent=index===0?'Vista previa · '+days+' días':'';
      events.appendChild(ghost);
    }
    const status=$('bc7-vp-gesture-status');
    if(status)status.textContent=!valid
      ?'Rango inválido. Debe durar entre 2 y 31 días y comenzar hoy o más adelante.'
      :(occupied.length?'Conflicto visible: '+occupied.join(', '):'Rango provisional · '+humanDate(start)+' → '+humanDate(addDays(start,days-1)));
  }

  function adjustRange(kind,targetDate){
    const draft=state.draft;
    if(!draft||!isoDate(targetDate))return false;
    if(kind==='move'){
      if(targetDate<today())return false;
      draft.startDate=targetDate;
    }else if(kind==='resize-end'){
      const count=dayDelta(draft.startDate,targetDate)+1;
      if(count<2||count>31)return false;
      draft.days=count;
      normalizeSchedule(draft);
    }else if(kind==='resize-start'){
      const oldStart=draft.startDate;
      const oldEnd=addDays(oldStart,draft.days-1);
      const count=dayDelta(targetDate,oldEnd)+1;
      if(targetDate<today()||count<2||count>31)return false;
      const shift=dayDelta(oldStart,targetDate);
      // Moving the start later removes leading days; moving it earlier prepends new blank days.
      if(shift>0)draft.schedule=draft.schedule.slice(shift);
      if(shift<0)draft.schedule=Array.from({length:Math.abs(shift)},(_,index)=>makeDay(index)).concat(draft.schedule);
      draft.startDate=targetDate;
      draft.days=count;
      normalizeSchedule(draft);
    }
    draft.schedule.forEach((item,index)=>item.numero_dia=index+1);
    invalidate(draft,'El rango cambió. Vuelve a revisar los conflictos antes de crear.');
    return true;
  }

  function assignStaff(date,personId){
    const draft=state.draft;
    if(!draft||!personId)return false;
    const index=dayDelta(draft.startDate,date);
    if(index<0||index>=draft.days)return false;
    draft.responsableId=String(personId);
    normalizeSchedule(draft);
    invalidate(draft,'Responsable asignada a toda la jornada. Revisa los conflictos.');
    return true;
  }

  function renderDraftPanel(model){
    const host=$('bc7-visual-draft-panel');
    if(!host)return;
    if(!model?.admin||!state.draft){host.hidden=true;host.innerHTML='';return;}
    const draft=state.draft;
    normalizeSchedule(draft);
    const advancedOpen=host.querySelector('[data-bc7-vp-advanced]')?.open===true;
    const reviewOpen=host.querySelector('[data-bc7-vp-review]')?.open===true;
    host.hidden=false;
    const sameWarehouse=String(model&&model.warehouseId||'')===String(draft.warehouseId);
    const staff=model&&model.staff||[];
    const validated=draft.validated===true&&draft.validatedSignature===signature(draft);
    const conflicts=draft.conflicts||[];
    const canCreate=!!(model&&model.admin&&model.online&&sameWarehouse&&validated&&!conflicts.length&&isComplete(draft));
    const responsibleOptions='<option value="">Selecciona una responsable para toda la jornada</option>'+staff.map(person=>
      '<option value="'+esc(person.id)+'"'+(String(person.id)===String(draft.responsableId||'')?' selected':'')+'>'+esc(person.name)+'</option>'
    ).join('');
    const rows=draft.schedule.map((day,index)=>{
      const date=addDays(draft.startDate,index);
      return '<div class="bc7-vp-day-row">'+
        '<div class="bc7-vp-day-copy"><strong>Día '+(index+1)+' · '+esc(humanDate(date))+'</strong></div>'+
      '</div>';
    }).join('');
    host.innerHTML=
      '<div class="bc7-vp-draft-head"><div><span class="bc7-vp-section-kicker">BORRADOR LOCAL</span><h4>Nueva jornada · '+esc(warehouseName(model,draft.warehouseId))+'</h4></div><button type="button" class="bc7-btn" data-bc7-vp-discard>Descartar</button></div>'+
      '<p class="bc7-vp-muted">Borrador local: no cambia caja, stock ni jornadas hasta confirmar.</p>'+
      '<div class="bc7-vp-draft-grid">'+
        '<label class="bc7-vp-field"><span>Primer día</span><input type="date" data-bc7-vp-start value="'+esc(draft.startDate)+'"></label>'+
        '<label class="bc7-vp-field"><span>Días</span><input type="number" min="2" max="31" inputmode="numeric" data-bc7-vp-days value="'+draft.days+'"></label>'+
      '</div>'+
      (!sameWarehouse?'<p class="bc7-vp-status error">Este borrador pertenece a '+esc(warehouseName(model,draft.warehouseId))+'. Selecciona ese almacén arriba para continuar.</p>':'')+
      '<div class="bc7-vp-period-responsible"><span>RESPONSABLE DE TODA LA JORNADA</span>'+
      '<button type="button" class="bc7-btn" data-bc7-vp-picker-toggle aria-expanded="'+(state.staffPickerOpen?'true':'false')+'">'+esc(draft.responsableId?personName(model,draft.responsableId):'Elegir dependienta')+'</button>'+
      '<div data-bc7-vp-picker-list '+(state.staffPickerOpen?'':'hidden')+'>'+
      (staff.length?'<div class="bc7-vp-staff-list">'+staff.map(person=>'<button type="button" class="bc7-vp-staff-chip'+(String(person.id)===String(draft.responsableId||'')?' is-selected':'')+'" data-bc7-vp-picker-person="'+esc(person.id)+'">'+esc(person.name)+'</button>').join('')+'</div>':'<p class="bc7-vp-muted">'+esc(state.staffRefreshPending?'Cargando responsables…':state.staffRefreshError||'No hay responsables cargados.')+'</p>')+
      '<button type="button" class="bc7-btn" data-bc7-vp-refresh-staff '+(state.staffRefreshPending?'disabled':'')+'>Actualizar lista</button>'+
      '<label class="bc7-vp-muted">Selector alternativo<select data-bc7-vp-period-responsible aria-label="Responsable de toda la jornada">'+responsibleOptions+'</select></label></div>'+
      '<small class="bc7-vp-muted">La misma persona cubrirá todos los días del período.</small></div>'+
      '<details class="bc7-vp-disclosure bc7-vp-draft-advanced" data-bc7-vp-advanced '+(advancedOpen?'open':'')+'><summary>Más ajustes del período</summary><div class="bc7-vp-disclosure-body">'+
        '<div class="bc7-vp-range-actions"><button type="button" class="bc7-btn" data-bc7-vp-shift="-1" aria-label="Mover toda la jornada un día antes">← Mover 1 día</button><button type="button" class="bc7-btn" data-bc7-vp-shift="1" aria-label="Mover toda la jornada un día después">Mover 1 día →</button></div>'+
        '<div class="bc7-vp-day-list">'+rows+'</div>'+
      '</div></details>'+
      '<div class="bc7-vp-draft-actions">'+
        '<button type="button" class="bc7-btn" data-bc7-vp-preview '+(!model.online||!sameWarehouse?'disabled':'')+'>Revisar conflictos</button>'+
        '<button type="button" class="bc7-btn primary" data-bc7-vp-create '+(!canCreate?'disabled':'')+'>Confirmar y crear</button>'+
      '</div>'+
      '<div class="bc7-vp-status '+(draft.messageKind||'')+'">'+esc(readableMessage(draft.message,'Asigna una responsable y revisa la jornada antes de crearla.'))+'</div>'+
      '<details class="bc7-vp-disclosure bc7-vp-review" data-bc7-vp-review '+((reviewOpen||conflicts.length)?'open':'')+'><summary>Detalle de revisión'+(conflicts.length?' · '+conflicts.length+' conflicto(s)':'')+'</summary><div class="bc7-vp-disclosure-body">'+
        (conflicts.length?'<ul class="bc7-vp-conflicts">'+conflicts.map(item=>'<li>'+esc(humanDate(item.date))+': '+esc(item.detail)+'</li>').join('')+'</ul>':'<p class="bc7-vp-muted">La revisión consulta las programaciones visibles. El servidor vuelve a validar todos los conflictos antes de crear.</p>')+
        '<p class="bc7-vp-muted">'+esc(readableMessage(draft.validationNote,'La validación final siempre corresponde al servidor.'))+'</p>'+
      '</div></details>'+
      '<div class="bc7-vp-status" id="bc7-vp-gesture-status" aria-live="polite"></div>'+
      '<p class="bc7-vp-muted">'+draft.days+' día(s) · '+(draft.responsableId?esc(personName(model,draft.responsableId)):'falta seleccionar responsable')+'</p>';
  }

  async function runPreview(){
    const bridge=api(),model=snapshot(),draft=state.draft;
    if(!draft||!bridge||!model)return;
    if(!model.admin||!model.online){
      draft.message='Solo Administración conectada puede revisar y crear programaciones.';
      draft.messageKind='error';render();return;
    }
    if(String(model.warehouseId)!==String(draft.warehouseId)){
      draft.message='Vuelve a seleccionar el almacén del borrador.';
      draft.messageKind='error';render();return;
    }
    if(!isComplete(draft)){
      draft.message='Selecciona una persona activa como responsable de toda la jornada antes de revisar.';
      draft.messageKind='error';render();return;
    }
    const before=signature(draft);
    draft.message='Consultando jornadas y responsables visibles…';
    draft.messageKind='';renderDraftPanel(model);
    try{
      const result=await bridge.previewDraft({
        warehouseId:draft.warehouseId,
        startDate:draft.startDate,
        days:draft.days,
        responsableId:draft.responsableId,
        schedule:draft.schedule
      });
      if(!state.draft||signature(state.draft)!==before)return;
      draft.validated=result.valid===true;
      draft.validatedSignature=draft.validated?before:'';
      draft.conflicts=result.conflicts||[];
      draft.validationNote=readableMessage(result.note,'El servidor validará de nuevo antes de guardar.');
      draft.message=draft.validated
        ?'Revisión sin conflictos visibles. El servidor volverá a validar al confirmar.'
        :'Se encontraron conflictos. Corrige los días marcados y vuelve a revisar.';
      draft.messageKind=draft.validated?'ok':'error';
    }catch(error){
      draft.validated=false;draft.validatedSignature='';
      draft.message=readableMessage(error,'No se pudo revisar la programación.');
      draft.messageKind='error';
    }
    render();
  }

  async function runCreate(button){
    const bridge=api(),model=snapshot(),draft=state.draft;
    if(!draft||!bridge||!model||!model.admin||!model.online)return;
    if(!draft.validated||draft.validatedSignature!==signature(draft)){
      draft.message='Primero pulsa «Revisar conflictos».';
      draft.messageKind='error';render();return;
    }
    if(!isComplete(draft)){
      draft.message='Selecciona una persona activa como responsable de toda la jornada.';
      draft.messageKind='error';render();return;
    }
    button.disabled=true;button.textContent='Validando y creando…';
    const before=signature(draft);
    try{
      const result=await bridge.createDraft({
        warehouseId:draft.warehouseId,
        startDate:draft.startDate,
        days:draft.days,
        responsableId:draft.responsableId,
        schedule:draft.schedule
      },button);
      if(!state.draft)return;
      if(result&&result.ok){
        state.draft=null;
        state.movementCache.clear();
        announce('La programación fue confirmada y guardada por el servidor.','ok');
        await bridge.selectDate(draft.startDate);
        render();
      }else{
        draft.validated=false;draft.validatedSignature='';
        draft.conflicts=result&&result.validation&&result.validation.conflicts||[];
        draft.message=readableMessage(result&&result.message,'El servidor no confirmó la creación. El borrador se conserva.');
        draft.messageKind='error';render();
      }
    }catch(error){
      draft.validated=false;draft.validatedSignature='';
      draft.message=readableMessage(error,'No se pudo crear la programación. El borrador se conserva.');
      draft.messageKind='error';render();
    }
  }

  function movementTypeInfo(type){
    const value=String(type||'').toLowerCase();
    if(value.includes('compra'))return {icon:'🛒',name:'Compras'};
    if(value.includes('venta'))return {icon:'🧾',name:'Ventas'};
    if(value.includes('transferencia'))return {icon:'🔄',name:'Transferencias'};
    if(value.includes('merma'))return {icon:'⚠️',name:'Mermas'};
    if(value.includes('baja'))return {icon:'🗑️',name:'Bajas'};
    if(value.includes('vale'))return {icon:'📦',name:'Vales'};
    if(value.includes('gasto'))return {icon:'💸',name:'Gastos'};
    if(value.includes('reinversion'))return {icon:'♻️',name:'Reinversiones'};
    if(value.includes('entrega')||value.includes('dinero'))return {icon:'💰',name:'Efectivo'};
    return {icon:'•',name:String(type||'Otros')};
  }
  function renderMovementPanel(model){
    const host=$('bc7-visual-activity');
    if(!host)return;
    const row=(model.selectedRows||[]).find(item=>item&&item.sesion_id&&item.trabaja!==false);
    if(!row){
      host.innerHTML='<div class="bc7-vp-section-kicker">ACTIVIDAD REAL</div><p class="bc7-vp-muted">El día seleccionado no tiene una sesión laborable vinculada, por lo que no se muestran movimientos.</p>';
      return;
    }
    const sessionId=String(row.sesion_id),cached=state.movementCache.get(sessionId);
    if(!cached){
      host.innerHTML='<div class="bc7-vp-section-kicker">ACTIVIDAD REAL · '+esc(humanDate(row.fecha))+'</div><p class="bc7-vp-muted">Consultando movimientos atribuidos a esta sesión…</p>';
      if(state.movementLoading.has(sessionId))return;
      state.movementLoading.add(sessionId);
      const request=++state.movementRequest;
      api().loadMovements(sessionId).then(rows=>{
        state.movementCache.set(sessionId,Array.isArray(rows)?rows:[]);
      }).catch(error=>{
        state.movementCache.set(sessionId,{error:String(error&&error.message||error||'No se pudieron consultar los movimientos.')});
      }).finally(()=>{
        state.movementLoading.delete(sessionId);
        const current=snapshot();
        const selected=(current&&current.selectedRows||[]).some(item=>String(item.sesion_id||'')===sessionId);
        if(selected&&request<=state.movementRequest)renderMovementPanel(current);
      });
      return;
    }
    host.innerHTML='<div class="bc7-vp-section-kicker">ACTIVIDAD REAL · '+esc(humanDate(row.fecha))+'</div>';
    if(!Array.isArray(cached)){
      host.innerHTML+='<p class="bc7-vp-status error">'+esc(cached.error)+'</p>';
      return;
    }
    if(!cached.length)host.innerHTML+='<p class="bc7-vp-muted">No hay movimientos atribuidos a esta sesión.</p>';
    else{
      const groups=new Map();
      cached.forEach(item=>{
        const info=movementTypeInfo(item.tipo);
        const key=String(item.tipo||'otro');
        const entry=groups.get(key)||{info,count:0};
        entry.count++;groups.set(key,entry);
      });
      host.innerHTML+='<div class="bc7-vp-movement-groups">'+Array.from(groups.entries()).map(([key,entry])=>
        '<span class="bc7-vp-movement-amulet" title="'+esc(key)+'">'+entry.info.icon+' '+esc(entry.info.name)+' <small>'+entry.count+'</small></span>'
      ).join('')+'</div>';
      host.innerHTML+='<div class="bc7-vp-movement-list">'+cached.slice(0,16).map(item=>
        '<div class="bc7-vp-movement-item"><span>'+esc(item.producto||item.tipo||'Movimiento')+'<small>'+esc(item.tipo||'')+' · '+esc(item.usuario||'')+'</small></span><span class="bc7-vp-movement-value">'+(item.cantidad==null?'':esc(item.cantidad))+'</span></div>'
      ).join('')+'</div>';
      if(cached.length>16)host.innerHTML+='<p class="bc7-vp-muted">Se muestran 16 de '+cached.length+' movimientos.</p>';
    }
    host.innerHTML+='<button type="button" class="bc7-btn" data-bc7-vp-open-session="'+esc(sessionId)+'">Abrir detalle de esta jornada</button>';
    host.innerHTML+='<p class="bc7-vp-muted">Amuletos informativos. Consultarlos no cambia inventario, caja ni atribuciones.</p>';
  }

  function renderHistoryPanel(model){
    const host=$('bc7-visual-history-panel');if(!host)return;
    const periods=(model.historyRows||[]).slice().sort((a,b)=>String(b.fecha||'').localeCompare(String(a.fecha||'')));
    const heading='<div class="bc7-vp-section-kicker">HISTORIAL DE JORNADAS</div><p class="bc7-vp-muted">Períodos completados, cerrados o con cierre operativo. La aprobación del Turno maestro se muestra por separado.</p>';
    if(!periods.length){host.innerHTML=heading+'<p class="bc7-vp-muted">No hay jornadas finalizadas en el mes y almacén seleccionados.</p>';return;}
    host.innerHTML=heading+'<div class="bc7-vp-history-list">'+periods.slice(0,10).map(period=>{
      const rows=period._periodRows||[];
      const record=rows.find(row=>row.sesion_id&&['COMPLETADA','CERRADA','CERRADO','CERRADA_OPERATIVAMENTE','CANCELADA','CANCELADO'].includes(String(row.sesion_estado||row.estado||'').toUpperCase()))||rows[0]||period;
      const sessionId=record.sesion_id||'',status=String(record.sesion_estado||record.estado||'').toUpperCase();
      const master=String(record.turno_estado_maestro||record.turno_estado||'').toUpperCase();
      const stateLabel=master==='CERRADO'?'Aprobada y cerrada':status==='CERRADA_OPERATIVAMENTE'?'Cierre operativo · cuadre pendiente':
        status==='COMPLETADA'?'Completada · cierre maestro por verificar':
        ['CANCELADA','CANCELADO'].includes(status)?'Cancelada':'Finalizada';
      const start=String(period.fecha||'').slice(0,10),end=String(period.fecha_fin||period.fecha||'').slice(0,10);
      const range=humanDate(start)+(end>start?' – '+humanDate(end):'');
      const person=period._responsibleLabel||'Responsable no disponible';
      return '<article class="bc7-vp-history-item"><div><strong>'+esc(range)+' · '+esc(warehouseName(model,period.almacen_id))+'</strong><small>'+esc(person)+' · '+Number(period._periodDays||rows.length||1)+' día(s) · '+esc(stateLabel)+'</small></div>'+
        (sessionId?'<button type="button" class="bc7-btn" data-bc7-vp-history-open="'+esc(sessionId)+'">Ver</button>':'')+'</article>';
    }).join('')+'</div>'+(periods.length>10?'<p class="bc7-vp-muted">Se muestran 10 de '+periods.length+' jornadas. Cambia de mes para consultar otros períodos.</p>':'');
  }
  function ensureSecondaryPanels(){
    const side=$('bc7-visual-calendar-side');
    if(!side)return;
    const createDisclosure=(node,title,key,anchor)=>{
      if(!node||node.closest('details[data-bc7-disclosure="'+key+'"]'))return null;
      const details=document.createElement('details');
      details.className='bc7-vp-disclosure';
      details.dataset.bc7Disclosure=key;
      const summary=document.createElement('summary');
      summary.textContent=title;
      const body=document.createElement('div');
      body.className='bc7-vp-disclosure-body';
      side.insertBefore(details,anchor||node);
      details.append(summary,body);
      body.appendChild(node);
      if(key==='activity'){
        details.addEventListener('toggle',()=>{
          if(details.open){
            const current=snapshot();
            if(current)renderMovementPanel(current);
          }
        });
      }
      return details;
    };
    const detail=$('bc7-calendar-detail');
    if(detail&&!detail.closest('details[data-bc7-disclosure="selected-day"]')){
      const heading=detail.previousElementSibling;
      const inspectorHeading=heading&&heading.classList.contains('bc7-visual-calendar-side-title')&&
        !heading.classList.contains('bc7-visual-calendar-side-heading')?heading:null;
      const disclosure=createDisclosure(detail,'Jornada seleccionada','selected-day',inspectorHeading||detail);
      if(disclosure&&inspectorHeading)inspectorHeading.remove();
    }
    createDisclosure($('bc7-visual-activity'),'Actividad y movimientos','activity');
    createDisclosure($('bc7-visual-history-panel'),'Historial de jornadas','history');
    createDisclosure(side.querySelector('.bc7-visual-calendar-legend'),'Leyenda de estados','legend');
    createDisclosure(side.querySelector('.bc7-visual-calendar-create'),'Otras acciones','extra-actions');
  }

  function render(){
    const model=snapshot();
    if(!model)return;
    const context=$('bc7-vp-day-context');
    if(context&&(context.dataset.date!==model.selectedDate||context.dataset.warehouse!==String(model.warehouseId||'')||context.dataset.viewer!==String(model.viewerId||'')||context.dataset.admin!==String(!!model.admin)||model.calendarLoading||model.calendarError)){context.hidden=true;dayReadSequence++;}
    if(!model.admin){state.draft=null;state.staffPickerOpen=false;state.placementMode=null;}
    if(!model.online&&state.draft){state.draft.validated=false;state.draft.validatedSignature='';}
    ensureStyles();
    ensureSecondaryPanels();
    renderToolbox(model);
    renderDraftPanel(model);
    renderDraftSegments(model);
    const activity=$('bc7-visual-activity');
    const activityDisclosure=activity&&activity.closest('details[data-bc7-disclosure="activity"]');
    if(!activityDisclosure||activityDisclosure.open)renderMovementPanel(model);
    renderHistoryPanel(model);
  }
  function createTransfer(event,type){
    const data=event&&event.dataTransfer;
    if(!data)return;
    try{
      data.effectAllowed=type==='staff'||type==='new'?'copy':'move';
      data.setData(MIME,type);
      data.setData('text/plain','bc7-visual-planner:'+type);
    }catch(_){}
  }
  function clearDrag(){
    const source=state.drag&&state.drag.sourceElement;
    if(source&&source.classList)source.classList.remove('bc7-vp-drag-source');
    state.drag=null;
    document.querySelectorAll('.bc7-vp-drag-source').forEach(node=>node.classList.remove('bc7-vp-drag-source'));
    clearGhost();
  }
  function onDragStart(event){
    const target=event.target&&event.target.closest?event.target.closest('[data-bc7-vp-tool],[data-bc7-vp-staff],[data-bc7-vp-resize],[data-bc7-vp-draft-move],[data-bc7-vp-draft-segment]'):null;
    if(!target)return;
    if(target.hasAttribute('data-bc7-vp-tool')){
      state.drag={type:'new'};createTransfer(event,'new');
    }else if(target.hasAttribute('data-bc7-vp-staff')){
      state.drag={type:'staff',staffId:target.getAttribute('data-bc7-vp-staff')};createTransfer(event,'staff');
    }else if(target.hasAttribute('data-bc7-vp-resize')){
      state.drag={type:'resize-'+target.getAttribute('data-bc7-vp-resize')};createTransfer(event,state.drag.type);
    }else if(target.hasAttribute('data-bc7-vp-draft-move')||target.hasAttribute('data-bc7-vp-draft-segment')){
      state.drag={type:'move'};createTransfer(event,'move');
    }else return;
    const source=target.closest('[data-bc7-vp-draft-segment],[data-bc7-vp-tool],[data-bc7-vp-staff]')||target;
    state.drag.sourceElement=source;
    source.classList.add('bc7-vp-drag-source');
    event.stopPropagation();
  }
  function onDragOver(event){
    if(!state.drag)return;
    const cell=event.target&&event.target.closest?event.target.closest('#bc7-month-board .bc7-month-day[data-date]'):null;
    const slot=event.target&&event.target.closest?event.target.closest('[data-bc7-vp-day-slot]'):null;
    if(!cell&&!slot)return;
    event.preventDefault();
    if(event.dataTransfer)event.dataTransfer.dropEffect=state.drag.type==='staff'||state.drag.type==='new'?'copy':'move';
    const model=snapshot();
    if(state.drag.type==='staff'){
      const date=(cell&&cell.dataset.date)||(slot&&state.draft?addDays(state.draft.startDate,Number(slot.dataset.bc7VpDaySlot)):'');
      const index=state.draft&&isoDate(date)?dayDelta(state.draft.startDate,date):-1;
      const key='staff:'+date;
      if(state.drag.lastTargetKey===key)return;
      state.drag.lastTargetKey=key;
      clearGhost();
      if(index>=0&&index<state.draft.days){
        for(let day=0;day<state.draft.days;day++){
          const target=$('bc7-month-board')?.querySelector('[data-date="'+addDays(state.draft.startDate,day)+'"]');
          if(target)target.classList.add('bc7-vp-drop-target');
        }
      }
      return;
    }
    if(cell){
      const key=String(state.drag.type||'')+':'+String(cell.dataset.date||'');
      if(state.drag.lastTargetKey!==key){state.drag.lastTargetKey=key;renderGhost(model,cell.dataset.date);}
    }
  }
  function onDrop(event){
    if(!state.drag)return;
    const cell=event.target&&event.target.closest?event.target.closest('#bc7-month-board .bc7-month-day[data-date]'):null;
    const slot=event.target&&event.target.closest?event.target.closest('[data-bc7-vp-day-slot]'):null;
    if(!cell&&!slot)return;
    event.preventDefault();event.stopPropagation();
    const date=(cell&&cell.dataset.date)||(slot&&state.draft?addDays(state.draft.startDate,Number(slot.dataset.bc7VpDaySlot)):'');
    const drag=state.drag;
    if(drag.type==='new'){
      newDraft(date,snapshot());
    }else if(drag.type==='staff'){
      if(assignStaff(date,drag.staffId))render();
      else announce('Suelta a la persona en un día del borrador.','error');
    }else if(['move','resize-start','resize-end'].includes(drag.type)){
      if(adjustRange(drag.type,date))render();
      else announce('El rango debe durar entre 2 y 31 días y no puede comenzar en el pasado.','error');
    }
    clearDrag();
    renderDraftSegments(snapshot());
  }
  function onDragEnd(){
    if(state.drag||document.querySelector('.bc7-vp-drag-source')){
      clearDrag();
      renderDraftSegments(snapshot());
    }
  }
  function cancelDraftTouchGesture(){
    const gesture=state.touchDraftGesture;
    if(gesture&&gesture.timer)clearTimeout(gesture.timer);
    if(gesture&&gesture.segment)gesture.segment.classList.remove('is-pressing','is-grabbed');
    state.touchDraftGesture=null;
    if(state.drag&&state.drag.touch)clearDrag();
  }
  function onDraftTouchStart(event){
    const segment=event.target&&event.target.closest?event.target.closest('[data-bc7-vp-draft-segment]'):null;
    if(!segment||!state.draft||!['touch','pen'].includes(String(event.pointerType||'')))return;
    cancelDraftTouchGesture();
    const gesture={segment,pointerId:event.pointerId,index:Number(segment.dataset.bc7VpDraftSegment||1),startX:event.clientX,startY:event.clientY,targetStart:state.draft.startDate,grabbed:false,timer:null};
    state.touchDraftGesture=gesture;segment.classList.add('is-pressing');
    gesture.timer=setTimeout(()=>{
      if(state.touchDraftGesture!==gesture)return;
      gesture.grabbed=true;segment.classList.remove('is-pressing');segment.classList.add('is-grabbed');
      state.drag={type:'move',touch:true};state.touchDraftSuppressClickUntil=Date.now()+900;
      renderGhost(snapshot(),gesture.targetStart);
      const status=$('bc7-vp-gesture-status');
      if(status)status.textContent='Jornada tomada. Mueve el dedo a otra fecha; se desplazará el período completo de '+state.draft.days+' días.';
    },420);
  }
  function onDraftTouchMove(event){
    const gesture=state.touchDraftGesture;
    if(!gesture||event.pointerId!==gesture.pointerId)return;
    if(!gesture.grabbed){if(Math.hypot(event.clientX-gesture.startX,event.clientY-gesture.startY)>12)cancelDraftTouchGesture();return;}
    event.preventDefault();
    const under=document.elementFromPoint?document.elementFromPoint(event.clientX,event.clientY):event.target;
    const cell=under&&under.closest?under.closest('#bc7-month-board .bc7-month-day[data-date]'):null;
    if(!cell)return;
    const date=String(cell.dataset.date||''),nextStart=addDays(date,1-gesture.index);
    if(!nextStart||gesture.targetStart===nextStart)return;
    gesture.targetStart=nextStart;renderGhost(snapshot(),nextStart);
  }
  function onDraftTouchCancel(event){
    const gesture=state.touchDraftGesture;
    if(!gesture||event.pointerId!==gesture.pointerId)return;
    cancelDraftTouchGesture();
  }
  function onDraftTouchEnd(event){
    const gesture=state.touchDraftGesture;
    if(!gesture||event.pointerId!==gesture.pointerId)return;
    if(gesture.timer)clearTimeout(gesture.timer);
    const grabbed=gesture.grabbed,target=gesture.targetStart;
    if(gesture.segment)gesture.segment.classList.remove('is-pressing','is-grabbed');
    state.touchDraftGesture=null;
    if(!grabbed)return;
    event.preventDefault();state.touchDraftSuppressClickUntil=Date.now()+900;
    if(target!==state.draft.startDate&&adjustRange('move',target)){
      clearDrag();render();announce('Período completo desplazado en el borrador. No se ha guardado una programación real.','ok');
    }else{
      clearDrag();renderDraftSegments(snapshot());
      if(target===state.draft.startDate)announce('No cambió la fecha del período.','');
      else announce('No se puede mover el período a esa fecha.','error');
    }
  }
  async function refreshStaffPicker(){
    if(state.staffRefreshPending||!state.draft)return;
    const refresh=window.__BC7_JORNADA__?.refreshResponsibleStaff;
    if(typeof refresh!=='function'){state.staffRefreshError='No se pudo consultar la lista. Recarga Jornada.';render();return;}
    state.staffRefreshPending=true;state.staffRefreshError='';render();
    try{await refresh();if(!(snapshot()?.staff||[]).length)state.staffRefreshError='No hay responsables disponibles. Reintenta con conexión.';}
    catch(error){state.staffRefreshError=readableMessage(error,'No se pudo cargar la lista.');}
    finally{state.staffRefreshPending=false;render();}
  }
  function onClick(event){
    const picker=event.target?.closest?.('[data-bc7-vp-picker-toggle],[data-bc7-vp-picker-person],[data-bc7-vp-refresh-staff]');
    if(picker&&state.draft){
      event.preventDefault();
      if(picker.hasAttribute('data-bc7-vp-picker-toggle')){
        state.staffPickerOpen=!state.staffPickerOpen;render();
        if(state.staffPickerOpen&&!(snapshot()?.staff||[]).length)refreshStaffPicker();
      }else if(picker.hasAttribute('data-bc7-vp-refresh-staff'))refreshStaffPicker();
      else {const id=picker.dataset.bc7VpPickerPerson;if((snapshot()?.staff||[]).some(person=>String(person.id)===String(id))&&assignStaff(state.draft.startDate,id)){state.staffPickerOpen=false;render();}}
      return;
    }
    const toggle=event.target&&event.target.closest?event.target.closest('[data-bc7-vp-tools-toggle]'):null;
    if(toggle){event.preventDefault();setToolsOpen(!document.querySelector('.bc7-visual-calendar-layout')?.classList.contains('is-tools-open'));return;}
    const closeTools=event.target&&event.target.closest?event.target.closest('[data-bc7-vp-tools-close]'):null;
    if(closeTools){event.preventDefault();setToolsOpen(false);return;}
    const armedCell=state.placementMode==='new'&&event.target&&event.target.closest?event.target.closest('#bc7-month-board .bc7-month-day[data-date]'):null;
    if(armedCell){
      event.preventDefault();event.stopPropagation();event.stopImmediatePropagation();
      const date=String(armedCell.dataset.date||'');
      state.placementMode=null;setPlacementHint('',false);
      if(newDraft(date,snapshot())){
        setToolsOpen(true);
        announce('Fecha elegida. Ahora toca el nombre de la responsable; quedará asignada a todos los días del período.','');
      }
      return;
    }
    const shift=event.target&&event.target.closest?event.target.closest('[data-bc7-vp-shift]'):null;
    if(shift){
      event.preventDefault();
      const offset=Number(shift.getAttribute('data-bc7-vp-shift')||0);
      const target=state.draft?addDays(state.draft.startDate,offset):'';
      if(!adjustRange('move',target))announce('No se puede mover la jornada a esa fecha.','error');
      else render();
      return;
    }
    const staff=event.target&&event.target.closest?event.target.closest('[data-bc7-vp-staff]'):null;
    if(staff){
      event.preventDefault();
      if(!state.draft){announce('Primero selecciona Nueva jornada y después toca una fecha del calendario.','error');return;}
      if(assignStaff(state.draft.startDate,staff.getAttribute('data-bc7-vp-staff'))){
        state.placementMode=null;setToolsOpen(false);render();
        const selected=state.draft.startDate;
        const cell=document.querySelector('#bc7-month-board .bc7-month-day[data-date="'+selected+'"] .bc7-month-date');
        if(cell&&typeof cell.focus==='function')cell.focus();
      }
      return;
    }
    const tool=event.target&&event.target.closest?event.target.closest('[data-bc7-vp-tool="new"]'):null;
    if(tool){
      event.preventDefault();
      if(usesTouchPlacement()){
        state.placementMode='new';
        setPlacementHint('Nueva jornada seleccionada. Cierra el panel y toca en el calendario el día donde comienza.',true);
        setToolsOpen(false);
      }else newDraft(snapshot()?.selectedDate||today(),snapshot());
      return;
    }
    const segment=event.target&&event.target.closest?event.target.closest('[data-bc7-vp-draft-segment]'):null;
    if(segment){const model=snapshot();if(model)api().selectDate(addDays(state.draft.startDate,Number(segment.dataset.bc7VpDraftSegment)-1));return;}
    const preview=event.target&&event.target.closest?event.target.closest('[data-bc7-vp-preview]'):null;
    if(preview){event.preventDefault();runPreview();return;}
    const create=event.target&&event.target.closest?event.target.closest('[data-bc7-vp-create]'):null;
    if(create){event.preventDefault();runCreate(create);return;}
    const discard=event.target&&event.target.closest?event.target.closest('[data-bc7-vp-discard]'):null;
    if(discard){state.draft=null;clearGhost();render();return;}
    const open=event.target&&event.target.closest?event.target.closest('[data-bc7-vp-open-session]'):null;
    const history=event.target&&event.target.closest?event.target.closest('[data-bc7-vp-history-open]'):null;
    if(history){Promise.resolve(api().openSessionMovements(history.dataset.bc7VpHistoryOpen)).catch(error=>announce(readableMessage(error,'No se pudo abrir el detalle histórico.'),'error'));return;}
    if(open){api().openSessionMovements(open.dataset.bc7VpOpenSession);return;}
  }
  function onKeyDown(event){
    if(event.key==='Escape'){
      if(document.querySelector('.bc7-visual-calendar-layout.is-tools-open')){event.preventDefault();setToolsOpen(false);return;}
      if(state.placementMode){state.placementMode=null;setPlacementHint('',false);return;}
    }
    const segment=event.target&&event.target.closest?event.target.closest('[data-bc7-vp-draft-segment]'):null;
    if(!segment||!state.draft)return;
    const offsets={ArrowRight:1,ArrowLeft:-1,ArrowDown:7,ArrowUp:-7};
    const offset=offsets[event.key];
    if(!offset)return;
    event.preventDefault();
    const draft=state.draft;
    let kind='move',targetDate=draft.startDate;
    if(event.altKey){
      kind='resize-start';
      targetDate=addDays(draft.startDate,offset);
    }else if(event.shiftKey){
      kind='resize-end';
      targetDate=addDays(draft.startDate,draft.days-1+offset);
    }else{
      kind='move';
      targetDate=addDays(draft.startDate,offset);
    }
    if(!adjustRange(kind,targetDate)){
      announce('Ese movimiento dejaría el período fuera del rango permitido de 2 a 31 días o en una fecha pasada.','error');
      return;
    }
    render();
    const first=$('[data-bc7-vp-draft-segment="1"]');
    if(first)first.focus();
    else $('[data-bc7-vp-start]')?.focus();
  }
  function onChange(event){
    const target=event.target;
    if(!state.draft||!target)return;
    if(target.matches&&target.matches('[data-bc7-vp-start]')){
      if(!isoDate(target.value)||target.value<today()){
        announce('La fecha inicial debe ser hoy o futura.','error');
        renderDraftPanel(snapshot());return;
      }
      const newEnd=addDays(target.value,state.draft.days-1);
      const count=dayDelta(target.value,newEnd)+1;
      if(count<2||count>31){announce('La duración debe mantenerse entre 2 y 31 días.','error');renderDraftPanel(snapshot());return;}
      state.draft.startDate=target.value;
      invalidate('Cambió la fecha inicial. Revisa de nuevo los conflictos.');
      render();return;
    }
    if(target.matches&&target.matches('[data-bc7-vp-days]')){
      const count=Number(target.value);
      if(!Number.isInteger(count)||count<2||count>31){announce('La duración debe estar entre 2 y 31 días.','error');renderDraftPanel(snapshot());return;}
      state.draft.days=count;normalizeSchedule(state.draft);
      invalidate('Cambió la duración. Revisa de nuevo los conflictos.');
      render();return;
    }
    if(target.matches&&target.matches('[data-bc7-vp-period-responsible]')){
      state.draft.responsableId=target.value||null;
      target.blur();state.staffPickerOpen=false;
      normalizeSchedule(state.draft);
      invalidate('Cambió la responsable de toda la jornada. Revisa de nuevo los conflictos.');
      render();
    }
  }


  // Calendar day inspector: preserve existing chip drag and explicit write confirmation.
  let dayPress=null, dayClickBlock=0, dayReadSequence=0;
  function dayCell(target){
    const cell=target?.closest?.('#bc7-month-board .bc7-month-day[data-date]');
    if(!cell||cell.classList.contains('bc7-month-day--outside')||target.closest('[data-bc7-period-drag],[data-bc7-vp-draft-segment]'))return null;
    const modal=$('bc7-visual-calendar-modal');
    if(modal?.hidden||$('bc7-month-board')?.getAttribute('aria-busy')==='true')return null;
    return cell;
  }
  function cancelDayPress(){
    if(dayPress){clearTimeout(dayPress.timer);dayPress=null;}
  }
  function dayPointerDown(e){
    if(drawerBlocksCalendar()||e.isPrimary===false){cancelDayPress();return;}
    dayClickBlock=0;
    if(e.button!==0||e.pointerType==='mouse')return;
    const cell=dayCell(e.target);if(!cell||state.placementMode||state.drag)return;
    cancelDayPress();
    const press={id:e.pointerId,x:e.clientX,y:e.clientY,date:cell.dataset.date};
    press.timer=setTimeout(()=>{
      if(dayPress!==press)return;
      dayPress=null;dayClickBlock=Date.now()+900;
      openDayContext(press.date);
    },550);
    dayPress=press;
  }
  function dayPointerMove(e){
    if(dayPress&&e.pointerId===dayPress.id&&Math.hypot(e.clientX-dayPress.x,e.clientY-dayPress.y)>10)cancelDayPress();
  }
  function dayPointerEnd(e){if(dayPress&&e.pointerId===dayPress.id)cancelDayPress();}
  function dayContextMenu(e){
    const cell=dayCell(e.target);if(!cell)return;
    e.preventDefault();cancelDayPress();
    if(drawerBlocksCalendar())return;
    if(Date.now()<dayClickBlock||state.placementMode||state.drag)return;
    dayClickBlock=Date.now()+900;openDayContext(cell.dataset.date);
  }
  function daySuppressClick(e){
    if(drawerBlocksCalendar()&&e.target?.closest?.('.bc7-visual-calendar-main')){
      e.preventDefault();e.stopImmediatePropagation();return;
    }
    if(Date.now()<dayClickBlock&&e.target?.closest?.('#bc7-month-board')){
      e.preventDefault();e.stopImmediatePropagation();dayClickBlock=0;
    }
  }
  function dayKeyboard(e){
    if(e.key!=='ContextMenu'&&!(e.shiftKey&&e.key==='F10'))return;
    const cell=dayCell(e.target);if(!cell)return;
    e.preventDefault();e.stopImmediatePropagation();openDayContext(cell.dataset.date);
  }
  function dayRecordDate(item){
    const value=String(item.fecha_registro_real||item.fecha_registro||item.fecha||'');
    if(/^\d{4}-\d{2}-\d{2}$/.test(value))return value;
    if(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)){
      const time=new Date(value);if(!Number.isNaN(time.getTime()))return new Intl.DateTimeFormat('en-CA',{timeZone:'America/Havana',year:'numeric',month:'2-digit',day:'2-digit'}).format(time);
    }
    return /^\d{4}-\d{2}-\d{2}/.test(value)?value.slice(0,10):'';
  }
  // Cash has an explicit operational date in the existing RPC's canonical concept.
  function dayOperationalDate(item){
    const explicit=String(item.fecha_operativa||item.fecha_entrega||'');if(isoDate(explicit))return explicit;
    const cash=/^entrega_diaria(?:_|$)/.test(String(item.tipo||''))&&String(item.producto||'').match(/^Efectivo recogido\s*·\s*(\d{4}-\d{2}-\d{2})$/);
    return cash&&isoDate(cash[1])?cash[1]:'';
  }
  function dayContextHost(){
    const side=$('bc7-visual-calendar-side');if(!side)return null;
    let host=$('bc7-vp-day-context');
    if(!host){host=document.createElement('section');host.id='bc7-vp-day-context';host.className='bc7-visual-activity';host.hidden=true;side.insertBefore(host,$('bc7-visual-tools')||side.firstChild);}
    return host;
  }
  async function openDayContext(date){
    const initial=snapshot();
    if(!initial||!isoDate(date)||date.slice(0,7)!==initial.month||initial.calendarLoading||initial.calendarError)return;
    const host=dayContextHost();if(!host)return;
    api().selectDate(date);
    const model=snapshot();if(!model||model.selectedDate!==date)return;
    const seq=++dayReadSequence;
    const occupied=(model.selectedRows||[]).length>0;
    const past=date<today();
    host.hidden=false;
    host.dataset.date=date;host.dataset.warehouse=String(model.warehouseId||'');host.dataset.viewer=String(model.viewerId||'');host.dataset.admin=String(!!model.admin);
    host.innerHTML='<div class="bc7-vp-section-kicker">DÍA SELECCIONADO</div><h4>'+esc(humanDate(date))+' · '+esc(warehouseName(model,model.warehouseId))+'</h4>'+
      '<p class="bc7-vp-muted">'+(occupied?'Jornada existente':'Sin jornada visible')+'</p>'+
      (model.admin&&!occupied&&model.warehouseId?'<div class="bc7-vp-draft-actions"><button type="button" class="bc7-btn primary" data-bc7-vp-day-action="'+(past?'retro':'new')+'">'+(past?'Agregar jornada atrasada':'Asignar jornada')+'</button><button type="button" class="bc7-btn" data-bc7-vp-day-action="'+(past?'retro':'staff')+'">Asignar dependienta</button></div>':'')+
      (occupied?'<div data-bc7-vp-day-records role="status" aria-live="polite">Consultando actividad del día…</div>':'<p class="bc7-vp-muted">No hay sesión vinculada visible. Esto no demuestra que no existan operaciones sin atribución.</p>');
    setToolsOpen(true);
    const details=$('bc7-calendar-detail')?.closest('details');if(details)details.open=occupied;
    host.scrollIntoView?.({block:'nearest'});
    if(!occupied)return;
    const ids=[...new Set(model.selectedRows.filter(r=>r&&r.sesion_id&&r.trabaja!==false).map(r=>String(r.sesion_id)))];
    const results=await Promise.allSettled(ids.map(id=>api().loadMovements(id)));
    if(seq!==dayReadSequence||snapshot()?.selectedDate!==date||String(snapshot()?.warehouseId||'')!==host.dataset.warehouse||String(snapshot()?.viewerId||'')!==host.dataset.viewer||String(!!snapshot()?.admin)!==host.dataset.admin)return;
    const list=host.querySelector('[data-bc7-vp-day-records]');if(!list)return;
    const rows=results.flatMap(result=>result.status==='fulfilled'&&Array.isArray(result.value)?result.value:[]);
    const day=rows.filter(item=>(dayOperationalDate(item)||dayRecordDate(item))===date),other=rows.length-day.length;
    const renderRecord=item=>'<div class="bc7-vp-movement-item"><span>'+esc(item.producto||item.tipo||'Movimiento')+'<small>'+esc(item.tipo||'')+' · Fecha servidor: '+esc(item.fecha_registro_real||item.fecha_registro||item.fecha||'')+(dayOperationalDate(item)?' · Día operativo: '+esc(dayOperationalDate(item)):'')+'</small></span><span class="bc7-vp-movement-value">'+(item.costo_unitario!=null?esc(item.costo_unitario)+' CUP'+(/^(gasto|reinversion|entrega_diaria|dinero_)/.test(String(item.tipo||''))?'':'/u'):'')+(item.cantidad!=null?' · '+esc(item.cantidad):'')+'</span></div>';
    const grouped=new Map();
    day.forEach(item=>{const info=movementTypeInfo(item.tipo),group=grouped.get(info.name)||{info,rows:[]};group.rows.push(item);grouped.set(info.name,group);});
    const failed=results.filter(r=>r.status==='rejected').length;
    list.innerHTML='<p class="bc7-vp-muted">Actividad atribuida a las sesiones visibles. El efectivo diario usa su fecha operativa cuando está disponible; los demás registros usan la fecha que devuelve el servidor (puede ser de revisión, no de operación). No equivale al total del período.</p>'+
      (failed?'<p class="bc7-vp-status error">Consulta '+(failed===results.length?'no disponible':'parcial')+': no se pudo consultar '+failed+' sesión(es).</p>':'')+
      (day.length?Array.from(grouped.values()).map(g=>'<details class="bc7-vp-disclosure" open><summary>'+esc(g.info.name)+' · '+g.rows.length+'</summary><div class="bc7-vp-disclosure-body">'+g.rows.map(renderRecord).join('')+'</div></details>').join(''):!ids.length?'<p class="bc7-vp-muted">Todavía no hay una sesión laborable vinculada.</p>':failed===results.length?'<p class="bc7-vp-muted">No se puede confirmar si existen registros.</p>':'<p class="bc7-vp-muted">No hay registros fechados en este día entre las sesiones consultadas.</p>')+
      (other?'<details class="bc7-vp-disclosure"><summary>Otros registros del período · '+other+'</summary><div class="bc7-vp-disclosure-body"><p class="bc7-vp-muted">Estos registros tienen otra fecha o no tienen fecha verificable. No se suman a este día.</p>'+rows.filter(item=>(dayOperationalDate(item)||dayRecordDate(item))!==date).map(renderRecord).join('')+'</div></details>':'')+
      '<button type="button" class="bc7-btn" data-bc7-vp-day-refresh>Actualizar actividad</button>';
  }
  async function handleDayAction(event){
    const refresh=event.target?.closest?.('[data-bc7-vp-day-refresh]');if(refresh){event.preventDefault();event.stopImmediatePropagation();const context=$('bc7-vp-day-context');if(context&&!context.hidden)await openDayContext(context.dataset.date);return;}
    const button=event.target?.closest?.('[data-bc7-vp-day-action]');if(!button)return;
    event.preventDefault();event.stopImmediatePropagation();
    const host=$('bc7-vp-day-context'),model=snapshot(),date=host?.dataset.date;
    if(!model?.admin||!date||model.selectedDate!==date||String(model.warehouseId||'')!==host.dataset.warehouse||model.selectedRows?.length||model.calendarLoading||model.calendarError)return;
    if(button.dataset.bc7VpDayAction==='retro'){
      if(date>=today())return;
      if(!model.online){announce('Conéctate para regularizar una jornada atrasada.','error');return;}
      if(typeof api().openRetroactive!=='function')return;
      button.disabled=true;
      try{if(await api().openRetroactive(date,model.warehouseId)!==true)throw new Error('No se pudo abrir el formulario. Actualiza el calendario e inténtalo de nuevo.');}catch(error){const p=document.createElement('p');p.className='bc7-vp-status error';p.textContent=readableMessage(error);host.appendChild(p);}
      finally{button.disabled=false;}
      return;
    }
    if(date<today())return;
    if(newDraft(date,model)){host.hidden=true;setToolsOpen(true);$('bc7-visual-draft-panel')?.scrollIntoView?.({block:'start'});}
  }

  function attach(){
    if(state.attached||!api())return;
    state.attached=true;
    ensureStyles();
    window.addEventListener('bc7:visual-calendar-updated',()=>{
      const active=document.activeElement,host=$('bc7-visual-draft-panel');
      if(active&&host?.contains(active)&&active.matches('select,input,textarea'))return;
      render();
    });
    document.addEventListener('pointerdown',dayPointerDown,{passive:true});
    document.addEventListener('pointermove',dayPointerMove,{passive:true});
    document.addEventListener('pointerup',dayPointerEnd,{passive:true});
    document.addEventListener('pointercancel',dayPointerEnd,{passive:true});
    document.addEventListener('scroll',cancelDayPress,true);
    document.addEventListener('contextmenu',dayContextMenu,true);
    document.addEventListener('click',daySuppressClick,true);
    document.addEventListener('click',handleDayAction,true);
    document.addEventListener('keydown',dayKeyboard,true);
    document.addEventListener('dragstart',onDragStart);
    document.addEventListener('dragover',onDragOver);
    document.addEventListener('drop',onDrop);
    document.addEventListener('dragend',onDragEnd);
    document.addEventListener('click',onClick);
    document.addEventListener('pointerdown',onDraftTouchStart,{passive:true});
    document.addEventListener('pointermove',onDraftTouchMove,{passive:false});
    document.addEventListener('pointerup',onDraftTouchEnd,{passive:false});
    document.addEventListener('pointercancel',onDraftTouchCancel,{passive:false});
    document.addEventListener('keydown',onKeyDown);
    document.addEventListener('change',onChange);
    render();
  }
  window.__BC7_VISUAL_CLOSE_TOOLS__=()=>setToolsOpen(false);
  window.__BC7_VISUAL_PLANNER_ATTACH__=attach;
  if(api())attach();
})();