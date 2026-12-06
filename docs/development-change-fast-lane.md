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

`assets:check` is read-only. It is included in the local `check:change` command and also runs as an independent step in both CI workflows, so an inconsistent cache key or stale positive test assertion is reported before the longer test suite.

The synchronizer is initially scoped to `bc7-jornada-ui.js`; expand its asset list only after auditing each module's version convention.

## 3. Run the change-aware validator

```bash
npm run check:change
```

The validator is a local-only fast feedback tool. It classifies changed files, checks release coherence, syntax-checks changed JavaScript, and runs the mapped focused tests. Database migrations, dependency/runtime configuration, workflow changes, unclassified code, deletions, and renames require the complete suite. When `--base`/`--head` are supplied, both commits and their merge-base must exist; an unexpectedly empty diff fails closed rather than passing.

## CI ownership decision

`check:change` remains local-only and is intentionally not invoked by either PR workflow. Quality is the single CI owner of the complete PR suite and isolated preview E2E. Windows Smoke owns only its Windows/offline diagnostics. Running the focused validator inside either workflow would duplicate checks already covered by Quality, and changes to CI configuration would force the full suite in the validator anyway.

Both workflows independently run `assets:check`; this is not the same as running `check:change`.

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
