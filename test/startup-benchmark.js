"use strict";
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");

const BASE_URL = String(process.env.BC_LIVE_BASE_URL || process.env.BC_STARTUP_BENCHMARK_URL || "").replace(/\/+$/, "");
const OUTPUT_DIR = path.join(process.cwd(), "test-results");
const REPORT_PATH = path.join(OUTPUT_DIR, "battlecruiser-startup-benchmark.json");
const SAMPLE_COUNT = 3;
const TIMEOUT_MS = Number(process.env.BC_STARTUP_BENCHMARK_TIMEOUT_MS || 90000);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function median(values) {
  const sorted = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round(((sorted[middle - 1] + sorted[middle]) / 2) * 10) / 10;
}

function summarizeGroup(samples) {
  const valid = samples.filter((sample) => sample && sample.status === "PASS");
  const stat = (selector) => {
    const values = valid.map(selector).filter(Number.isFinite);
    return { median: median(values), min: values.length ? Math.min(...values) : null, max: values.length ? Math.max(...values) : null, count: values.length };
  };
  return {
    expectedSamples: SAMPLE_COUNT,
    completedSamples: valid.length,
    status: valid.length === SAMPLE_COUNT ? "PASS" : "FAIL",
    metrics: {
      coreReadyMs: stat((sample) => sample.timings && sample.timings.coreReadyMs),
      backgroundReadyMs: stat((sample) => sample.timings && sample.timings.backgroundReadyMs),
      domContentLoadedMs: stat((sample) => sample.timings && sample.timings.domContentLoadedMs),
      loadEventEndMs: stat((sample) => sample.timings && sample.timings.loadEventEndMs),
      requestCount: stat((sample) => sample.network && sample.network.requestCount),
      javascriptTransferBytes: stat((sample) => sample.resources && sample.resources.javascriptTransferBytes),
      javascriptEncodedBytes: stat((sample) => sample.resources && sample.resources.javascriptEncodedBytes),
      longTaskCount: stat((sample) => sample.resources && sample.resources.longTaskSupported ? sample.resources.longTaskCount : null),
      longTaskSupport: {
        supportedSamples: valid.filter((sample) => sample.resources && sample.resources.longTaskSupported).length,
        unsupportedSamples: valid.filter((sample) => !(sample.resources && sample.resources.longTaskSupported)).length,
      },
      duplicateExternalScriptCount: stat((sample) => sample.network && Array.isArray(sample.network.duplicateScriptParsedPathnames) ? sample.network.duplicateScriptParsedPathnames.length : null),
      startupApiCallCount: stat((sample) => sample.network && Array.isArray(sample.network.startupApiCalls) ? sample.network.startupApiCalls.length : null),
    },
    samples,
  };
}

