/* BattleCruiser — mandatory Jornada price-change count gate. */
(function () {
  'use strict';
  if (window.__BC_JORNADA_PRICE_CHANGES__) return;
  window.__BC_JORNADA_PRICE_CHANGES__ = true;

  const STYLE_ID = 'bc-jpc-style';
  const MODAL_ID = 'bc-jpc-owner-modal';
  const GATE_ID = 'bc-jpc-attendant-gate';
  const NOTICE_ID = 'bc-jpc-prestart-notice';
  let contexts = [];
  let scheduledRows = [];
  let currentGate = null;
  let refreshing = false;
  let pendingRevision = 0;
  let ownerBusy = false;
  let ownerActionAvailable = false;
  let availabilityRequest=0, verifiedOwner='';
  function ownerId(){
    return String(window.bcCurrentRefreshOwnerId?.() || (typeof _usuarioActualId!=='undefined' && _usuarioActualId) || '');
  }
  let workerBusy = false;
  let ownerStep = 1;
  let ownerViewportListener;
  let ownerSelectedIds = Object.create(null);
  let ownerDraftValues = Object.create(null);
  let priorBodyOverflow = '';

  function getDbClient() {
    try {
      if (typeof client !== 'undefined' && client && typeof client.rpc === 'function') return client;
      if (window.client && typeof window.client.rpc === 'function') return window.client;
      if (typeof window.supabaseClient !== 'undefined' && window.supabaseClient && typeof window.supabaseClient.rpc === 'function') return window.supabaseClient;
    } catch (_) {}
    return null;
  }

  function authReady() { const guard = window.__BC_AUTH_REQUEST_GUARD__; return !!(guard && guard.isAuthenticated()); }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function money(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '—';
    try { return new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2 }).format(n); }
    catch (_) { return String(n); }
  }

  function messageNumber(value) {
    return String(Number(value)).replace('.', ',');
  }

  function priceNotice(products, changes) {
    return '🍋Cambios de precio🍋\n\n' + changes.map(function(change) {
      const item = products.find(function(p) { return String(p.producto_id) === String(change.producto_id); });
      return '- ' + item.nombre + ' $' + messageNumber(change.precio_nuevo);
    }).join('\n') + '\n\nEn espera el mensaje de seguimiento de este cambio de precio';
  }

  function countNotice(products, counts) {
    return '🪢Seguimiento 🪢\n' + counts.map(function(count) {
      const item = products.find(function(p) { return String(p.producto_id) === String(count.producto_id); });
      return item.nombre + '.....' + messageNumber(count.cantidad) + ' a ' + messageNumber(item.precio_nuevo) + '$';
    }).join('\n');
  }

  function showShareMessage(message) {
    try {
      const id = 'bc-jpc-share-message';
      document.getElementById(id)?.remove();
      const panel = document.createElement('div');
      panel.id = id;
      panel.className = 'bc165-overlay';
      panel.style.zIndex = '2147483000';
      panel.innerHTML = '<section class="bc-jpc-dialog bc165-modal" role="dialog" aria-modal="true" aria-label="Compartir mensaje registrado">' +
        '<header class="bc165-head"><div><h3>Operación guardada</h3><p>Comparte el mensaje en el grupo de trabajo. El envío es manual.</p></div></header>' +
        '<div class="bc-jpc-body"><textarea readonly aria-label="Mensaje para WhatsApp" rows="10" style="width:100%;font:inherit"></textarea><p role="status" class="bc-jpc-status"></p></div>' +
        '<footer class="bc-jpc-actions"><button type="button" class="bc-jpc-btn" data-share-close>Continuar</button><button type="button" class="bc-jpc-btn" data-share-copy>Copiar mensaje</button><a class="bc-jpc-btn primary" target="_blank" rel="noopener noreferrer" data-share-wa>Abrir WhatsApp</a></footer></section>';
      panel.querySelector('textarea').value = message;
      panel.querySelector('[data-share-wa]').href = 'https://wa.me/?text=' + encodeURIComponent(message);
      panel.querySelector('[data-share-copy]').addEventListener('click', async function() {
        const field = panel.querySelector('textarea');
        try { await navigator.clipboard.writeText(message); panel.querySelector('[role=status]').textContent = 'Mensaje copiado.'; }
        catch (_) { field.focus(); field.select(); panel.querySelector('[role=status]').textContent = 'Selecciona y copia el mensaje manualmente.'; }
      });
      panel.querySelector('[data-share-close]').addEventListener('click', function() { panel.remove(); });
      document.body.appendChild(panel);
      panel.querySelector('[data-share-wa]').focus();
    } catch (_) {
      window.prompt('Operación guardada. Copia este mensaje para WhatsApp:', message);
    }
  }

  function normalizeProductSearchText(value) {
    return String(value == null ? '' : value)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLocaleLowerCase()
      .trim();
  }

  function rpc(name, params) {
    const db = getDbClient();
    if (!db) return Promise.reject(new Error('La conexión de BattleCruiser aún no está preparada.'));
    if (!navigator.onLine) return Promise.reject(new Error('Conéctate a Internet para realizar esta operación.'));
    return db.rpc(name, params || {}).then(function (response) {
      if (response && response.error) throw response.error;
      return response ? response.data : null;
    });
  }

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = [
      '.bc-jpc-body{padding:14px 16px;overflow:auto;min-height:0}',
      '.bc-jpc-dialog{width:min(760px,100%);max-height:min(88dvh,820px);display:flex;flex-direction:column}',
      '.bc-jpc-step-label{font-size:10px;font-weight:750;letter-spacing:.06em;color:var(--gold,#d2ad68);margin:12px 0 7px}',
      '#bc-jpc-owner-modal.bc-jpc-keyboard{inset:var(--bc-jpc-viewport-top,0px) 0 auto;height:var(--bc-jpc-viewport-height);box-sizing:border-box;padding:4px}',
      '.bc-jpc-keyboard .bc-jpc-dialog{max-height:100%;padding:8px}',
      '.bc-jpc-keyboard .bc-jpc-body{display:flex;flex-direction:column;padding:3px 4px}',
      '.bc-jpc-keyboard .bc-jpc-body > :is(label,.bc-jpc-step-label){flex-shrink:0}',
      '.bc-jpc-keyboard .bc-jpc-summary,.bc-jpc-keyboard .bc165-head p{display:none}',
      '.bc-jpc-keyboard .bc-jpc-select-list{min-height:0;max-height:none}',
      '.bc-jpc-keyboard .bc-jpc-actions{padding:4px;flex-shrink:0}',
      '.bc-jpc-select-list{display:grid;gap:5px;max-height:min(48vh,430px);overflow:auto;overscroll-behavior:contain}',
      '.bc-jpc-select-row{display:flex;align-items:center;gap:10px;min-height:48px;padding:8px 11px;border:1px solid var(--line,rgba(255,255,255,.12));border-radius:8px;background:rgba(255,255,255,.025);cursor:pointer}',
      '.bc-jpc-select-row input{width:18px;height:18px;flex:0 0 18px;accent-color:var(--gold,#bd9a5c)}',
      '.bc-jpc-select-row span{min-width:0}.bc-jpc-select-row strong{display:block;font-size:13px}.bc-jpc-select-row small{display:block;font-size:10px;color:var(--muted,#aaa);margin-top:2px}',
      '.bc-jpc-detail-list{display:grid;gap:8px}',
      '.bc-jpc-product-heading strong{display:block;font-size:13px}.bc-jpc-product-heading small{display:block;color:var(--muted,#aaa);font-size:10.5px;margin-top:3px}',
      '.bc-jpc-body [hidden]{display:none!important}',
      '.bc-jpc-field{display:flex;flex-direction:column;gap:5px;margin:0 0 11px;font-size:12px;color:var(--muted,#c0c0c0)}',
      '.bc-jpc-field input,.bc-jpc-field select,.bc-jpc-product-fields input{width:100%;min-width:0;background:var(--input-bg,#101215);border:1px solid var(--line,rgba(255,255,255,.16));border-radius:7px;color:var(--text,#f2eee5);padding:9px;font:inherit}',
      '.bc-jpc-summary{padding:9px 11px;border-radius:8px;background:rgba(180,150,90,.09);font-size:12px;line-height:1.5;margin:8px 0 13px}',
      '.bc-jpc-search{margin:8px 0 10px}',
      '.bc-jpc-products{display:grid;gap:7px}',
      '.bc-jpc-product{display:grid;grid-template-columns:minmax(0,1fr);gap:9px;padding:11px;border:1px solid var(--line,rgba(255,255,255,.12));border-radius:9px}',
      '.bc-jpc-product-name{min-width:0}.bc-jpc-product-name strong{display:block;font-size:13px}.bc-jpc-product-name small{display:block;color:var(--muted,#aaa);font-size:11px;margin-top:2px}',
      '.bc-jpc-product-price{font-size:12px;display:flex;flex-direction:column;gap:4px;white-space:nowrap}.bc-jpc-product-price small{color:var(--muted,#aaa);font-size:10px}',
      '.bc-jpc-product-fields{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.bc-jpc-product-fields label{display:flex;flex-direction:column;gap:5px;font-size:10.5px;color:var(--muted,#aaa);min-width:0}.bc-jpc-product-fields label span{flex:auto}.bc-jpc-product-fields input{min-width:0;width:100%;padding:9px;font-size:14px}',
      '.bc-jpc-actions{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;padding:12px 16px;border-top:1px solid var(--line,rgba(255,255,255,.12))}',
      '.bc-jpc-btn{border:1px solid var(--line,rgba(255,255,255,.18));border-radius:8px;padding:10px 13px;background:transparent;color:var(--text,#f2eee5);font-weight:600;cursor:pointer}',
      '.bc-jpc-btn.primary{background:var(--gold,#a88a50);border-color:var(--gold,#a88a50);color:#171717}.bc-jpc-btn:disabled{opacity:.5;cursor:wait}',
      '.bc-jpc-status{font-size:12px;line-height:1.5;margin:8px 0;color:var(--muted,#b8b8b8)}.bc-jpc-status.error{color:#ff9d9d}.bc-jpc-status.success{color:#a4dfb6}',
      '.bc-jpc-gate .bc-jpc-dialog{width:min(620px,100%);border-color:#bd8d43}.bc-jpc-gate .bc-jpc-body{padding:16px}',
      '.bc-jpc-count-row{display:grid;grid-template-columns:minmax(0,1fr) 130px;gap:12px;align-items:center;border:1px solid var(--line,rgba(255,255,255,.14));border-radius:9px;padding:11px;margin:8px 0}',
      '.bc-jpc-count-row strong{display:block;font-size:13px}.bc-jpc-count-row small{display:block;color:var(--muted,#aaa);font-size:11px;margin-top:3px}',
      '.bc-jpc-count-row input{width:100%;background:var(--input-bg,#101215);border:1px solid var(--line,rgba(255,255,255,.18));border-radius:7px;color:var(--text,#f2eee5);padding:10px;font-size:16px}',
      '.bc-jpc-count-preview{display:block;color:#e4bf7e;font-size:10.5px;line-height:1.45;margin-top:5px}',
      '.bc-jpc-old-confirm{display:flex;align-items:flex-start;gap:8px;margin-top:9px;padding:9px 10px;border:1px solid rgba(228,191,126,.45);border-radius:8px;background:rgba(180,150,90,.09);font-size:11px;line-height:1.45;color:var(--text,#f2eee5)}',
      '.bc-jpc-old-confirm input{width:17px;height:17px;flex:0 0 17px;margin:1px 0 0;accent-color:var(--gold,#bd9a5c)}',
      '.bc-jpc-price-pair{display:flex;gap:5px;align-items:center;flex-wrap:wrap;margin-top:4px;font-size:12px}.bc-jpc-price-pair s{color:var(--muted,#aaa);opacity:.75}.bc-jpc-price-pair b{color:var(--gold,#d2ad68);font-weight:800;font-size:14px}.bc-jpc-gate .bc-jpc-count-row{gap:8px;padding:9px;margin:6px 0}.bc-jpc-gate .bc-jpc-count-preview,.bc-jpc-gate .bc-jpc-old-confirm{grid-column:1/-1;margin:0}.bc-jpc-gate .bc-jpc-status:empty{display:none}.bc-jpc-count-total{white-space:nowrap;color:var(--muted,#aaa)}',
      '.bc-jpc-count-reference{display:block;color:var(--muted,#aaa);font-size:10px;line-height:1.4;margin-top:3px}',
      '.bc-jpc-prestart-notice{position:fixed;z-index:2147482500;top:calc(env(safe-area-inset-top,0px) + 10px);left:10px;right:10px;width:min(620px,calc(100% - 20px));max-height:min(46dvh,420px);overflow:auto;box-sizing:border-box;margin:auto;padding:13px;border:1px solid #bd8d43;border-radius:12px;background:var(--stone,#171717);color:var(--text,#f2eee5);box-shadow:0 12px 40px rgba(0,0,0,.45)}',
      '.bc-jpc-prestart-notice>header,.bc-jpc-prestart-card>header{display:flex;justify-content:space-between;align-items:flex-start;gap:10px;font-size:12px}',
      '.bc-jpc-prestart-notice>header span,.bc-jpc-prestart-card>header span{font-size:10px;color:#e4bf7e;text-align:right}',
      '.bc-jpc-prestart-card{padding:9px 0;border-top:1px solid var(--line,rgba(255,255,255,.12))}',
      '.bc-jpc-prestart-card ul{list-style:none;padding:0;margin:7px 0 0;display:grid;gap:6px}',
      '.bc-jpc-prestart-card li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:3px 10px;font-size:11px}',
      '.bc-jpc-prestart-card li b{color:#e4bf7e}',
      '.bc-jpc-prestart-card li small{grid-column:1/-1;color:var(--muted,#aaa);font-size:10px}',
      '.bc-jpc-prestart-notice>p{margin:9px 0 0;font-size:11px;line-height:1.45;color:var(--muted,#ccc)}',
      '.bc-markup-selectable-list{display:grid;gap:7px;list-style:none;margin:8px 0;padding:0}',
      '.bc-markup-selectable-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(112px,140px);gap:7px;align-items:center;padding:9px 10px;border:1px solid var(--line,rgba(255,255,255,.13));border-radius:8px;background:rgba(255,255,255,.02)}',
      '.bc-markup-selectable-choice{display:flex;align-items:flex-start;gap:8px;min-width:0;cursor:pointer}',
      '.bc-markup-selectable-choice input{width:18px;height:18px;flex:0 0 18px;margin:1px 0 0;accent-color:var(--gold,#bd9a5c)}',
      '.bc-markup-selectable-choice span{display:grid;gap:3px;min-width:0}.bc-markup-selectable-choice strong{font-size:13px}.bc-markup-selectable-choice small{font-size:10px;color:var(--muted,#aaa)}',
      '.bc-markup-selectable-price{display:grid;gap:4px;font-size:10px;color:var(--muted,#aaa)}.bc-markup-selectable-price input{width:100%;min-width:0;box-sizing:border-box;padding:8px;border:1px solid var(--line,rgba(255,255,255,.18));border-radius:7px;background:var(--input-bg,#101215);color:var(--text,#f2eee5);font:inherit;font-size:14px}',
      '@media(max-width:480px){.bc-markup-selectable-row{grid-template-columns:minmax(0,1fr)}.bc-markup-selectable-price{grid-template-columns:minmax(0,1fr) 112px;align-items:center}}',
      '.bc-jpc-required{font-size:11px;color:#e4bf7e;margin:8px 0 0}',
      '@media(max-width:560px){.bc-jpc-product-fields{grid-template-columns:minmax(0,1fr)}.bc-jpc-count-row{grid-template-columns:minmax(0,1fr) 108px}.bc-jpc-body{padding:12px}.bc-jpc-actions{padding:10px 12px}.bc-jpc-actions button{flex:1 1 100%}.bc-jpc-select-list{max-height:44vh}}'
    ].join('');
    document.head.appendChild(style);
  }

  function ensureOwnerButton() {
    const tab = document.getElementById('tab-movimientos');
    if (!tab) return;
    injectStyles();
    let button = tab.querySelector('[data-bc-jpc-owner-open]');
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = 'bc165-action';
      button.setAttribute('data-bc-jpc-owner-open', '1');
      button.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v18M3 12h18"/></svg><span class="bc165-sr-only">Cambios de precio</span>';
      button.setAttribute('aria-label', 'Cambios de precio');
      button.title = 'Cambios de precio';
      const hero = tab.querySelector('.bc-m51-hero');
      let actions = hero && hero.querySelector('.bc165-actions');
      if (!actions && hero) { actions = document.createElement('div'); actions.className = 'bc165-actions'; hero.appendChild(actions); }
      if (actions) actions.appendChild(button);
      else tab.prepend(button);
      button.addEventListener('click', openOwnerModal);
    }
    const uid=ownerId(), request=++availabilityRequest;
    const publish=value=>{
      if(request!==availabilityRequest||uid!==ownerId())return;
      ownerActionAvailable=!!value;
      button.hidden=!ownerActionAvailable;
      window.dispatchEvent(new CustomEvent('bc:price-changes-availability',{detail:{available:ownerActionAvailable}}));
    };
    publish(!!uid && (verifiedOwner===uid || markupIdentity()===uid));
    if (!authReady()) return;
    rpc('bc_actor_is_admin', {}).then(function(isAdmin){
      if(request!==availabilityRequest||uid!==ownerId())return;
      verifiedOwner=isAdmin===true?uid:'';
      ownerActionAvailable = isAdmin === true;
      publish(ownerActionAvailable);
    }).catch(function(){ /* conservar solo la disponibilidad de esta cuenta */ });
  }

  function selectedContext() {
    const select = document.getElementById('bc-jpc-session');
    const id = select ? select.value : '';
    return contexts.find(function (item) { return String(item.sesion_id) === String(id); }) || null;
  }

  function responsibleName(context) {
    const id = context && context.responsable_id;
    if (id == null || String(id) === '') return 'Sin asignar';
    const jornada = window.__BC7_JORNADA__;
    if (jornada && typeof jornada.responsibleName === 'function') {
      const name = jornada.responsibleName(id);
      if (name && name !== 'Responsable asignado') return String(name);
    }
    const sources = [window.__BC_M29_STAFF_CACHE__, window._cache && window._cache.usuarios, window.__BC7_STAFF_CACHE__];
    for (const source of sources) {
      if (!Array.isArray(source)) continue;
      const person = source.find(function(item) { return item && String(item.id) === String(id); });
      if (!person) continue;
      const name = person.nombre || person.nombre_completo || person.nombre_usuario || person.full_name || person.name || person.email;
      if (name) return String(name).trim();
    }
    return 'Responsable asignada';
  }

  function humanDate(value) {
    const parts = String(value || '').slice(0, 10).split('-').map(Number);
    if (parts.length !== 3 || parts.some(function(part) { return !Number.isFinite(part); }) ||
        parts[0] < 2000 || parts[1] < 1 || parts[1] > 12 || parts[2] < 1 || parts[2] > 31) return '';
    return new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'long', timeZone: 'UTC' })
      .format(new Date(Date.UTC(parts[0], parts[1] - 1, parts[2], 12)));
  }

  function sessionPeriod(context) {
    const related = scheduledRows.filter(function(item) {
      return context && context.turno_id && String(item.turno_id) === String(context.turno_id) &&
        String(item.almacen_id || '') === String(context.almacen_id || '') && item.estado !== 'CANCELADA';
    });
    const dates = related.map(function(item) { return String(item.fecha || '').slice(0, 10); }).filter(Boolean).sort();
    const start = String(context && context.fecha_inicio || dates[0] || context && context.fecha || '').slice(0, 10);
    const end = String(context && context.fecha_fin || dates[dates.length - 1] || start).slice(0, 10);
    const startLabel = humanDate(start), endLabel = humanDate(end);
    if (!startLabel) return 'Turno activo';
    if (!endLabel || start === end) return 'Turno del ' + startLabel;
    const a = start.split('-'), b = end.split('-');
    if (a[0] === b[0] && a[1] === b[1]) {
      return 'Turno del ' + Number(a[2]) + ' al ' + Number(b[2]) + ' de ' + endLabel.split(' ').slice(-1).join(' ');
    }
    return 'Turno del ' + startLabel + ' al ' + endLabel;
  }

  function shiftDate(value, days) {
    const parts = String(value || '').slice(0, 10).split('-').map(Number);
    if (parts.length !== 3 || parts.some(function(part) { return !Number.isFinite(part); })) return '';
    const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + Number(days || 0), 12));
    return date.toISOString().slice(0, 10);
  }

  async function loadHumanSchedulePeriods(items) {
    const seen = Object.create(null);
    const active = (Array.isArray(items) ? items : []).filter(function(item) {
      return item && item.turno_id && item.fecha && (!item.fecha_inicio || !item.fecha_fin);
    });
    const anchors = active.filter(function(item) {
      const key = String(item.turno_id) + '|' + String(item.almacen_id || '') + '|' + String(item.fecha);
      if (seen[key]) return false;
      seen[key] = true;
      return true;
    });
    const ranges = anchors.map(function(item) {
      const day = String(item.fecha).slice(0, 10);
      return [
        { p_fecha_inicio: shiftDate(day, -30), p_fecha_fin: day },
        { p_fecha_inicio: day, p_fecha_fin: shiftDate(day, 30) }
      ];
    }).flat();
    const responses = await Promise.all(ranges.map(function(range) {
      return rpc('bc5_mis_jornadas', range);
    }));
    const merged = new Map();
    responses.forEach(function(rows) {
      (Array.isArray(rows) ? rows : []).forEach(function(row) {
        if (row && row.id) merged.set(String(row.id), row);
      });
    });
    scheduledRows = Array.from(merged.values());
  }

  function humanContextLabel(context) {
    const scheduled=String(context&&context.estado_sesion||'').toUpperCase()==='PROGRAMADA';
    const timing=scheduled
      ? humanDate(context.fecha)+(context.hora_inicio_prevista?' · inicio '+String(context.hora_inicio_prevista).slice(0,5):'')
      : sessionPeriod(context);
    return String(context && context.almacen_nombre || 'Almacén') + ' · ' + (scheduled?'Programada':'En curso') + ' · ' + timing + ' · Responsable ' + responsibleName(context);
  }
  function dateTimeInZone(value,zone) {
    if(!value)return '—';
    const date=new Date(value);
    if(!Number.isFinite(date.getTime()))return String(value);
    try{return new Intl.DateTimeFormat('es-CU',{timeZone:zone||'America/Havana',dateStyle:'short',timeStyle:'short',hour12:false}).format(date);}
    catch(_){return new Intl.DateTimeFormat('es-CU',{timeZone:'America/Havana',dateStyle:'short',timeStyle:'short',hour12:false}).format(date);}
  }
  function prestartNoticeHtml(sessions) {
    const cards=sessions.map(function(session){
      const date=humanDate(session.fecha)||String(session.fecha||'');
      const time=String(session.hora_inicio_prevista||'').slice(0,5);
      const zone=session.zona_horaria||'America/Havana';
      const rows=(session.cambios||[]).map(function(item){
        return '<li><strong>'+esc(item.nombre)+'</strong>: '+esc(money(item.precio_anterior))+' → <b>'+esc(money(item.precio_nuevo))+' CUP</b><small>Solicitud registrada: '+esc(dateTimeInZone(item.creado_en,zone))+'</small></li>';
      }).join('');
      return '<section class="bc-jpc-prestart-card"><header><strong>'+esc(session.almacen_nombre||'Jornada')+'</strong><span>'+esc(date)+(time?' · inicio '+esc(time):'')+'</span></header><ul>'+rows+'</ul></section>';
    }).join('');
    return '<aside id="'+NOTICE_ID+'" class="bc-jpc-prestart-notice" role="status" aria-live="polite"><header><strong>🔔 Cambios de precio pendientes para tu jornada</strong><span>Conteo todavía no disponible</span></header>'+cards+'<p>El catálogo permanece sin cambios. Al comenzar la jornada, realiza el conteo físico y confirma las cantidades para activar los nuevos valores.</p></aside>';
  }
  function renderPrestartNotice(sessions) {
    const notice=document.getElementById(NOTICE_ID);
    if(!sessions.length){notice?.remove();return;}
    const signature=sessions.map(session=>String(session.sesion_id)+'|'+(session.cambios||[]).map(item=>String(item.id)+':'+String(item.creado_en)).join(',')).join(';');
    if(notice&&notice.dataset.signature===signature)return;
    notice?.remove();
    document.body.insertAdjacentHTML('beforeend',prestartNoticeHtml(sessions));
    const next=document.getElementById(NOTICE_ID);
    if(next)next.dataset.signature=signature;
  }

  function updateOwnerWizardControls() {
    const count = Object.keys(ownerSelectedIds).filter(function(id) { return ownerSelectedIds[id]; }).length;
    const next = document.getElementById('bc-jpc-next');
    const back = document.getElementById('bc-jpc-back');
    const submit = document.getElementById('bc-jpc-submit');
    const search = document.getElementById('bc-jpc-search-wrap');
    const reason = document.getElementById('bc-jpc-reason-wrap');
    const step = document.getElementById('bc-jpc-step-label');
    if (next) { next.hidden = ownerStep !== 1; next.disabled = count === 0; next.textContent = 'Siguiente · ' + count; }
    if (back) back.hidden = ownerStep !== 2;
    if (submit) submit.hidden = ownerStep !== 2;
    if (search) search.hidden = ownerStep !== 1;
    if (reason) reason.hidden = ownerStep !== 2;
    if (step) step.textContent = ownerStep === 1
      ? 'PASO 1 DE 2 · Selecciona los productos'
      : 'PASO 2 DE 2 · Define los nuevos valores';
  }

  function saveOwnerDraftValues() {
    document.querySelectorAll('#bc-jpc-products [data-bc-jpc-price]').forEach(function(input) {
      const id = input.dataset.bcJpcPrice;
      ownerDraftValues[id] = ownerDraftValues[id] || {};
      ownerDraftValues[id].price = input.value;
    });
    document.querySelectorAll('#bc-jpc-products [data-bc-jpc-cost]').forEach(function(input) {
      const id = input.dataset.bcJpcCost;
      ownerDraftValues[id] = ownerDraftValues[id] || {};
      ownerDraftValues[id].cost = input.value;
    });
  }

  function setOwnerStep(step) {
    if (ownerStep === 2 && step === 1) saveOwnerDraftValues();
    ownerStep = step === 2 ? 2 : 1;
    const search = document.getElementById('bc-jpc-search');
    renderOwnerProducts(selectedContext(), search && search.value);
    const status = document.getElementById('bc-jpc-owner-status');
    if (status) { status.textContent = ''; status.className = 'bc-jpc-status'; }
  }

  function renderOwnerProducts(context, filter) {
    const host = document.getElementById('bc-jpc-products');
    if (!host) return;
    const query = normalizeProductSearchText(filter);
    const products = Array.isArray(context && context.productos) ? context.productos : [];
    const selected = products.filter(function(item) { return !!ownerSelectedIds[String(item.producto_id)]; });

    if (ownerStep === 1) {
      const visible = products.filter(function(item) {
        return !query || normalizeProductSearchText(item.nombre).includes(query);
      });
      host.classList.add('bc-jpc-select-list');
      host.classList.remove('bc-jpc-detail-list');
      host.innerHTML = visible.map(function(item) {
        const id = String(item.producto_id);
        const checkboxId = 'bc-jpc-select-' + id;
        return '<label class="bc-jpc-select-row" for="' + esc(checkboxId) + '">' +
          '<input type="checkbox" id="' + esc(checkboxId) + '" data-bc-jpc-select="' + esc(id) + '"' + (ownerSelectedIds[id] ? ' checked' : '') + '>' +
          '<span><strong>' + esc(item.nombre) + '</strong><small>' + esc(item.unidad || 'Unidad base') + '</small></span>' +
        '</label>';
      }).join('') || '<p class="bc-jpc-status">No hay productos que coincidan con la búsqueda.</p>';
      host.querySelectorAll('[data-bc-jpc-select]').forEach(function(box) {
        box.addEventListener('change', function() {
          const id = String(box.dataset.bcJpcSelect);
          if (box.checked) ownerSelectedIds[id] = true;
          else { delete ownerSelectedIds[id]; delete ownerDraftValues[id]; }
          updateOwnerWizardControls();
        });
      });
    } else {
      host.classList.remove('bc-jpc-select-list');
      host.classList.add('bc-jpc-detail-list');
      host.innerHTML = selected.map(function(item) {
        const id = String(item.producto_id);
        const draft = ownerDraftValues[id] || {};
        return '<article class="bc-jpc-product">' +
          '<div class="bc-jpc-product-heading"><strong>' + esc(item.nombre) + '</strong><small>Venta actual: ' + esc(money(item.precio_actual)) +
          ' · Costo actual: ' + esc(item.costo_actual == null ? 'Sin costo' : money(item.costo_actual)) + '</small></div>' +
          '<div class="bc-jpc-product-fields">' +
            '<label><span>Nuevo precio de venta</span><input type="number" min="0" step="0.01" inputmode="decimal" placeholder="Nuevo precio" value="' + esc(draft.price || '') +
            '" data-bc-jpc-price="' + esc(id) + '" aria-label="Nuevo precio de venta de ' + esc(item.nombre) + '" required></label>' +
            '<label><span>Nuevo costo (opcional)</span><input type="number" min="0" step="0.0001" inputmode="decimal" placeholder="Sin cambio" value="' + esc(draft.cost || '') +
            '" data-bc-jpc-cost="' + esc(id) + '" aria-label="Nuevo costo unitario de ' + esc(item.nombre) + '"></label>' +
          '</div></article>';
      }).join('') || '<p class="bc-jpc-status">Vuelve al paso anterior y selecciona al menos un producto.</p>';
    }

    const summary = document.getElementById('bc-jpc-session-summary');
    if (summary) summary.textContent = humanContextLabel(context) + '. Los cambios solo se activan después del conteo físico obligatorio de la dependienta.';
    updateOwnerWizardControls();
  }

  function ownerModalHtml() {
    const options = contexts.map(function(item) {
      return '<option value="' + esc(item.sesion_id) + '">' + esc(humanContextLabel(item)) + '</option>';
    }).join('');
    return '<div class="bc165-overlay" id="' + MODAL_ID + '">' +
      '<section class="bc-jpc-dialog bc165-modal" role="dialog" aria-modal="true" aria-labelledby="bc-jpc-owner-title">' +
        '<header class="bc165-head"><div><h3 id="bc-jpc-owner-title">Cambios de precio</h3><p>Primero selecciona los productos; después define sus nuevos precios.</p></div><button type="button" class="bc165-close" data-bc-jpc-close aria-label="Cerrar">×</button></header>' +
        '<div class="bc-jpc-body">' +
          '<label class="bc-jpc-field">Jornada programada o en curso<select id="bc-jpc-session">' + options + '</select></label>' +
          '<div class="bc-jpc-summary" id="bc-jpc-session-summary"></div>' +
          '<p class="bc-jpc-step-label" id="bc-jpc-step-label">PASO 1 DE 2 · Selecciona los productos</p>' +
          '<label class="bc-jpc-field bc-jpc-search" id="bc-jpc-search-wrap">Buscar producto<input id="bc-jpc-search" type="search" placeholder="Escribe el nombre del producto"></label>' +
          '<div id="bc-jpc-products" class="bc-jpc-products bc-jpc-select-list"></div>' +
          '<div id="bc-jpc-reason-wrap" hidden><label class="bc-jpc-field" style="margin-top:13px">Nota (opcional)<textarea id="bc-jpc-reason" rows="2" maxlength="500" placeholder="Ej.: actualización de precios de venta"></textarea></label></div>' +
          '<p class="bc-jpc-status" id="bc-jpc-owner-status" role="status" aria-live="polite"></p>' +
        '</div>' +
        '<footer class="bc-jpc-actions"><button type="button" class="bc-jpc-btn" data-bc-jpc-close>Cancelar</button><button type="button" class="bc-jpc-btn" id="bc-jpc-back" hidden>Volver a productos</button><button type="button" class="bc-jpc-btn primary" id="bc-jpc-next" disabled>Siguiente · 0</button><button type="button" class="bc-jpc-btn primary" id="bc-jpc-submit" hidden>Solicitar conteo y cambio</button></footer>' +
      '</section></div>';
  }

  function closeOwnerModal() {
    ownerViewportListener?.abort();
    document.getElementById(MODAL_ID)?.remove();
  }

  function fitOwnerSearch(search) {
    const viewport = window.visualViewport;
    const modal = search?.closest('#' + MODAL_ID);
    if (!viewport || !modal) return;
    ownerViewportListener = new AbortController();
    const options = {signal: ownerViewportListener.signal};
    function resize() {
      const keyboard = document.activeElement === search && window.innerHeight - viewport.height > 90;
      modal.classList.toggle('bc-jpc-keyboard', keyboard);
      modal.style.setProperty('--bc-jpc-viewport-height', viewport.height + 'px');
      modal.style.setProperty('--bc-jpc-viewport-top', viewport.offsetTop + 'px');
    }
    viewport.addEventListener('resize', resize, options);
    viewport.addEventListener('scroll', resize, options);
    search.addEventListener('focus', resize, options);
    search.addEventListener('blur', resize, options);
  }

  async function openOwnerModal(preselectedRows) {
    if (!ownerActionAvailable) {
      window.alert('Este acceso está reservado al administrador.');
      return;
    }
    if (ownerBusy) return;
    ownerBusy = true;
    try {
      try {
        const staff = window.__BC7_JORNADA__;
        if (staff && typeof staff.refreshResponsibleStaff === 'function') void Promise.resolve(staff.refreshResponsibleStaff()).catch(()=>{});
      } catch (staffError) {
        console.warn('[BattleCruiser] No se pudo actualizar el catálogo de responsables:', staffError);
      }
      contexts = await rpc('bc7_cambios_precio_contexto', {});
      if (Array.isArray(contexts) && contexts.some(function(item) { return !item.fecha_inicio || !item.fecha_fin; })) {
        try {
          await loadHumanSchedulePeriods(contexts);
        } catch (scheduleError) {
          scheduledRows = [];
          console.warn('[BattleCruiser] No se pudo completar el período programado de la Jornada:', scheduleError);
        }
      } else {
        scheduledRows = [];
      }
      if (!Array.isArray(contexts) || !contexts.length) {
        let pendingSchedule = null;
        try {
          const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Havana', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
          const todayRows = await rpc('bc5_mis_jornadas', { p_fecha_inicio: today, p_fecha_fin: today });
          pendingSchedule = (Array.isArray(todayRows) ? todayRows : []).find(function(row) {
            const status = String(row && (row.sesion_estado || row.estado) || '').toUpperCase();
            return row && row.trabaja !== false && status !== 'EN_CURSO' && status !== 'DESCANSO';
          }) || null;
        } catch (scheduleError) {
          console.warn('[BattleCruiser] No se pudo consultar el estado de la jornada de hoy para explicar el bloqueo de precios:', scheduleError);
        }
        if (pendingSchedule) {
          const status = String(pendingSchedule.sesion_estado || pendingSchedule.estado || 'PROGRAMADA').toUpperCase();
          window.alert('La jornada de hoy figura como ' + status + ', pero el auto-inicio está pendiente de validar el relevo. El servidor solo la activa cuando el turno anterior está CERRADO, existe una recepción de inventario ACEPTADA y el corte inicial está CONFIRMADO con el inventario inicial verificado, además de comprobar que no haya otra jornada o tramo activo. Completa el cierre maestro y la recepción física desde Jornada e inventario; luego actualiza el calendario. No se modificó ningún precio ni inventario.');
        } else {
          window.alert('No existe una jornada minorista activa con una dependienta trabajando. El cambio de precio solo se puede iniciar desde una jornada activa para exigir el conteo físico. No se modificó ningún precio ni inventario.');
        }
        return;
      }
      ownerStep = 1;
      ownerSelectedIds = Object.create(null);
      ownerDraftValues = Object.create(null);
      const presets=Array.isArray(preselectedRows)?preselectedRows.filter(row=>row&&row.producto_id):[];
      injectStyles();
      closeOwnerModal();
      document.body.insertAdjacentHTML('beforeend', ownerModalHtml());
      const select = document.getElementById('bc-jpc-session');
      const search = document.getElementById('bc-jpc-search');
      fitOwnerSearch(search);
      const applyPresets=()=>{
        ownerSelectedIds=Object.create(null);ownerDraftValues=Object.create(null);
        const context=selectedContext(),available=new Set((context?.productos||[]).map(item=>String(item.producto_id)));
        for(const row of presets){
          const id=String(row.producto_id);
          if(!available.has(id))continue;
          ownerSelectedIds[id]=true;ownerDraftValues[id]={price:String(row.precio_nuevo),cost:''};
        }
        const count=Object.keys(ownerSelectedIds).length;
        ownerStep=count?2:1;
        renderOwnerProducts(context,search&&search.value);
        const status=document.getElementById('bc-jpc-owner-status');
        if(status&&presets.length){
          const omitted=presets.length-count;
          status.textContent=count
            ?'Listos '+count+' producto(s) de '+presets.length+' seleccionados. '+(omitted?'Se omitieron '+omitted+' que no pertenecen a esta jornada activa.':'Todos pertenecen a esta jornada.')
            :'Los productos seleccionados no pertenecen al inventario de ninguna jornada activa elegible. No se envió ningún cambio.';
          status.className='bc-jpc-status'+(count?'':' error');
        }
      };
      if (select) select.addEventListener('change', function() {
        if(presets.length){applyPresets();return;}
        ownerSelectedIds = Object.create(null);
        ownerDraftValues = Object.create(null);
        ownerStep = 1;
        renderOwnerProducts(selectedContext(), search && search.value);
      });
      if (search) search.addEventListener('input', function() { renderOwnerProducts(selectedContext(), search.value); });
      document.getElementById('bc-jpc-next')?.addEventListener('click', function() {
        if (Object.keys(ownerSelectedIds).filter(function(id) { return ownerSelectedIds[id]; }).length) setOwnerStep(2);
      });
      document.getElementById('bc-jpc-back')?.addEventListener('click', function() { setOwnerStep(1); });
      document.getElementById('bc-jpc-submit')?.addEventListener('click', submitOwnerChange);
      document.querySelectorAll('#' + MODAL_ID + ' [data-bc-jpc-close]').forEach(function(button) {
        button.addEventListener('click', closeOwnerModal);
      });
      if(presets.length){
        const best=contexts.map(context=>({
          id:String(context.sesion_id),
          count:(context.productos||[]).filter(item=>presets.some(row=>String(row.producto_id)===String(item.producto_id))).length
        })).sort((a,b)=>b.count-a.count)[0];
        if(best&&best.count&&select)select.value=best.id;
        applyPresets();
      }else{
        renderOwnerProducts(selectedContext(), '');
      }
      if(ownerStep===1)document.getElementById('bc-jpc-search')?.focus();
      else document.getElementById('bc-jpc-submit')?.focus();
    } catch (error) {
      window.alert('No se pudieron cargar las jornadas y productos: ' + (error && error.message || String(error)));
    } finally {
      ownerBusy = false;
    }
  }


  async function submitOwnerChange() {
    const button = document.getElementById('bc-jpc-submit');
    const status = document.getElementById('bc-jpc-owner-status');
    const context = selectedContext();
    if (!context || !button || ownerBusy) return;
    if (ownerStep !== 2) {
      if (status) { status.textContent = 'Completa primero la selección de productos.'; status.className = 'bc-jpc-status error'; }
      return;
    }
    const changes = Object.keys(ownerSelectedIds).filter(function(id) { return ownerSelectedIds[id]; }).map(function(id) {
      const input = document.querySelector('#bc-jpc-products [data-bc-jpc-price="' + CSS.escape(id) + '"]');
      const cost = document.querySelector('#bc-jpc-products [data-bc-jpc-cost="' + CSS.escape(id) + '"]');
      return { producto_id: id, precio_nuevo: input ? input.value.trim() : '', costo_nuevo: cost && cost.value.trim()!=='' ? cost.value.trim() : null };
    });
    const reason = (document.getElementById('bc-jpc-reason')?.value || '').trim();
    if (!changes.length) {
      if (status) { status.textContent = 'Selecciona al menos un producto.'; status.className = 'bc-jpc-status error'; }
      return;
    }
    if (changes.some(function (item) { return item.precio_nuevo === '' || !Number.isFinite(Number(item.precio_nuevo)) || Number(item.precio_nuevo) < 0; })) {
      if (status) { status.textContent = 'Introduce un nuevo precio válido para cada producto seleccionado.'; status.className = 'bc-jpc-status error'; }
      return;
    }
    if (changes.some(function (item) {
      return item.costo_nuevo !== null &&
        (!Number.isFinite(Number(item.costo_nuevo)) || Number(item.costo_nuevo) < 0 || !/^\d+(?:\.\d{1,4})?$/.test(item.costo_nuevo));
    })) {
      if (status) { status.textContent = 'El costo opcional debe ser un número no negativo con hasta 4 decimales.'; status.className = 'bc-jpc-status error'; }
      return;
    }
    if (reason.length > 500) {
      if (status) { status.textContent = 'La nota opcional admite hasta 500 caracteres.'; status.className = 'bc-jpc-status error'; }
      return;
    }
    const message = priceNotice(context.productos, changes);
    ownerBusy = true;
    button.disabled = true;
    button.textContent = 'Enviando solicitud…';
    if (status) { status.textContent = 'Registrando la solicitud. El catálogo no cambia hasta el conteo físico.'; status.className = 'bc-jpc-status'; }
    try {
      const result = await rpc('bc7_solicitar_cambios_precio_jornada', {
        p_turno_sesion_id: context.sesion_id,
        p_cambios: changes,
        p_comentario: reason || null
      });
      if (status) {
        const prestart=String(context.estado_sesion||'').toUpperCase()==='PROGRAMADA';
        status.textContent=prestart
          ?'Solicitud programada para '+humanDate(context.fecha)+(context.hora_inicio_prevista?' a las '+String(context.hora_inicio_prevista).slice(0,5):'')+'. La dependienta verá un aviso en Mis jornadas; el conteo se habilita al comenzar y el catálogo no cambia antes.'
          :'Solicitud creada para '+Number(result&&result.productos_pendientes_de_conteo||changes.length)+' producto(s). La dependienta recibirá la ventana obligatoria de conteo.';
        status.className='bc-jpc-status success';
      }
      window.dispatchEvent(new CustomEvent('bc:data-changed', { detail: { domains: ['stock', 'products', 'movements'] } }));
      closeOwnerModal();
      showShareMessage(message);
    } catch (error) {
      if (status) { status.textContent = 'No se pudo crear la solicitud: ' + (error && error.message || String(error)); status.className = 'bc-jpc-status error'; }
      button.disabled = false;
      button.textContent = 'Reintentar solicitud';
    } finally {
      ownerBusy = false;
    }
  }

  function gateHtml(session) {
    const rows = Array.isArray(session.cambios) ? session.cambios : [];
    return '<div class="bc165-overlay bc-jpc-gate" id="' + GATE_ID + '">' +
      '<section class="bc-jpc-dialog bc165-modal" role="dialog" aria-modal="true" aria-labelledby="bc-jpc-gate-title">' +
        '<header class="bc165-head"><div><h3 id="bc-jpc-gate-title">Cambio de precio</h3><p>Realiza el conteo y rellena el inventario de cada producto.</p></div><small class="bc-jpc-count-total">' + rows.length + ' productos</small></header>' +
        '<div class="bc-jpc-body">' +
          rows.map(function (item) {
            return '<div class="bc-jpc-count-row" data-bc-jpc-row="' + esc(item.producto_id) + '"><span><strong>' + esc(item.nombre) + '</strong><span class="bc-jpc-price-pair"><s aria-label="Precio anterior">' + esc(money(item.precio_anterior)) + ' CUP</s><span aria-hidden="true"> → </span><b aria-label="Nuevo precio">' + esc(money(item.precio_nuevo)) + ' CUP</b></span></span><input type="number" min="0" step="0.001" inputmode="decimal" required autocomplete="off" data-bc-jpc-count="' + esc(item.producto_id) + '" placeholder="Cantidad" aria-label="Stock físico de ' + esc(item.nombre) + '"></div>';
          }).join('') +
          '<p class="bc-jpc-status" id="bc-jpc-gate-status" role="status" aria-live="polite"></p>' +
        '</div>' +
        '<footer class="bc-jpc-actions"><button type="button" class="bc-jpc-btn primary" id="bc-jpc-confirm-count">Confirmar conteo</button></footer>' +
      '</section></div>';
  }

  function renderGate(sessions) {
    const all=Array.isArray(sessions)?sessions:[];
    const planned=all.filter(session=>session&&(session.preinicio===true||String(session.estado_sesion||'').toUpperCase()==='PROGRAMADA')&&Array.isArray(session.cambios)&&session.cambios.length);
    renderPrestartNotice(planned);
    const session=all.find(item=>item&&item.preinicio!==true&&String(item.estado_sesion||'').toUpperCase()!=='PROGRAMADA'&&Array.isArray(item.cambios)&&item.cambios.length);
    if (!session) {
      document.getElementById(GATE_ID)?.remove();
      document.body.style.overflow = priorBodyOverflow;
      currentGate = null;
      return;
    }
    const signature = session.cambios.map(function (item) { return item.id; }).join('|');
    if (currentGate && currentGate.sesion_id === session.sesion_id &&
        currentGate._signature === signature && document.getElementById(GATE_ID)) return;
    session._signature = signature;
    const gateAlreadyOpen = !!document.getElementById(GATE_ID);
    currentGate = session;
    document.getElementById(GATE_ID)?.remove();
    injectStyles();
    if (!gateAlreadyOpen) priorBodyOverflow = document.body.style.overflow || '';
    document.body.style.overflow = 'hidden';
    document.body.insertAdjacentHTML('beforeend', gateHtml(session));
    document.getElementById('bc-jpc-confirm-count')?.addEventListener('click', confirmWorkerCount);
  }

  async function confirmWorkerCount() {
    const button = document.getElementById('bc-jpc-confirm-count');
    const status = document.getElementById('bc-jpc-gate-status');
    if (!currentGate || !button || workerBusy) return;
    const inputs = Array.from(document.querySelectorAll('#' + GATE_ID + ' [data-bc-jpc-count]'));
    const counts = inputs.map(function (input) {
      return { producto_id: input.dataset.bcJpcCount, cantidad: input.value.trim() };
    });
    if (counts.some(function (item) {
      return item.cantidad === '' || !Number.isFinite(Number(item.cantidad)) ||
        Number(item.cantidad) < 0 || !/^\d+(?:\.\d{1,3})?$/.test(item.cantidad);
    })) {
      if (status) { status.textContent = 'Completa todas las cantidades (0 si no queda stock).'; status.className = 'bc-jpc-status error'; }
      return;
    }
    const completedSessionId = currentGate.sesion_id;
    const message = countNotice(currentGate.cambios, counts);
    workerBusy = true;
    pendingRevision++;
    refreshing=false;
    button.disabled = true;
    button.textContent = 'Guardando conteo…';
    if (status) { delete status.dataset.pollError; status.textContent = 'Guardando el conteo físico y aplicando los nuevos valores…'; status.className = 'bc-jpc-status'; }
    try {
      await rpc('bc7_confirmar_cambios_precio_conteo', {
        p_turno_sesion_id: completedSessionId,
        p_conteos: counts.map(function (item) { return { producto_id: item.producto_id, cantidad: Number(item.cantidad) }; })
      });
      if (status) { status.textContent = 'Conteo confirmado. Los nuevos valores ya están activos.'; status.className = 'bc-jpc-status success'; }
      document.getElementById(GATE_ID)?.remove();
      document.body.style.overflow = priorBodyOverflow;
      currentGate = null;
      window.dispatchEvent(new CustomEvent('bc:data-changed', { detail: { domains: ['stock', 'products', 'movements'] } }));
      const workspace = window.__BC7_JORNADA__;
      if (workspace && typeof workspace.openForSession === 'function') {
        workspace.openForSession(completedSessionId);
      }
      showShareMessage(message);
    } catch (error) {
      if (status) { status.textContent = 'No se pudo confirmar el conteo: ' + (error && error.message || String(error)) + ' · Comprueba el estado antes de reintentar; se conservan las cantidades mientras siga pendiente.'; status.className = 'bc-jpc-status error'; }
      button.disabled = false;
      button.textContent = 'Reintentar conteo';
    } finally {
      workerBusy = false;
      refreshPending();
    }
  }

  async function refreshPending() {
    if (!authReady() || refreshing || workerBusy || !navigator.onLine || !getDbClient()) return;
    refreshing = true;
    const seq=++pendingRevision;
    try {
      const sessions = await rpc('bc7_mis_cambios_precio_pendientes', {});
      if(seq!==pendingRevision||workerBusy)return;
      renderGate(Array.isArray(sessions) ? sessions : []);
      const pollStatus=document.getElementById('bc-jpc-gate-status');
      if(pollStatus?.dataset.pollError==='1'){delete pollStatus.dataset.pollError;pollStatus.textContent='';pollStatus.className='bc-jpc-status';}
    } catch (error) {
      if(seq!==pendingRevision||workerBusy)return;
      if (document.getElementById(GATE_ID)) {
        const status = document.getElementById('bc-jpc-gate-status');
        if (status) { status.textContent = 'Conexión no disponible. Puedes conservar el conteo y reintentar.'; status.dataset.pollError='1'; status.className = 'bc-jpc-status error'; }
      }
      console.warn('[BattleCruiser] No se pudieron consultar cambios de precio pendientes.', error);
    } finally {
      if(seq===pendingRevision)refreshing = false;
    }
  }

  // Admin-only profitability dashboard. Never store costs in shared/offline storage.
  let markupSeq=0, markupOwner='', markupLast=0, markupBusy=false;
  function markupIdentity(){
    try {
      const uid=typeof window.bcCurrentRefreshOwnerId==='function'?window.bcCurrentRefreshOwnerId():'';
      return authReady()&&uid&&typeof window.tienePermiso==='function'&&
        (window.tienePermiso('turnos','editar_any')||window.tienePermiso('ciclos','editar_any'))?String(uid):'';
    } catch(_){return '';}
  }
  function markupHosts(){return [document.getElementById('bc-markup-dashboard'),document.getElementById('bc-markup-admin')];}
  function clearMarkup(){
    markupSeq++;markupOwner='';markupLast=0;markupBusy=false;
    for(const el of markupHosts()){if(el){el.hidden=true;el.textContent='';}}
  }
  function markupRows(rows){
    return (rows||[]).map(x=>'<li style="padding:8px 0;border-bottom:1px solid var(--line,rgba(255,255,255,.12))"><strong>'+esc(x.nombre)+'</strong> '+(x.pendiente_conteo?'<small class="muted">· Cambio pendiente</small>':'')+
      '<div class="muted" style="font-size:12px">Costo '+esc(money(x.costo))+' · Venta '+esc(money(x.precio))+' CUP</div>'+
      '<div style="font-size:13px">Recargo '+esc(money(x.recargo))+'% · <strong style="color:var(--gold,#d2ad68)">Recomendado '+esc(money(x.sugerido))+' CUP</strong></div>'+
      '<small class="muted">'+esc(x.fuente==='REFERENCIA_CATALOGO'?'Referencia del catálogo':x.fuente==='REINVERSION'?'Última reinversión':'Última compra')+'</small></li>').join('');
  }
  function markupSelectableRows(rows,previous){
    const old=previous instanceof Map?previous:new Map();
    return (rows||[]).filter(x=>x&&x.producto_id).map(x=>{
      const id=String(x.producto_id),prior=old.get(id),suggested=String(Number(x.sugerido));
      const hasManualPrice=!!(prior&&prior.price!==''&&prior.suggested!==null&&Number.isFinite(Number(prior.suggested))&&Number(prior.price)!==Number(prior.suggested));
      const price=hasManualPrice?prior.price:suggested;
      const checked=prior?prior.checked:true;
      return '<li class="bc-markup-selectable-row" data-bc-markup-row="'+esc(id)+'">'+
        '<label class="bc-markup-selectable-choice"><input type="checkbox" data-bc-markup-select="'+esc(id)+'"'+(checked?' checked':'')+'><span><strong>'+esc(x.nombre)+'</strong><small>Venta actual '+esc(money(x.precio))+' · Costo '+esc(money(x.costo))+' CUP</small></span></label>'+
        '<label class="bc-markup-selectable-price">Nuevo precio sugerido<input type="number" min="0" step="0.01" inputmode="decimal" data-bc-markup-price="'+esc(id)+'" data-bc-markup-recommended="'+esc(suggested)+'" value="'+esc(price)+'"></label>'+
        '<small class="muted">Recargo actual '+esc(money(x.recargo))+'% · Recomendado '+esc(money(x.sugerido))+' CUP</small></li>';
    }).join('');
  }
  function paintMarkup(report){
    const [dash,admin]=markupHosts();const target=esc(money(report.objetivo)),rows=report.productos||[];
    if(dash){
      const previous=new Map(Array.from(dash.querySelectorAll('[data-bc-markup-select]')).map(box=>{
        const id=String(box.dataset.bcMarkupSelect),price=dash.querySelector('[data-bc-markup-price="'+CSS.escape(id)+'"]');
        return [id,{checked:box.checked,price:price?.value||'',suggested:price?.getAttribute('data-bc-markup-recommended')??null}];
      }));
      dash.hidden=false;
      const wasOpen=!!dash.querySelector('[data-bc-markup-alerts]')?.open;
      dash.innerHTML='<h3>Rentabilidad · '+target+'%</h3><details data-bc-markup-alerts'+(wasOpen?' open':'')+'><summary><strong>'+esc(report.alertas)+' productos por debajo del objetivo</strong></summary>'+
       (rows.length?'<ul class="bc-markup-selectable-list">'+markupSelectableRows(rows,previous)+'</ul><button type="button" class="cc-accion" data-bc-markup-prepare>Preparar cambios seleccionados</button><p class="muted" role="status" data-bc-markup-prepare-status></p>':'<p>No hay alertas de rentabilidad.</p>')+'</details>'+
       '<p class="muted">'+esc(report.evaluados)+'/'+esc(report.total)+' evaluados · '+esc(report.sin_datos)+' sin datos de costo/precio</p>'+
       '<button type="button" class="cc-accion" data-bc-markup-refresh>Actualizar</button>';
    }
    if(admin){
      admin.hidden=false;
      admin.innerHTML='<h3>Rentabilidad</h3><p class="muted">Objetivo de recargo sobre el último costo unitario de compra o reinversión. Si no existe, se usa el costo de referencia del catálogo.</p>'+
       '<label class="field">Objetivo (%) <input type="number" min="0" max="1000" step="0.01" data-bc-markup-target value="'+esc(report.objetivo)+'"></label>'+
       '<button type="button" class="cc-accion" data-bc-markup-save>Guardar objetivo</button><p role="status" data-bc-markup-status></p>'+
       '<details><summary>'+esc(report.alertas)+' alertas de rentabilidad</summary><ul style="list-style:none;padding:0">'+markupRows(rows)+'</ul></details>'+
       (report.sin_datos?'<details><summary>'+esc(report.sin_datos)+' productos sin costo o precio verificable</summary><ul>'+ (report.sin_datos_productos||[]).map(x=>'<li>'+esc(x.nombre)+'</li>').join('')+'</ul></details>':'');
    }
  }
  async function refreshMarkup(force=false){
    const uid=markupIdentity();
    if(!uid||!navigator.onLine){clearMarkup();return;}
    if(uid!==markupOwner){clearMarkup();markupOwner=uid;}
    if(markupBusy||(!force&&Date.now()-markupLast<60000))return;
    const seq=++markupSeq;markupBusy=true;
    try{
      const r=await rpc('bc_admin_markup_review',{});
      if(seq!==markupSeq||uid!==markupIdentity())return;
      if(!r||!Array.isArray(r.productos))throw Error('Respuesta económica no válida');
      paintMarkup(r);markupLast=Date.now();
    }catch(error){if(seq===markupSeq&&uid===markupIdentity()){for(const el of markupHosts()){if(el){el.hidden=false;el.textContent='Rentabilidad: no se pudo consultar. '+String(error.message||error);}}markupLast=Date.now();}}
    finally{if(seq===markupSeq)markupBusy=false;}
  }
  function bindMarkup(){
    document.addEventListener('click',async function(event){
      const button=event.target.closest?.('[data-bc-markup-refresh],[data-bc-markup-save],[data-bc-markup-prepare]');if(!button||!markupIdentity())return;
      if(button.hasAttribute('data-bc-markup-refresh'))return refreshMarkup(true);
      if(button.hasAttribute('data-bc-markup-prepare')){
        const dash=document.getElementById('bc-markup-dashboard'),status=dash?.querySelector('[data-bc-markup-prepare-status]');
        const selected=Array.from(dash?.querySelectorAll('[data-bc-markup-select]:checked')||[]).map(box=>{
          const id=String(box.dataset.bcMarkupSelect),input=dash.querySelector('[data-bc-markup-price="'+CSS.escape(id)+'"]');
          return {producto_id:id,precio_nuevo:String(input?.value||'').trim()};
        });
        if(!selected.length){if(status)status.textContent='Selecciona al menos un producto.';return;}
        if(selected.some(row=>row.precio_nuevo===''||!Number.isFinite(Number(row.precio_nuevo))||Number(row.precio_nuevo)<0||!/^\d+(?:\.\d{1,2})?$/.test(row.precio_nuevo))){
          if(status)status.textContent='Revisa los nuevos precios: deben ser números válidos con hasta dos decimales.';return;
        }
        void openOwnerModal(selected);
        return;
      }
      const uid=markupIdentity(),el=document.getElementById('bc-markup-admin'),raw=el?.querySelector('[data-bc-markup-target]')?.value,status=el?.querySelector('[data-bc-markup-status]');
      const n=Number(raw);if(raw==null||raw===''||!Number.isFinite(n)||n<0||n>1000||!/^[0-9]+(?:[.][0-9]{1,2})?$/.test(raw)){if(status)status.textContent='Introduce un porcentaje válido (0–1000).';return;}
      button.disabled=true;
      try{await rpc('bc_admin_markup_set',{p_objetivo:n});if(uid===markupIdentity()){markupLast=0;await refreshMarkup(true);const current=el.querySelector('[data-bc-markup-status]');if(current)current.textContent='Objetivo guardado.';}}
      catch(e){if(uid===markupIdentity()&&status)status.textContent=String(e.message||e);}
      finally{button.disabled=false;}
    });
    window.addEventListener('offline',clearMarkup);
    window.addEventListener('online',()=>refreshMarkup(true));
    window.addEventListener('focus',()=>refreshMarkup(true));
    window.addEventListener('hashchange',()=>refreshMarkup(true));
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshMarkup(true);});
    window.addEventListener('bc:data-changed',()=>{markupLast=0;refreshMarkup(true);});
    window.setInterval(()=>refreshMarkup(true),30000);
    refreshMarkup();
  }

  function boot() {
    injectStyles();
    ensureOwnerButton();
    refreshPending();
    bindMarkup();
    window.addEventListener('bc:operational-context-ready',ensureOwnerButton);
    window.addEventListener('online',ensureOwnerButton);
    window.addEventListener('online', refreshPending);
    window.addEventListener('focus', refreshPending);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) refreshPending();
    });
    window.addEventListener('bc:data-changed', function () {
      ensureOwnerButton();
      refreshPending();
    });
    window.setInterval(refreshPending, 20000);
    window.addEventListener('bc:auth-session-state', function (event) {
      clearMarkup();
      pendingRevision++;
      refreshing=false;
      if (event && event.detail && event.detail.authenticated) {
        window.setTimeout(function () { refreshPending(); ensureOwnerButton(); refreshMarkup(true); }, 300);
      } else {
        availabilityRequest++;verifiedOwner='';ownerActionAvailable = false;
        var button = document.querySelector('[data-bc-jpc-owner-open]');
        if (button) button.hidden = true;
        document.getElementById('bc-jpc-share-message')?.remove();
        var gate = document.getElementById(GATE_ID);
        if (gate) gate.remove();
        document.getElementById(NOTICE_ID)?.remove();
        document.body.style.overflow = priorBodyOverflow;
        currentGate = null;
        refreshing = false;
      }
    });
    window.addEventListener('hashchange', ensureOwnerButton);
    window.setTimeout(ensureOwnerButton, 800);
  }

  window.__BC_JORNADA_PRICE_CHANGES_API__ = {
    refreshPending: refreshPending,
    openOwnerModal: openOwnerModal,
    canOpenOwnerModal: function () { return ownerActionAvailable; }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
