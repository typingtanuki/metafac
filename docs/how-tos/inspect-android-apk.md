---

id: "inspect-android-apk"
title: "Inspect Android APK metadata and signatures"
revision: 2
trailingNewlines: 1
description: "How-to for Inspect Android APK metadata and signatures; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Inspect Android APK metadata and signatures

The Rust operation is `metafac::android_apk_inspection::inspect_android_apk_system`, which inspects one repository-contained APK using `apkanalyzer` and `apksigner`. See the [Rust module contract](../../rust/src/android_apk_inspection.rs); this crate does not provide the former TypeScript `createAndroidApkInspectionStep` adapter.

`apkanalyzer` and `apksigner` must be available on `PATH`. The APK path may be relative to or absolute within the repository; symlinks and paths resolving outside the repository are rejected. Timeout defaults to 60 seconds and is bounded to five minutes.

The operation runs `apkanalyzer apk summary` and `apkanalyzer manifest print`, then `apksigner verify --print-certs`. It returns the package name, version code/name, retained manifest and signature log references, and SHA-256 of the APK inspected. It hashes the APK before and after tool execution and rejects results if the artifact changed. Full tool output remains in retained logs; manifest XML is available through `manifest_output_file`.

`signature_verified` means only that `apksigner` accepted the signature. `publisher_identity` is always `not-assessed`; the listed signer certificate SHA-256 values are fingerprints, not a trust decision. Compare them with an independently maintained trusted-certificate policy when publisher identity matters. For workflow composition, call the operation from a caller-owned `WorkflowAction` or expose its result through a caller-owned `WorkflowCheck`.

The tools execute locally and read the selected APK. They do not install, publish, or modify it. See the [Rust module contract](../../rust/src/android_apk_inspection.rs) and [capability index](../reference/capabilities.md).