function findBrowser() {
  const env = process.env;
  const candidates = [
    env.BC_CHROME_BIN,
    env["PROGRAMFILES(X86)"] && path.join(env["PROGRAMFILES(X86)"], "Microsoft", "Edge", "Application", "msedge.exe"),
    env.PROGRAMFILES && path.join(env.PROGRAMFILES, "Microsoft", "Edge", "Application", "msedge.exe"),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Microsoft", "Edge", "Application", "msedge.exe"),
    env["PROGRAMFILES(X86)"] && path.join(env["PROGRAMFILES(X86)"], "Google", "Chrome", "Application", "chrome.exe"),
    env.PROGRAMFILES && path.join(env.PROGRAMFILES, "Google", "Chrome", "Application", "chrome.exe"),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe"),
  ].filter(Boolean);
  if (process.platform === "linux") candidates.push("/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/opt/google/chrome/chrome");
  for (const candidate of candidates) if (fs.existsSync(candidate)) return candidate;
  if (process.platform === "win32") {
    for (const command of ["msedge.exe", "chrome.exe"]) {
      try {
        const found = execFileSync("where.exe", [command], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
          .split(/\r?\n/).map((item) => item.trim()).find(Boolean);
        if (found && fs.existsSync(found)) return found;
      } catch (_) {}
    }
  } else if (process.platform === "linux") {
    for (const command of ["google-chrome", "chromium", "chromium-browser"]) {
      try {
        const found = execFileSync("which", [command], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
          .split(/\r?\n/).map((item) => item.trim()).find(Boolean);
        if (found && fs.existsSync(found)) return found;
      } catch (_) {}
    }
  }
  throw new Error("No se encontró Chrome/Edge en el runner " + process.platform + ".");
}

async function localJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error("DevTools HTTP " + response.status);
  return response.json();
}

function createCdpClient(socket) {
  let nextId = 0;
  const pending = new Map();
  const responses = [];
  const requests = new Map();
  const requestEvents = [];
  const scriptEvents = [];
  const failedRequests = [];
  let phase = "boot";

  socket.addEventListener("message", (event) => {
    let message;
    try { message = JSON.parse(String(event.data)); } catch (_) { return; }
    if (message.id) {
      const item = pending.get(message.id);
      if (!item) return;
      clearTimeout(item.timer);
      pending.delete(message.id);
      if (message.error) item.reject(new Error(message.error.message || "CDP command failed"));
      else item.resolve(message.result || {});
      return;
    }
    const params = message.params || {};
    if (message.method === "Debugger.scriptParsed") {
      scriptEvents.push({
        phase,
        url: params.url || "",
        scriptId: params.scriptId || null,
        hash: params.hash || null,
        executionContextId: Number.isInteger(params.executionContextId) ? params.executionContextId : null,
        isModule: Boolean(params.isModule),
        hasSourceURL: Boolean(params.hasSourceURL),
      });
    } else if (message.method === "Network.requestWillBeSent") {
      const initiator = params.initiator || {};
      const stack = initiator.stack || {};
      const item = {
        url: params.request && params.request.url || "",
        type: params.type || null,
        method: params.request && params.request.method || "GET",
        phase,
        initiator: {
          type: initiator.type || null,
          url: initiator.url || null,
          lineNumber: Number.isInteger(initiator.lineNumber) ? initiator.lineNumber : null,
          stackTrace: (stack.callFrames || []).slice(0, 8).map((frame) => ({
            functionName: frame.functionName || null,
            url: frame.url || null,
            lineNumber: Number.isInteger(frame.lineNumber) ? frame.lineNumber + 1 : null,
            columnNumber: Number.isInteger(frame.columnNumber) ? frame.columnNumber + 1 : null,
          })),
        },
      };
      requests.set(params.requestId, item);
      requestEvents.push(item);
    } else if (message.method === "Network.responseReceived") {
      const request = requests.get(params.requestId) || {};
      responses.push({
        phase: request.phase || phase,
        url: params.response && params.response.url || request.url || "",
        type: params.type || request.type || null,
        status: Number(params.response && params.response.status || 0),
        fromServiceWorker: Boolean(params.response && params.response.fromServiceWorker),
        fromDiskCache: Boolean(params.response && params.response.fromDiskCache),
        encodedDataLength: Number(params.response && params.response.encodedDataLength || 0),
      });
    } else if (message.method === "Network.loadingFailed") {
      const request = requests.get(params.requestId) || {};
      failedRequests.push({ phase: request.phase || phase, url: request.url || "", type: request.type || null, errorText: params.errorText || "", canceled: Boolean(params.canceled) });
    }
  });

  socket.addEventListener("close", () => {
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(new Error("CDP socket closed."));
    }
    pending.clear();
  });

  return {
    responses,
    requests: requestEvents,
    scriptEvents,
    failedRequests,
    setPhase(value) { phase = value; },
    command(method, params = {}, timeoutMs = 15000) {
      if (socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error("CDP WebSocket is not open."));
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error("CDP timeout: " + method)); }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
    async evaluate(expression) {
      const result = await this.command("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, Math.min(TIMEOUT_MS, 45000));
      if (result.exceptionDetails) {
        const detail = result.exceptionDetails.exception && result.exceptionDetails.exception.description;
        throw new Error("Runtime.evaluate: " + (detail || result.exceptionDetails.text || "unknown exception"));
      }
      return result.result ? result.result.value : undefined;
    },
  };
}

