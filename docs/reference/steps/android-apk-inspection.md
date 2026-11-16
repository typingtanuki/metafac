# Android APK inspection step

`createAndroidApkInspectionStep(selection, runtime?)` creates one caller-owned step that runs `apkanalyzer` and `apksigner` against an APK within the input `repositoryPath`.

- `selection.apkPath`: repository-relative or absolute APK path; the resolved regular file must remain inside the repository.
- `selection.timeoutMs`: optional per-command timeout from 1,000 to 300,000 milliseconds; defaults to 60,000.
- Input: `{ repositoryPath }`.
- Required tools: `apkanalyzer` and `apksigner` on `PATH`.
- Result evidence: appends `AndroidApkInspectionResult` to workflow metadata key `ANDROID_APK_INSPECTION_RESULTS`.
- Failure: tool launch/timeout/analyzer errors throw; failed signature verification records evidence and fails the step.
- Effects: local tool execution and read-only APK inspection.

Evidence includes the APK SHA-256, package/version metadata, retained manifest and signature output references, signature verification status, and signer certificate SHA-256 fingerprints. The APK is fingerprinted before and after inspection; a changed artifact invalidates the result. Signature validity does not establish publisher identity; `publisherIdentity` is always `not-assessed`.

The direct operation and workflow step are documented in the [usage guide](../../how-to-guides/inspect-android-apk.md).
