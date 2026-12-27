"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const auth=fs.readFileSync("public/js/auth.js","utf8");

test("transient Auth restore failures keep the stored session and retry with capped backoff",()=>{
  const start=auth.indexOf("function bcScheduleGetSessionRetry");
  const end=auth.indexOf("function bcAuthDiagnostic",start);
  const retry=auth.slice(start,end);
  assert.ok(start>=0&&end>start);
  assert.match(retry,/bcAuthStoragePresence\(\) !== 'PRESENT'/);
  assert.match(retry,/Math\.min\(30000/);
  assert.doesNotMatch(retry,/_bcAuthGetSessionRetryAttempts\s*>=\s*2/);
  assert.match(auth,/GETSESSION_EMPTY_WITH_STORED_KEY/);
  assert.match(auth,/bc:backend-reconnected/);
});

test("only an explicit SIGNED_OUT event returns an active workspace to login",()=>{
  const start=auth.indexOf("client.auth.onAuthStateChange(function (event, session)");
  const end=auth.indexOf("const PREVIEW_HOST_PATTERN",start);
  const listener=auth.slice(start,end);
  assert.ok(start>=0&&end>start);
  assert.match(listener,/event === "SIGNED_OUT"[\s\S]*showLogin\(\)/);
  assert.doesNotMatch(listener,/AUTH_EVENT_.*_NO_SESSION[\s\S]*showLogin\(\)/);
  assert.match(listener,/A non-terminal Auth event without a session does not prove SIGNED_OUT/);
});

test("boot timeout does not discard a recoverable session stored on the device",()=>{
  assert.match(auth,/var storedSession = bcAuthStoragePresence\(\) === "PRESENT"/);
  assert.match(auth,/if \(storedSession && !terminalAuthError\)/);
  assert.match(auth,/Tu sesión guardada no se ha borrado/);
});