function apiInstrumentationSource() {
  return [
    "(function(){",
    "if(window.__BC_E2E_API_PROBE_INSTALLED__)return;",
    "window.__BC_E2E_API_PROBE_INSTALLED__=true;",
    "window.__BC_E2E_API_CALLS__=[];",
    "window.__BC_E2E_API_PROBE_STATE__={installed:true,clientWrapped:false,methods:[],error:null};",
    "window.__BC_LONG_TASKS__=[];",
    "window.__BC_LONG_TASK_PROBE__={supported:false,error:null};",
    "try{if(typeof PerformanceObserver!=='undefined'&&Array.isArray(PerformanceObserver.supportedEntryTypes)&&PerformanceObserver.supportedEntryTypes.includes('longtask')){const observer=new PerformanceObserver(function(list){for(const entry of list.getEntries()){window.__BC_LONG_TASKS__.push({startMs:Math.round(entry.startTime*10)/10,durationMs:Math.round(entry.duration*10)/10,name:entry.name||null,attribution:(entry.attribution||[]).slice(0,3).map(function(a){return {name:a.name||null,entryType:a.entryType||null,containerType:a.containerType||null,containerName:a.containerName||null,containerId:a.containerId||null};})});}});observer.observe({type:'longtask',buffered:true});window.__BC_LONG_TASK_PROBE__.supported=true;window.__BC_LONG_TASK_PROBE__.observer=observer;}}catch(error){window.__BC_LONG_TASK_PROBE__.error=String(error&&error.message||error);}",
    "let nextId=0;",
    "function record(kind,name,stack){window.__BC_E2E_API_CALLS__.push({id:++nextId,kind,name:String(name==null?'':name).slice(0,120),atMs:Math.round(performance.now()*10)/10,stack:String(stack||'').slice(0,5000)});}",
    "function wrapClient(client){",
    "if(!client||client.__BC_E2E_API_WRAPPED__)return;",
    "try{Object.defineProperty(client,'__BC_E2E_API_WRAPPED__',{value:true,configurable:false});}catch(_){}",
    "const wrapped=[];",
    "['rpc','from'].forEach(function(method){",
    "const original=client[method];if(typeof original!=='function')return;",
    "try{client[method]=function(){const args=Array.prototype.slice.call(arguments);record(method,args[0],(new Error('BattleCruiser startup '+method+' '+String(args[0]||''))).stack);return original.apply(this,args);};if(client[method]!==original)wrapped.push(method);}catch(error){window.__BC_E2E_API_PROBE_STATE__.error=String(error&&error.message||error);}",
    "});",
    "window.__BC_E2E_API_PROBE_STATE__.clientWrapped=wrapped.length>0;",
    "window.__BC_E2E_API_PROBE_STATE__.methods=wrapped;",
    "}",
    "function wrapSupabase(value){",
    "if(!value||typeof value.createClient!=='function'||value.__BC_E2E_API_CREATE_WRAPPED__)return;",
    "const original=value.createClient;",
    "try{Object.defineProperty(value,'__BC_E2E_API_CREATE_WRAPPED__',{value:true,configurable:false});}catch(_){}",
    "try{value.createClient=function(){const client=original.apply(this,arguments);wrapClient(client);return client;};}catch(error){window.__BC_E2E_API_PROBE_STATE__.error=String(error&&error.message||error);}",
    "}",
    "let current;",
    "try{current=window.supabase;Object.defineProperty(window,'supabase',{configurable:true,enumerable:true,get:function(){return current;},set:function(value){current=value;wrapSupabase(value);}});wrapSupabase(current);}",
    "catch(error){window.__BC_E2E_API_PROBE_STATE__.error=String(error&&error.message||error);}",
    "})();"
  ].join("\n");
}

async function waitForValue(cdp, description, expression, timeoutMs = TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await cdp.evaluate(expression);
      if (value !== null && value !== undefined && value !== false) return value;
    } catch (error) {
      lastError = error.message;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("Timeout esperando " + description + (lastError ? " (último error: " + lastError + ")" : ""));
}

