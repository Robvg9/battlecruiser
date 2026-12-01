# BattleCruiser change fast lane

Use this loop for a small UI/module change before running the complete suite.

## 1. Edit the module

Make the code change in the owning module. When its public asset version must change, increment the module's first-line version marker, for example:

```js
// v7.80 — brief description of the change.
```

Do not bump the global application/Service Worker release version for an isolated module edit unless the app shell itself changed.

## 2. Synchronize cache keys and regression assertions

Run:

```bash
npm run assets:sync
npm run assets:check
```

`assets:sync` treats the module marker as the source of truth and synchronizes the dynamic loader entry, the Service Worker precache entry, and positive test assertions that pin that module's version. Negative assertions that intentionally verify old versions are absent are preserved.

`assets:check` is read-only. CI runs it before the test suites, so a mismatch is reported before the longer integration tests start.

## 3. Run the focused Jornada lane

```bash
npm run test:fast-jornada
```

This runs the personal dashboard, monthly calendar, Step 7 contract, and global version-alignment tests. Fix failures here before the full suite.

## 4. Run the full suite before opening the PR

```bash
npm test
```

CI keeps the full suite and preview E2E in the Quality workflow. The separate Windows workflow continues its environment and focused diagnostics on PRs, but avoids running the same 225-file suite a second time. It still runs the full suite on main pushes and manual dispatches.

## Guardrails

- Keep one canonical module version in the module header.
- Do not update production data, migrations, or Worker deployments as part of this asset-sync step.
- Do not replace the full suite with focused tests; the focused lane is a fast feedback loop, not a release gate.
- Keep the preview Worker shared and serialized; do not create per-PR Workers.
