# Run scoped Android instrumentation tests

`runAndroidInstrumentationTests(options, authorize, runtime?)` from `metafac/integrations/android-instrumentation` runs one explicit Android test class or method on selected ADB devices. `createAndroidInstrumentationTestStep(selection, authorize, runtime?)` from `metafac/workflow/steps/code/android-instrumentation` composes it into a caller-owned workflow and records results under `ANDROID_INSTRUMENTATION_RESULTS`.

```ts
import { createAndroidInstrumentationTestStep } from "metafac/workflow/steps/code/android-instrumentation";

import type { AndroidDeviceMutation } from "metafac/integrations/android-adb";

const authorize = async (requests: readonly AndroidDeviceMutation[]) => {
  // Host-owned policy: approve only this exact serial, package, test, and operation.
  return requests.every((request) => request.operation === "run-instrumentation"
    && request.serial === "emulator-5554"
    && request.testPackage === "com.example.app.test"
    && request.runnerClass === "androidx.test.runner.AndroidJUnitRunner"
    && request.testClass === "com.example.app.LoginTest#rejectsInvalidPassword") ? "allow" : "deny";
};

const step = createAndroidInstrumentationTestStep({
  serials: ["emulator-5554"],
  testPackage: "com.example.app.test",
  runnerClass: "androidx.test.runner.AndroidJUnitRunner",
  testClass: "com.example.app.LoginTest#rejectsInvalidPassword",
  timeoutMs: 300_000,
}, authorize);
```

Each run requires 1–16 unique connected and authorized serials, one fully qualified test class or `class#method` filter, the test APK package, and instrumentation runner class. Wildcards and whole-package runs are rejected. The timeout applies separately to each selected device; it defaults to five minutes and is bounded to 1 second–30 minutes. Calls run sequentially with `adb -s SERIAL shell am instrument -w -r -e class FILTER PACKAGE/RUNNER`. Both the app APK and test APK must already be installed on every selected device; this operation does not build or install them.

A host-owned `authorize` callback is required and must return `"allow"` for the exact request set before any test command runs. Denial, unknown decisions, callback errors, and a 15-second authorization timeout fail closed. APK transfer and installation also require authorization; when installation is selected, the authorization request includes distinct push and install mutations. The callback is policy plumbing, not an approval prompt or a sandbox; implement it in trusted host code.

The result retains per-device serial, test arguments, started-test count, instrumentation completion code, exit status, and full-output log reference. A nonzero exit, timeout, runner failure, missing successful completion marker, or no test-start status fails that device and the aggregate step. The runner continues to other selected serials after a device test failure. ADB discovery, unavailable selected serials, or authorization failures stop before any device mutation. Earlier device changes are not rolled back. Review output before sharing because test logs may contain project/device data.

This operation executes installed test code on a real device or emulator and may alter its app data or device state. Authorize the exact serials and filter before use. See Android's [command-line instrumentation guide](https://developer.android.com/studio/test/command-line#run-tests-with-adb) and [AndroidJUnitRunner options](https://developer.android.com/reference/androidx/test/runner/AndroidJUnitRunner).
