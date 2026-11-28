---

id: "use-android-managed-devices"
title: "Run Android Gradle managed-device tests"
revision: 2
trailingNewlines: 1
description: "How-to for Run Android Gradle managed-device tests; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Run Android Gradle managed-device tests

The Rust operation is `metafac::android_managed_devices::run_android_managed_device_tests`; it runs caller-selected Gradle tasks one at a time. See the [Rust module contract](../../rust/src/android_managed_devices.rs) for exact configuration, result, and runtime types. The Rust crate does not provide the former TypeScript `createAndroidManagedDeviceTestStep` adapter.

For workflow composition, call the operation from a caller-owned `WorkflowAction` or evaluate its result through a caller-owned `WorkflowCheck`.

Select an explicit task path for each device; task names are not inferred from profiles or build variants. Local devices require the Android Emulator SDK package and the matching `system-images;android-<api>;<source>;<abi>` package. API levels below 27 are rejected. A `firebase-test-lab` provider can be selected for a task supplied by the project's Test Lab Gradle plugin; its cloud image is not reported as a local SDK requirement. This integration reports SDK prerequisites and provisioning clues from Gradle output; it does not install SDK components or configure managed-device DSL/plugin settings.

Each configuration requires one or more repository-relative `report_paths`. Reports are checked after the task; an executed task with no existing regular report fails. Report paths are retained as evidence, not parsed into test counts. Skipped/cached and unavailable tasks are reported distinctly and do not count as an executed test. The result also includes each original device configuration, task arguments, provisioning status, SDK requirements, Gradle log references, and source-tree stability.

The selected Gradle tasks execute repository-controlled build logic and may download SDK images, create local emulators, or submit tests to Firebase Test Lab. Review the project and authorize the local or cloud side effects before running. The operation requires a Git repository with a HEAD commit and fails if Git-addable source files change during execution. Keep generated build and report directories ignored. See Android's [managed devices guide](https://developer.android.com/studio/test/managed-devices) and [Gradle Managed Devices DSL](https://developer.android.com/studio/test/managed-devices#configure-gradle-managed-devices).
