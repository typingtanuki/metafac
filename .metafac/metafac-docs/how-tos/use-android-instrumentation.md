---

id: "use-android-instrumentation"
title: "Run scoped Android instrumentation tests"
revision: 2
trailingNewlines: 1
description: "How-to for Run scoped Android instrumentation tests; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Run scoped Android instrumentation tests

The Rust operation is `metafac::android_instrumentation::run_android_instrumentation_tests`. It runs one explicit Android test class or method on selected ADB devices and requires host authorization for the exact device actions. See the [Rust module contract](../../rust/src/android_instrumentation.rs) for the typed options, results, and runtime.

For workflow composition, call the operation from a caller-owned `WorkflowAction` or use a caller-owned `WorkflowCheck` to interpret its result; the Rust crate has no TypeScript `createAndroidInstrumentationTestStep` adapter. Keep the authorization policy in trusted host code.

Each run requires 1–16 unique connected and authorized serials, one fully qualified test class or `class#method` filter, the test APK package, and instrumentation runner class. Wildcards and whole-package runs are rejected. The timeout applies separately to each selected device; it defaults to five minutes and is bounded to 1 second–30 minutes. Calls run sequentially with `adb -s SERIAL shell am instrument -w -r -e class FILTER PACKAGE/RUNNER`. Both the app APK and test APK must already be installed on every selected device; this operation does not build or install them.

The host implements `AndroidDeviceMutationAuthorizer` and returns `Result<bool, String>` for the exact request set before any test command runs. Denial or callback error fails closed. APK transfer and installation also require authorization; when installation is selected, the authorization request includes distinct push and install mutations. This is policy plumbing, not an approval prompt or a sandbox; implement it in trusted host code.

The result retains per-device serial, test arguments, started-test count, instrumentation completion code, exit status, and full-output log reference. A nonzero exit, timeout, runner failure, missing successful completion marker, or no test-start status fails that device and the aggregate operation. The runner continues to other selected serials after a device test failure. ADB discovery, unavailable selected serials, or authorization failures stop before any device mutation. Earlier device changes are not rolled back. Review output before sharing because test logs may contain project/device data.

This operation executes installed test code on a real device or emulator and may alter its app data or device state. Authorize the exact serials and filter before use. See Android's [command-line instrumentation guide](https://developer.android.com/studio/test/command-line#run-tests-with-adb) and [AndroidJUnitRunner options](https://developer.android.com/reference/androidx/test/runner/AndroidJUnitRunner).
