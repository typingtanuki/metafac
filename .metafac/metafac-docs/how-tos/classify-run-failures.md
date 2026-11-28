---

id: "classify-run-failures"
title: "Classify run failures for recovery"
revision: 2
trailingNewlines: 1
description: "How-to for Classify run failures for recovery; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Classify run failures for recovery

`metafac::workflow_failure_taxonomy::classify_run_failure` maps known typed errors into a category, status, and recovery guidance. Unknown errors remain blocked for inspection; the classifier never marks an ambiguous outcome safe to retry.

```rust
use metafac::process_diagnostics::{AgentFailureError, AgentFailureKind};
use metafac::workflow_failure_taxonomy::{
    classify_run_failure, HumanHandoffError, RunFailureStatus,
};

let error = AgentFailureError::new(AgentFailureKind::Timeout, "tool timed out");
let disposition = classify_run_failure(&error);
if disposition.status == RunFailureStatus::Blocked {
    eprintln!("{}: {}", disposition.message, disposition.recovery_guidance);
}

let approval_needed = HumanHandoffError::new("Production rollout needs operator approval");
let disposition = classify_run_failure(&approval_needed);
assert_eq!(disposition.status, RunFailureStatus::WaitingHuman);
```

Mappings are explicit: test failures and malformed output are code failures; missing tools and timeouts are environment blockers; authorization denials are policy blockers; `HumanHandoffError` is a human handoff. Arbitrary errors remain `Unknown` and blocked. Guidance is diagnostic, not authorization: hosts must verify provider state and obtain the appropriate human or policy decision before retrying or mutating.

These are direct Rust operations, not workflow-step adapters.