const METRICS_EXPRESSION = [
  "(()=>{",
  "const nav=performance.getEntriesByType('navigation')[0]||null;",
  "const resources=performance.getEntriesByType('resource');",
  "const scripts=resources.filter(entry=>{try{return new URL(entry.name,location.href).pathname.endsWith('.js');}catch(_){return false;}});",
  "const paths=new Map();",
  "for(const entry of scripts){try{const url=new URL(entry.name,location.href);const list=paths.get(url.pathname)||[];list.push({url:entry.name,durationMs:Math.round(entry.duration*10)/10,transferSize:entry.transferSize||0,encodedBodySize:entry.encodedBodySize||0});paths.set(url.pathname,list);}catch(_){}}",
  "const duplicates=Array.from(paths.entries()).filter(([,items])=>items.length>1).map(([pathname,items])=>({pathname,requests:items}));",
  "const longTaskProbe=window.__BC_LONG_TASK_PROBE__||{supported:false,error:'probe unavailable'};",
  "const longTasks=Array.isArray(window.__BC_LONG_TASKS__)?window.__BC_LONG_TASKS__:[];",
  "const state=window.__BC_MODULE_LOAD_STATE__||{};",
  "return {capturedAt:new Date().toISOString(),elapsedMs:Math.round(performance.now()*10)/10,documentTimeOrigin:performance.timeOrigin,readyState:document.readyState,appVersion:window.__BC_VERSION__||null,uiReady:window.__BC_UI_READY_RESOLVED__===true,uiReadyDegraded:Boolean(window.__BC_UI_READY_DEGRADED__),moduleStatus:state.status||null,core:state.core||null,background:state.background||null,serviceWorker:{supported:'serviceWorker' in navigator,controlled:Boolean(navigator.serviceWorker&&navigator.serviceWorker.controller),controllerUrl:navigator.serviceWorker&&navigator.serviceWorker.controller?navigator.serviceWorker.controller.scriptURL:null},navigation:nav?{responseStartMs:Math.round(nav.responseStart*10)/10,domInteractiveMs:Math.round(nav.domInteractive*10)/10,domContentLoadedMs:Math.round(nav.domContentLoadedEventEnd*10)/10,loadEventEndMs:Math.round(nav.loadEventEnd*10)/10,transferSize:nav.transferSize||0,encodedBodySize:nav.encodedBodySize||0}:null,resources:{total:resources.length,javascriptRequests:scripts.length,javascriptTransferBytes:scripts.reduce((sum,item)=>sum+(item.transferSize||0),0),javascriptEncodedBytes:scripts.reduce((sum,item)=>sum+(item.encodedBodySize||0),0),duplicateScriptPathnames:duplicates,longTaskCount:longTaskProbe.supported?longTasks.length:null,longTaskSupported:Boolean(longTaskProbe.supported),longTaskProbe:{supported:Boolean(longTaskProbe.supported),error:longTaskProbe.error||null},longTasks}};",
  "})()"
].join("");

async function runNavigationCommand(cdp, method, params, fallbackExpression) {
  try {
    const result = await cdp.command(method, params, 15000);
    if (result.errorText) throw new Error(method + ": " + result.errorText);
    return null;
  } catch (error) {
    if (!String(error && error.message || error).includes("CDP timeout: " + method)) throw error;
    const fallback = await cdp.command("Runtime.evaluate", {
      expression: fallbackExpression,
      awaitPromise: false,
      returnByValue: true,
      userGesture: true,
    }, 15000);
    if (fallback.exceptionDetails) {
      const detail = fallback.exceptionDetails.exception && fallback.exceptionDetails.exception.description;
      throw new Error("Runtime.evaluate fallback for " + method + " failed: " + (detail || fallback.exceptionDetails.text || "unknown"));
    }
    return { method, reason: error.message, fallback: "Runtime.evaluate" };
  }
}

