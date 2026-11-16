# Run Android Gradle managed-device tests

`runAndroidManagedDeviceTests(options, runtime?)` in `metafac/integrations/android-managed-devices` runs caller-selected Gradle tasks one at a time. The workflow adapter `createAndroidManagedDeviceTestStep(devices, runtime?)` is exported from `metafac/workflow/steps/code/android-managed-devices` and stores results under `ANDROID_MANAGED_DEVICE_RESULTS`.

```ts
import { createAndroidManagedDeviceTestStep } from "metafac/workflow/steps/code/android-managed-devices";

const step = createAndroidManagedDeviceTestStep([
  {
    name: "pixelApi30",
    task: ":app:pixelApi30DebugAndroidTest",
    profile: "Pixel 2",
    apiLevel: 30,
    systemImageSource: "aosp",
    abi: "x86_64",
    reportPaths: ["app/build/reports/androidTests/managedDevice/pixelApi30Debug/index.html"],
  },
]);
```

Select an explicit task path for each device; task names are not inferred from profiles or build variants. Local devices require the Android Emulator SDK package and the matching `system-images;android-<api>;<source>;<abi>` package. API levels below 27 are rejected. A `firebase-test-lab` provider can be selected for a task supplied by the project's Test Lab Gradle plugin; its cloud image is not reported as a local SDK requirement. This integration reports SDK prerequisites and provisioning clues from Gradle output; it does not install SDK components or configure managed-device DSL/plugin settings.

Each configuration requires one or more repository-relative `reportPaths`. Reports are checked after the task; an executed task with no existing regular report fails. Report paths are retained as evidence, not parsed into test counts. Skipped/cached and unavailable tasks are reported distinctly and do not count as an executed test. The step fails if none of the selected devices executed. The result also includes each original device configuration, task arguments, provisioning status, SDK requirements, Gradle log references, and source-tree stability.

The selected Gradle tasks execute repository-controlled build logic and may download SDK images, create local emulators, or submit tests to Firebase Test Lab. Review the project and authorize the local or cloud side effects before running. The step requires a Git repository with a HEAD commit and fails if Git-addable source files change during execution. Keep generated build and report directories ignored. See Android's [managed devices guide](https://developer.android.com/studio/test/managed-devices) and [Gradle Managed Devices DSL](https://developer.android.com/studio/test/managed-devices#configure-gradle-managed-devices).
