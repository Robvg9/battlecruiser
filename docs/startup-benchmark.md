# Startup benchmark (Issue #334)

The benchmark complements the functional offline E2E. It measures the public, unauthenticated application shell only; it does not sign in, call business workflows intentionally, mutate business data, or use Supabase credentials.

## Run

Set the target explicitly and run on a machine with Node.js 24 and Chrome or Edge:

```powershell
$env:BC_STARTUP_BENCHMARK_URL = "https://bc-pr-224-battlecruiser.robvg9.workers.dev"
npm run benchmark:startup
```

CI uses the already configured PR preview URL. After a successful production deployment, the post-deploy quality workflow uses the exact Cloudflare Worker Version URL selected by the deploy provenance artifact. The script has no implicit production URL fallback.

## Sampling contract

- Cold: three separate Chromium processes, each with a new temporary user-data directory. HTTP cache is disabled and Service Worker is not bypassed.
- Warm: three other independent Chromium processes and profiles. Each profile performs one complete cache-populating navigation, waits for the Service Worker to activate, and, when the page is not yet controlled, performs a separate unmeasured control-establishing reload. The measured navigation is a subsequent normal reload with HTTP cache enabled and active Service Worker control.
- No profile or browser process is shared between sample indexes or between the cold and warm groups.
- Each measured navigation records both `__BC_UI_READY_RESOLVED__` (core shell) and `background.pending === false` (all registered background modules settled). A degraded module state fails the sample rather than being counted as ready.
- CDP `Debugger.scriptParsed` events are grouped by external `.js` pathname. Repeated parses of the same external script pathname fail the sample; the raw events and script hashes remain in the artifact.

## Evidence

The JSON artifact `test-results/battlecruiser-startup-benchmark.json` stores all six samples, profile/cache conditions, app version, Service Worker control, response statuses, failed requests with CDP initiator stack traces, Supabase client RPC/table call-site stacks (method and name only; no parameters or credentials), repeated network pathnames, external script parse events from CDP Debugger, duplicate script pathnames, JavaScript transfer and encoded bytes, long-task observer support/counts (unsupported browsers are marked unavailable, never as zero), Service Worker registration/control state, navigation milestones, and median/min/max aggregates.

Cold-versus-warm is a descriptive comparison, not a before/after claim. A performance improvement must compare reports from the same browser, runner class, URL/release, and network conditions. Authenticated dashboard/RPC timing remains a separate gate until an isolated, non-business test fixture exists.


The cold first-visit sample may not be controlled by the Service Worker because registration and activation occur during that navigation. The warm measured reload must be controlled by the active Service Worker; otherwise the sample fails. If activation finishes after the first warm-up page, the harness records a separate control-establishing navigation before measuring. The report distinguishes active, waiting, and installing states. Request initiator stacks are retained to identify modules responsible for startup API calls without changing application runtime code.


The API probe wraps the in-memory Supabase client immediately after `createClient`, recording only `rpc` or `from` plus its JavaScript call stack. Query parameters, payloads, auth tokens, user identifiers, and returned rows are deliberately not captured. Both client methods must be wrapped for the sample to pass.


Long tasks are collected by a `PerformanceObserver` installed before application scripts. If the browser does not advertise `longtask` support, each sample stores `longTaskSupported=false` and `longTaskCount=null`; the aggregate reports supported/unsupported sample counts and does not imply that no long tasks occurred.

## Authentication boundary (Issue #334)

`public/js/core.js` installs an in-memory request guard immediately after the single Supabase client is created. Until Auth reports a session with a user ID, calls to `client.rpc()` and `client.from()` are resolved locally with `BC_AUTH_REQUIRED`; neither method reaches the network. The guard changes state synchronously inside the Auth callback, then dispatches `bc:auth-session-state` on a later task so listeners do not re-enter Supabase Auth from its callback. A `SIGNED_OUT` event immediately blocks subsequent reads again. The guard does not wrap Auth endpoints such as sign-in, refresh, or `getSession()`.

The modules previously observed issuing protected reads before login now check the guard before their read path and resume or clear their view on `bc:auth-session-state`. A deterministic fake-session contract test verifies anonymous suppression, authenticated reads, logout suppression, query-builder chaining, and delayed event dispatch. This is not a login to a live business account; no Supabase user, permission, schema, or business record is created or modified.