async function awaitNavigation(cdp, url, previousTimeOrigin) {
  const navigationFallbacks = [];
  if (previousTimeOrigin === null) {
    const fallback = await runNavigationCommand(
      cdp,
      "Page.navigate",
      { url },
      "window.location.assign(" + JSON.stringify(url) + ")"
    );
    if (fallback) navigationFallbacks.push(fallback);
    await waitForValue(cdp, "documento inicial", "document.readyState !== 'loading' ? {readyState:document.readyState,timeOrigin:performance.timeOrigin} : null");
  } else {
    const fallback = await runNavigationCommand(cdp, "Page.reload", { ignoreCache: false }, "window.location.reload()");
    if (fallback) navigationFallbacks.push(fallback);
    await waitForValue(cdp, "nuevo documento tras reload", "document.readyState !== 'loading' && performance.timeOrigin !== " + JSON.stringify(previousTimeOrigin) + " ? {readyState:document.readyState,timeOrigin:performance.timeOrigin} : null");
  }

  const core = await waitForValue(cdp, "UI core ready",
    "window.__BC_UI_READY_RESOLVED__ === true ? {elapsedMs:Math.round(performance.now()*10)/10,degraded:Boolean(window.__BC_UI_READY_DEGRADED__),state:window.__BC_MODULE_LOAD_STATE__||null} : null");
  const background = await waitForValue(cdp, "background modules ready",
    "(()=>{const s=window.__BC_MODULE_LOAD_STATE__;return window.__BC_UI_READY_RESOLVED__===true&&s&&s.background&&s.background.pending===false?{elapsedMs:Math.round(performance.now()*10)/10,status:s.status,state:s}:null})()");
  await waitForValue(cdp, "document complete", "document.readyState === 'complete' ? true : null", 30000);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const metrics = await cdp.evaluate(METRICS_EXPRESSION);
  metrics.serviceWorker = await cdp.evaluate("(async()=>{if(!('serviceWorker' in navigator))return {supported:false,controlled:false};const r=await navigator.serviceWorker.getRegistration();const c=navigator.serviceWorker.controller;return {supported:true,controlled:Boolean(c),controllerUrl:c&&c.scriptURL||null,scope:r&&r.scope||null,activeState:r&&r.active&&r.active.state||null,waitingState:r&&r.waiting&&r.waiting.state||null,installingState:r&&r.installing&&r.installing.state||null}})()");
  return {
    coreReadyMs: core.elapsedMs,
    coreDegraded: core.degraded,
    backgroundReadyMs: background.elapsedMs,
    moduleStatus: background.status,
    moduleState: background.state || null,
    navigationFallbacks,
    metrics,
  };
}

function summarizeModuleGroup(group) {
  if (!group || typeof group !== "object") return null;
  const results = Array.isArray(group.results) ? group.results : [];
  const problems = results
    .filter((item) => item && (item.status === "failed" || item.status === "timed_out"))
    .map((item) => ({
      name: item.name || null,
      status: item.status || null,
      url: item.url || null,
      reason: item.reason || item.error || null,
    }));
  return {
    total: Number.isFinite(group.total) ? group.total : results.length,
    loaded: Number.isFinite(group.loaded) ? group.loaded : null,
    failed: Number.isFinite(group.failed) ? group.failed : problems.filter((item) => item.status === "failed").length,
    timedOut: Number.isFinite(group.timedOut) ? group.timedOut : problems.filter((item) => item.status === "timed_out").length,
    problems,
  };
}

function summarizeModuleState(state) {
  if (!state || typeof state !== "object") return null;
  return {
    status: state.status || null,
    total: Number.isFinite(state.total) ? state.total : null,
    loaded: Number.isFinite(state.loaded) ? state.loaded : null,
    failed: Number.isFinite(state.failed) ? state.failed : null,
    timedOut: Number.isFinite(state.timedOut) ? state.timedOut : null,
    core: summarizeModuleGroup(state.core),
    background: summarizeModuleGroup(state.background),
    headerActions: state.headerActions || null,
  };
}

