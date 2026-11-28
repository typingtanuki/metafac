---

id: "android-apk-inspection"
title: "Android APK inspection operation"
revision: 2
trailingNewlines: 0
---

# Android APK inspection operation

The former TypeScript workflow-step adapter is not part of the Rust crate; there is no packaged workflow-step catalog. Rust exposes direct APK inspection in [`android_apk_inspection`](../../../rust/src/android_apk_inspection.rs). It invokes local Android SDK tools and returns artifact/signature evidence; it does not produce workflow metadata. See the [usage guide](../../how-tos/inspect-android-apk.md).

Signature validity does not establish publisher identity. The caller must authorize tool execution and inspect the returned evidence.
