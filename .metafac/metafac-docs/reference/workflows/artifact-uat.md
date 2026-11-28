---

id: "artifact-uat"
title: "Artifact acceptance composition"
revision: 1
trailingNewlines: 1
---

# Artifact acceptance composition

The former `.metafac/scripts/artifact-uat-sample.ts` was removed with the TypeScript workflow implementation. Rust has no packaged artifact-UAT workflow or step adapter. The generic [`container_check`](../../../rust/src/container_check.rs) module provides a direct container command operation, but it does not build an artifact, copy it into a container, bind acceptance evidence to a prior build, or compose an artifact-UAT workflow.

Callers who combine a build, artifact selection, and container check must supply and authorize each operation, pin/trust the image, ensure acceptance tests exercise rather than rebuild the artifact, and define source/artifact identity and recovery policy. A container is not a security boundary from a privileged host daemon. See the [Rust library API](../library-api.md) for module boundaries.