async function runSample(kind, index, browserPath) {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bc-startup-" + kind + "-" + index + "-"));
  let browserProcess = null;
  let socket = null;
  try {
    browserProcess = spawn(browserPath, [
      "--headless=new", "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu",
      "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync",
      "--disable-translate", "--remote-debugging-port=0", "--remote-allow-origins=*",
      "--user-data-dir=" + userDataDir, "about:blank",
    ], { stdio: "ignore", windowsHide: true });

    const activePortPath = path.join(userDataDir, "DevToolsActivePort");
    let port = null;
    const portDeadline = Date.now() + 30000;
    while (Date.now() < portDeadline && !port) {
      if (browserProcess.exitCode !== null) throw new Error("Browser exited before DevTools initialization (exit " + browserProcess.exitCode + ").");
      try {
        const value = Number(fs.readFileSync(activePortPath, "utf8").split(/\r?\n/)[0]);
        if (value > 0) port = value;
      } catch (_) {}
      if (!port) await new Promise((resolve) => setTimeout(resolve, 200));
    }
    assert(port, "Chromium did not publish DevToolsActivePort.");

    let targets = [];
    const targetDeadline = Date.now() + 15000;
    while (Date.now() < targetDeadline && !targets.some((target) => target.type === "page" && target.webSocketDebuggerUrl)) {
      try { targets = await localJson("http://127.0.0.1:" + port + "/json/list"); } catch (_) {}
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const target = targets.find((item) => item.type === "page" && item.webSocketDebuggerUrl);
    assert(target, "No Chromium page target found.");

    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timeout opening DevTools WebSocket.")), 10000);
      socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("Could not open DevTools WebSocket.")); }, { once: true });
    });

    const cdp = createCdpClient(socket);
    await cdp.command("Page.enable");
    await cdp.command("Page.addScriptToEvaluateOnNewDocument", { source: apiInstrumentationSource() });
    await cdp.command("Runtime.enable");
    await cdp.command("Debugger.enable");
    await cdp.command("Network.enable");
    await cdp.command("Network.setCacheDisabled", { cacheDisabled: kind === "cold" });
    await cdp.command("Network.setBypassServiceWorker", { bypass: false });

    let measured;
    if (kind === "cold") {
      cdp.setPhase("cold");
      measured = await awaitNavigation(cdp, BASE_URL + "/", null);
    } else {
      cdp.setPhase("warmup");
      await awaitNavigation(cdp, BASE_URL + "/", null);
      // A fresh Chromium profile can finish rendering before the Service Worker
      // finishes activation. Starting the measured reload too early creates a
      // false "warm" sample that is still uncontrolled. Wait for an activated
      // worker in scope before starting the measured navigation.
      const warmupServiceWorker = await waitForValue(
        cdp,
        "Service Worker activated after warm-up navigation",
        '(async()=>{if(!("serviceWorker" in navigator))return null;const r=await navigator.serviceWorker.getRegistration();return r&&r.active&&r.active.state==="activated"?{scope:r.scope,activeState:r.active.state,scriptURL:r.active.scriptURL}:null})()',
        20000
      );
      let warmupControlNavigation = null;
      const warmupController = await cdp.evaluate("navigator.serviceWorker && navigator.serviceWorker.controller ? navigator.serviceWorker.controller.scriptURL : null");
      if (!warmupController) {
        const beforeControlNavigation = await cdp.evaluate("performance.timeOrigin");
        cdp.setPhase("warmup-control");
        const reloadFallback = await runNavigationCommand(cdp, "Page.reload", { ignoreCache: false }, "window.location.reload()");
        await waitForValue(
          cdp,
          "new document while establishing Service Worker control",
          "document.readyState !== 'loading' && performance.timeOrigin !== " + JSON.stringify(beforeControlNavigation) + " ? true : null",
          30000
        );
        const controlUrl = await waitForValue(
          cdp,
          "Service Worker control after activation navigation",
          "navigator.serviceWorker && navigator.serviceWorker.controller && navigator.serviceWorker.controller.scriptURL.endsWith('/service-worker.js') ? navigator.serviceWorker.controller.scriptURL : null",
          20000
        );
        await waitForValue(cdp, "document complete after Service Worker control", "document.readyState === 'complete' ? true : null", 30000);
        warmupControlNavigation = { performed: true, reloadFallback, controllerUrl: controlUrl };
      } else {
        warmupControlNavigation = { performed: false, controllerUrl: warmupController };
      }
      const previousTimeOrigin = await cdp.evaluate("performance.timeOrigin");
      cdp.setPhase("warm");
      measured = await awaitNavigation(cdp, null, previousTimeOrigin);
      measured.warmupServiceWorker = warmupServiceWorker;
      measured.warmupControlNavigation = warmupControlNavigation;
    }

    const snapshot = measured.metrics;
    const startupApiCalls = await cdp.evaluate("window.__BC_E2E_API_CALLS__ || []");
    const apiProbeState = await cdp.evaluate("window.__BC_E2E_API_PROBE_STATE__ || null");
    assert(snapshot && snapshot.uiReady && snapshot.moduleStatus, "Missing app readiness evidence.");
    assert(apiProbeState && apiProbeState.clientWrapped && apiProbeState.methods.includes("rpc") && apiProbeState.methods.includes("from"),
      "Could not instrument Supabase client.rpc/client.from call sites: " + JSON.stringify(apiProbeState));
    const measuredRequests = cdp.requests.filter((item) => item.phase === kind);
    const measuredResponses = cdp.responses.filter((item) => item.phase === kind);
    const parsedExternalScripts = cdp.scriptEvents.filter((item) => {
      if (item.phase !== kind || !item.url) return false;
      try { return new URL(item.url).pathname.endsWith(".js"); } catch (_) { return false; }
    });
    const parsedScriptsByPath = new Map();
    for (const item of parsedExternalScripts) {
      try {
        const pathname = new URL(item.url).pathname;
        const list = parsedScriptsByPath.get(pathname) || [];
        list.push(item);
        parsedScriptsByPath.set(pathname, list);
      } catch (_) {}
    }
    const duplicateScriptParsedPathnames = Array.from(parsedScriptsByPath.entries())
      .filter(([, items]) => items.length > 1)
      .map(([pathname, items]) => ({ pathname, scripts: items }));
    const byPath = new Map();
    for (const item of measuredResponses) {
      try {
        const pathname = new URL(item.url).pathname;
        const list = byPath.get(pathname) || [];
        list.push(item);
        byPath.set(pathname, list);
      } catch (_) {}
    }
    const repeatedPathnames = Array.from(byPath.entries()).filter(([, items]) => items.length > 1)
      .map(([pathname, items]) => ({ pathname, requests: items }));
    const networkFailures = cdp.failedRequests.filter((item) => item.phase === kind);
    const httpErrors = measuredResponses.filter((item) => item.status >= 400);
    const rootResponse = measuredResponses.find((item) => {
      try { const url = new URL(item.url); return url.origin === new URL(BASE_URL).origin && url.pathname === "/" && item.status === 200; }
      catch (_) { return false; }
    });
    assert(rootResponse, "No HTTP 200 document response observed for the measured navigation.");

    const healthReasons = [];
    if (snapshot.moduleStatus !== "ready") healthReasons.push("module_status:" + String(snapshot.moduleStatus || "missing"));
    if (measured.coreDegraded) healthReasons.push("core_degraded");
    if (kind === "warm" && !(snapshot.serviceWorker && snapshot.serviceWorker.controlled)) healthReasons.push("warm_service_worker_not_controlling");
    if (duplicateScriptParsedPathnames.length) healthReasons.push("duplicate_parsed_scripts:" + duplicateScriptParsedPathnames.length);
    const moduleDiagnostics = summarizeModuleState(measured.moduleState);
    const healthy = healthReasons.length === 0;
    if (!healthy) {
      console.warn("[STARTUP BENCHMARK] degraded sample diagnostics", JSON.stringify({
        kind, index, healthReasons, moduleDiagnostics,
      }));
    }
    return {
      kind,
      index,
      status: healthy ? "PASS" : "FAIL",
      health: healthy ? "ready" : "degraded",
      healthReasons,
      moduleDiagnostics,
      browser: path.basename(browserPath),
      profile: "independent temporary Chromium user-data-dir",
      cache: kind === "cold" ? "HTTP cache disabled; Service Worker enabled" : "HTTP cache enabled; warm-up navigation in same isolated profile; Service Worker enabled",
      timings: {
        coreReadyMs: measured.coreReadyMs,
        backgroundReadyMs: measured.backgroundReadyMs,
        domContentLoadedMs: snapshot.navigation && snapshot.navigation.domContentLoadedMs,
        loadEventEndMs: snapshot.navigation && snapshot.navigation.loadEventEndMs,
      },
      version: snapshot.appVersion,
      moduleStatus: snapshot.moduleStatus,
      coreDegraded: measured.coreDegraded,
      navigationFallbacks: measured.navigationFallbacks,
      warmupServiceWorker: measured.warmupServiceWorker || null,
      serviceWorker: snapshot.serviceWorker,
      network: {
        requestCount: measuredRequests.length,
        requests: measuredRequests,
        startupApiCalls,
        apiProbeState,
        failedRequestCount: networkFailures.length,
        failedRequests: networkFailures,
        httpErrorCount: httpErrors.length,
        httpErrors,
        repeatedPathnames,
        parsedExternalScripts,
        duplicateScriptParsedPathnames,
        responses: measuredResponses,
      },
      resources: snapshot.resources,
      navigation: snapshot.navigation,
      documentTimeOrigin: snapshot.documentTimeOrigin,
    };
  } catch (error) {
    return {
      kind, index, status: "FAIL", health: "unavailable",
      browser: browserPath ? path.basename(browserPath) : null,
      profile: "independent temporary Chromium user-data-dir",
      error: error && error.stack ? error.stack : String(error),
    };
  } finally {
    if (socket) { try { socket.close(); } catch (_) {} }
    if (browserProcess && browserProcess.exitCode === null) { try { browserProcess.kill(); } catch (_) {} }
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (_) {}
  }
}

