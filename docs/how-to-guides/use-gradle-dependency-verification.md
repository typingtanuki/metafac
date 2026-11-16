# Verify Gradle dependencies against reviewed metadata

`runGradleDependencyVerification` runs one explicit Gradle task with `--dependency-verification=strict`. Gradle applies this verification to resolved dependencies and plugin artifacts using the repository's `gradle/verification-metadata.xml`; checksums and trusted signing keys are governed by that file. The integration never generates or updates verification metadata.

```ts
import { runGradleDependencyVerification } from "metafac/integrations/gradle-dependency-verification";

// Supplied by the host's review policy after a human reviews this exact file.
const approvedDigest = reviewedMetadataSha256;
const result = await runGradleDependencyVerification({
  projectPath,
  task: "check",
  reviewedMetadataSha256: approvedDigest,
});

if (!result.passed) {
  throw new Error(`${result.error?.code}: ${result.error?.summary}`);
}
```

The caller must obtain `reviewedMetadataSha256` from an authorized review of the metadata—not by calculating and approving the current file in the same invocation. The SHA-256 comparison binds execution to the exact reviewed bytes; it does not prove that the review was correct, that signing keys are authentic, or that every configured `trusted-artifacts` entry is safe. Review checksums, signature keys, trusted artifacts, ignored keys, and all metadata changes. Metadata is fingerprinted again after the Gradle task; any change during execution invalidates the result.

Missing, oversized, unreadable, unreviewed, or external metadata produces a structured error before Gradle launches. Gradle-rejected malformed metadata is classified as `metadata-invalid`; a metadata change during execution invalidates the result. Other Gradle failures are classified as dependency-verification failures, timeouts, launch failures, or task failures. Full output remains in the returned `outputFile` when Gradle ran. The task is explicit; timeout defaults to five minutes with a five-minute maximum. Execution prefers the project wrapper and never passes a metadata-write flag.

The metadata file must be a regular file inside the project and at most 16 MiB. Gradle strict mode can reject plugin artifacts as well as ordinary dependencies. It only enforces the rules configured in the reviewed metadata; it does not replace dependency review, repository authorization, or build-script trust. See the [Gradle dependency verification guide](https://docs.gradle.org/current/userguide/dependency_verification.html) for Gradle's checksum, signature, and metadata semantics.

Choose a task that resolves the dependency configurations and plugin artifacts you intend to verify. Strict mode only verifies artifacts resolved during that invocation; `check` is an example, not a guarantee of complete configuration coverage.
