# BattleCruiser change fast lane

Use this loop for a small UI/module change before running the complete suite.

## 1. Edit the module

Make the code change in its owning module. When its public asset version must change, increment the module's first-line marker:

```js
// v7.80 — short description of the change.
```

Do not bump the global application/Service Worker release version for an isolated module edit unless the app shell itself changed.

## 2. Synchronize the module release

Run:

```bash
npm run assets:sync
npm run assets:check
```

`assets:sync` treats the source marker as the authority and synchronizes the dynamic loader in `public/app.js`, the offline precache in `public/service-worker.js`, and positive test assertions that pin the module's version. It preserves negative assertions that intentionally verify an old version is absent.

`assets:check` is read-only. It is part of `check:change` and both CI workflows, so an inconsistent cache key or stale positive test assertion is reported before the longer test suite.

The synchronizer is initially scoped to `bc7-jornada-ui.js`; expand its asset list only after auditing each module's version convention.

## 3. Run the change-aware validator

```bash
npm run check:change
```

The validator classifies changed files, checks release coherence, syntax-checks changed JavaScript, and runs the mapped focused tests. Database migrations, dependency/runtime configuration, workflow changes, and unclassified code still require the complete suite.

## 4. Run the complete suite before release

```bash
npm test
```

Focused tests accelerate feedback; they do not replace the complete release gate. Quality remains responsible for the full PR suite and isolated preview E2E. The Windows smoke workflow keeps its Windows/offline diagnostics without repeating the same full suite for each PR.

## Guardrails

- Keep one canonical module version in the module header.
- Never run the asset synchronizer against production data; it changes source/cache/test files only.
- Do not apply database migrations or deploy a Worker as part of the asset sync.
- Keep the shared preview Worker serialized; do not create a Worker per PR.
