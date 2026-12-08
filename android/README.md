# BattleCruiser for Android — candidate

> Unified deployment candidate: see [activation and release contract](../docs/unified-release-activation.md). The separate manual APK and retained-OTA publication modes described below are historical; do not activate the unified production workflow until the owner-controlled signing and single production publisher have been verified.

This package embeds the exact web release and pinned Supabase browser SDK in
Android WebView assets. The trusted production HTTPS origin is mapped to local
assets only, while cross-origin API requests still reach the existing Supabase
backend. No new database keys, accounts, migrations or authentication bypasses.
First real authentication and validation require internet; offline use relies
on the existing local credential verifier, device-local IndexedDB and queue.
PWA browser data is not migrated into WebView; synchronize all pending work
before switching. The debug APK is for acceptance testing, not production use.
A persistent owner-controlled release signing key is needed before rollout;
debug builds from different runners may not update one another.

Build with JDK 17, Gradle 8.9, Android SDK 35 and Node:
`node android/prepare-assets.mjs`, then `cd android && gradle assembleDebug`.
The Android CI uploads a signed debug APK and checksum, then verifies first
launch without network on an emulator without using any real account or
submitting production operations. Real login, local session, safe queue
recovery and device acceptance remain separate validation steps.


## Internal web updates (protocol 1)

The **Preferencias > Actualizaciones de Battlecruiser > Gestionar actualizaciones** option downloads only a signed compressed web resource
bundle from the official production domain, verifies RSA/SHA-256 metadata and
the package digest, stages the full release, and changes the active release
pointer only on explicit confirmation. The WebView keeps its HTTPS origin and
IndexedDB/localStorage; no Android reinstall or data clearing occurs. The
previous local release is retained for rollback. An unsigned or failed download
does not change the active release. Do not apply while unsaved forms are open.

Production provisioning (not yet enabled):
- Use a persistent owner-controlled Android APK signing keystore; debug builds
  are only for acceptance testing. Keep applicationId unchanged.
- Use a separate RSA signing key (private key never committed) for web bundles.
  Set BC_WEB_UPDATE_PUBLIC_KEY_DER_BASE64 when building the first production APK.
- After a verified web release, prepare assets from that exact source SHA, run
  android/package-web-update.mjs with BC_WEB_UPDATE_PRIVATE_KEY_PEM in a secure
  release environment, and publish the immutable web-<hash>.json.gz and then
  latest.json to the production /android-updates/ path.
- Publish only after test gates and verify the served bytes. Never accept
  metadata from an arbitrary origin. The production publish workflow and keys
  must be configured and verified before rollout.
- Native Android SDK/permissions/bridge changes still require an Android update
  signed with the same APK key; ordinary web changes do not.

Acceptance is not limited to showing the login screen. Test with a synthetic
account/environment: offline first start after online provisioning; process
death; slow/broken backend with Wi-Fi still enabled; cached selectors for
staff, warehouses, products, categories, presentations; sales, expenses,
reinvestments, losses, transfers and inventory forms where supported by the
queue; restart with pending writes; reconnect/re-authenticate; exactly-once
replay, conflicts and denied permissions; successful signed upgrade and failed
download/invalid signature; retained IndexedDB and rollback. No production
transactions are created by these tests.


## QA device versus the permanent installation

Debug uses dev.robvg9.battlecruiser.qa; release uses
dev.robvg9.battlecruiser. Keep the QA install and the existing PWA separate.
A separate physical-device QA build uses dev.robvg9.battlecruiser.physicalqa (Gradle -PbcPhysicalQa=true), so an older QA install with a different debug certificate is never removed or overwritten. Use only synthetic data.
The permanent install must never be signed with a temporary debug certificate.
The manually dispatched signed release workflow is restricted to main and
requires the android-release environment, owner-managed signing secrets and
the expected certificate fingerprint. Do not provision secrets or publish a
release before review. Keep the private keys backed up under owner control.
The Android QA workflow runs only for native/build inputs or a manual request;
routine web changes should use signed web packages, not rebuild the APK.


## Integrated OTA deployment (disabled until provisioned)

The regular PWA deploy may include the signed Android bundle in the same
Cloudflare asset deployment. Set repository variable BC_ANDROID_OTA_ENABLED
to true only after permanent key provisioning and QA acceptance. Configure
BC_WEB_UPDATE_PUBLIC_KEY_DER_BASE64 and the secret BC_WEB_UPDATE_PRIVATE_KEY_PEM.
The deployment checks signature, key match, version, exact git SHA, compressed
bytes, required assets and then verifies the exact deployed Worker's bytes.
The packager excludes generated OTA directories and release manifests to
prevent recursive growth. No signing secret is needed by the device or the
normal PWA when this flag is disabled. A separate ephemeral-key QA workflow
tests packaging and corruption without rebuilding Android or publishing LIVE.

## Owner-local signing (no private-key upload)

The manual Android owner-local signing candidate workflow runs on main only.
It embeds the configured public OTA trust key and produces an aligned unsigned
release APK, its SHA-256 and exact source commit. The owner verifies both
before signing on a trusted workstation with the permanent keystore. Verify
the resulting APK with apksigner, compare the SHA-256 certificate fingerprint
against BC_ANDROID_CERT_SHA256, and check the release applicationId before
installation. The private signing keys never leave the owner workstation.
Keep QA and release installs separate. This does not enable the production
OTA channel; that requires independent signed-package deployment acceptance.

## Owner-local signed OTA channel

The owner signs web bundles on the trusted workstation, using the permanent
encrypted private key. Only latest.json and its content-addressed gzip package
are published on the dedicated public artifact branch. Set BC_ANDROID_OTA_SIGNED_REF
to that immutable 40-character artifact commit and enable BC_ANDROID_OTA_ENABLED.
Commit the same two signed public files into public/android-updates/ on main
through a reviewed PR; remove the obsolete content-addressed package when replacing
it. This keeps the stable Android endpoint intact even when Cloudflare Workers
Builds publishes independently of GitHub Actions. Deploy fails closed if the
tracked files differ from the immutable artifact. Both the version-specific and
stable production endpoints must return the exact signed bytes.
Deploy verifies the signature, source commit ancestry, version, package hash and
required assets before publication. Later PWA deployments retain the last signed
Android version until a new owner-signed artifact is published. The public
artifact ref must never contain credentials, private signing keys or recovery
passwords. Native changes still require an updated signed APK.