async function main() {
  assert(BASE_URL, "BC_LIVE_BASE_URL o BC_STARTUP_BENCHMARK_URL es obligatorio; no se elige LIVE implícitamente.");
  assert(/^https:\/\//i.test(BASE_URL), "El benchmark requiere HTTPS.");
  assert(Number.isFinite(TIMEOUT_MS) && TIMEOUT_MS >= 15000, "Timeout de benchmark inválido.");
  const browserPath = findBrowser();
  const report = {
    test: "BattleCruiser startup benchmark — 3 isolated cold + 3 isolated warm profiles",
    startedAt: new Date().toISOString(),
    baseUrl: BASE_URL,
    sourceSha: process.env.GITHUB_SHA || null,
    runner: { platform: process.platform, nodeVersion: process.version, browser: browserPath },
    conditions: {
      sampleCountPerGroup: SAMPLE_COUNT,
      cold: "each sample launches a fresh temporary profile; HTTP cache disabled; Service Worker not bypassed",
      warm: "each sample launches a different fresh profile; one full cache-warmup navigation, wait for activated Service Worker, optional unmeasured control-establishing reload, then one measured normal reload with HTTP cache and Service Worker control",
      authentication: "not attempted; only unauthenticated public shell is measured",
      comparability: "all six samples share runner, source, URL, browser binary, and execution window",
    },
    cold: null, warm: null, summary: null, status: "RUNNING",
    notes: [
      "Cold and warm samples never share a browser process or profile across sample indexes.",
      "Warm samples measure the final normal reload; the first navigation populates cache and a separate unmeasured reload may establish Service Worker control.",
      "Long-task counts are null when the browser lacks PerformanceObserver longtask support; unsupported is never reported as zero.",
      "UI core readiness and background module readiness are measured as separate milestones.",
      "Performance samples are descriptive; without a matched baseline commit they are not a before/after improvement claim.",
      "Authenticated dashboard RPC timing is excluded unless an isolated non-business fixture is configured in a separate test."
    ],
  };

  const cold = [];
  const warm = [];
  for (let index = 1; index <= SAMPLE_COUNT; index++) {
    console.log("[STARTUP BENCHMARK] cold sample " + index + "/" + SAMPLE_COUNT);
    cold.push(await runSample("cold", index, browserPath));
  }
  for (let index = 1; index <= SAMPLE_COUNT; index++) {
    console.log("[STARTUP BENCHMARK] warm sample " + index + "/" + SAMPLE_COUNT);
    warm.push(await runSample("warm", index, browserPath));
  }
  report.cold = summarizeGroup(cold);
  report.warm = summarizeGroup(warm);
  report.summary = {
    coreReadyMs: { coldMedian: report.cold.metrics.coreReadyMs.median, warmMedian: report.warm.metrics.coreReadyMs.median },
    backgroundReadyMs: { coldMedian: report.cold.metrics.backgroundReadyMs.median, warmMedian: report.warm.metrics.backgroundReadyMs.median },
    requestCount: { coldMedian: report.cold.metrics.requestCount.median, warmMedian: report.warm.metrics.requestCount.median },
    javascriptTransferBytes: { coldMedian: report.cold.metrics.javascriptTransferBytes.median, warmMedian: report.warm.metrics.javascriptTransferBytes.median },
    interpretation: "Descriptive cold-vs-warm comparison only. A code-change improvement requires a baseline report from the same runner/browser/network conditions."
  };
  report.finishedAt = new Date().toISOString();
  report.status = report.cold.status === "PASS" && report.warm.status === "PASS" ? "PASS" : "FAIL";
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log("[STARTUP BENCHMARK] Evidence: " + REPORT_PATH);
  console.log("[STARTUP BENCHMARK] Status: " + report.status);
  if (report.status !== "PASS") process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error("[STARTUP BENCHMARK] FAIL:", error && error.stack ? error.stack : error);
    process.exitCode = 1;
  });
}

module.exports = { median, summarizeGroup };
