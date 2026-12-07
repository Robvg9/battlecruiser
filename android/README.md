# BattleCruiser for Android — candidate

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
