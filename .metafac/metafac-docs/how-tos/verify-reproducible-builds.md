---

id: "verify-reproducible-builds"
title: "Verify reproducible build outputs"
revision: 2
trailingNewlines: 1
description: "How-to for Verify reproducible build outputs; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Verify reproducible build outputs

Use `metafac::reproducible_builds::verify_reproducible_build(source_revision, known_nondeterminism, runtime)` to compare two builds of one pinned source revision. Implement `ReproducibleBuildRuntime::build` to return a `ReproducibleBuildAttempt` containing the full source revision, workspace path, artifact path, and toolchain map for each attempt.

The runtime must build the exact commit in distinct isolated workspaces. The verifier rejects revision mismatch and workspace reuse, hashes each regular artifact, and reports reproducible only when both artifact digests and toolchain maps match. Known-nondeterminism labels are recorded but never excuse digest mismatches.

The crate does not create sandboxes, pin dependencies, sanitize build environments, or independently verify runtime claims. The host must provide isolated environments and truthful toolchain evidence and authorize any project-controlled build scripts.

See [`metafac::reproducible_builds`](../../rust/src/reproducible_builds.rs). The former TypeScript integration name is not a Rust API.
