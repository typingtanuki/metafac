---

id: "use-gradle-dependency-verification"
title: "Verify Gradle dependencies against reviewed metadata"
revision: 2
trailingNewlines: 1
description: "How-to for Verify Gradle dependencies against reviewed metadata; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Verify Gradle dependencies against reviewed metadata

`metafac::gradle_dependency_verification::run_gradle_dependency_verification` runs one explicit Gradle task with `--dependency-verification=strict`. Gradle applies verification to resolved dependencies and plugin artifacts using `gradle/verification-metadata.xml`; checksums and trusted signing keys are governed by that file. The operation never generates or updates verification metadata.

Pass options including the SHA-256 digest obtained through an authorized review of the metadata, not by calculating and approving the current file in the same invocation. The digest comparison binds execution to exact reviewed bytes; it does not prove review correctness, signing-key authenticity, or that every `trusted-artifacts` entry is safe. Review checksums, signature keys, trusted artifacts, ignored keys, and all metadata changes. Metadata is fingerprinted again after the Gradle task; any change during execution invalidates the result.

Missing, oversized, unreadable, unreviewed, or external metadata produces a structured error before Gradle launches. Gradle-rejected malformed metadata is classified as `metadata-invalid`; a change during execution invalidates the result. Other failures are classified as verification failures, timeouts, launch failures, or task failures. Full output remains in the returned output file when Gradle ran. The task is explicit; timeout defaults to five minutes with a five-minute maximum. Execution prefers the project wrapper and never passes a metadata-write flag.

Metadata must be a regular file inside the project and at most 16 MiB. Strict mode can reject plugin artifacts as well as ordinary dependencies. It enforces only configured rules; it does not replace dependency review, repository authorization, or build-script trust. See Gradle's [dependency verification guide](https://docs.gradle.org/current/userguide/dependency_verification.html).

Choose a task that resolves the dependency configurations and plugin artifacts you intend to verify. Strict mode verifies only artifacts resolved during that invocation; `check` is an example, not a guarantee of complete coverage.
