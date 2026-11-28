---

id: "android-instrumentation"
title: "Android instrumentation operation"
revision: 2
trailingNewlines: 0
---

# Android instrumentation operation

The former TypeScript `createAndroidInstrumentationTestStep` adapter is not part of the Rust crate; there is no packaged workflow-step catalog. The Rust direct operation is [`run_android_instrumentation_tests`](../../../rust/src/android_instrumentation.rs), which accepts explicit device/test selection and a caller-owned authorization callback. See the [usage guide](../../how-tos/use-android-instrumentation.md).

The operation runs the selected instrumentation tests on already-installed APKs; it does not build or install them. Instrumentation executes project-controlled test code on connected devices and may change app/device state. The host must authorize the exact request set; this direct Rust operation is not a workflow adapter and does not itself prompt for user consent. See Android's [instrumentation CLI contract](https://developer.android.com/studio/test/command-line#run-tests-with-adb).
