---

id: "retain-artifacts"
title: "Retain workflow artifacts safely"
revision: 2
trailingNewlines: 1
description: "How-to for Retain workflow artifacts safely; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Retain workflow artifacts safely

`metafac::workflow_artifact_retention::plan_artifact_cleanup` applies an age window while protecting active artifacts, release evidence, and artifacts referenced by active runs. It returns eligible IDs and explicit retention reasons; it performs no deletion.

```rust
use metafac::workflow_artifact_retention::{
    plan_artifact_cleanup, ArtifactRetentionPolicy, RetainedArtifact,
};

let artifacts = vec![RetainedArtifact {
    id: "build-42".into(),
    created_at: "2026-01-01T00:00:00Z".into(),
    active: false,
    required_for_release: false,
    referenced_by_active_run: false,
}];
let plan = plan_artifact_cleanup(
    &artifacts,
    &ArtifactRetentionPolicy { retention_ms: 30 * 24 * 60 * 60 * 1000, now: None },
)?;
// Resolve eligible IDs in the artifact store and authorize deletion separately.
```

The inventory must come from a consistent store snapshot. Re-check active references and release requirements immediately before separately authorized deletion to close inventory/delete races. This operation cannot protect references it is not told about. Invalid/future timestamps, duplicate IDs, and invalid policy values fail instead of broadening eligibility. This is a direct operation, not a workflow-step adapter.
