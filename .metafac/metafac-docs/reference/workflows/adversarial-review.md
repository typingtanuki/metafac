---

id: "adversarial-review"
title: "Adversarial review composition"
revision: 1
trailingNewlines: 1
---

# Adversarial review composition

The former `.metafac/scripts/adversarial-review-sample.ts` example was removed with the TypeScript workflow implementation. Metafac has no packaged adversarial-review workflow, workflow adapter, or review catalog in Rust. The generic caller-owned graph API in [`workflow`](../../../rust/src/workflow.rs) can host application-supplied operations, but the crate does not provide architecture/security/test review callbacks, rework logic, finding schemas/history, retry limits, or escalation policy.

The [Rust composition example](../../../examples/workflows/compose.rs) demonstrates the generic graph contract only; it does not implement adversarial review. Callers must supply and authorize their own review and rework actions and define how findings, source stability, approval, and human escalation are handled. Workflow completion alone must not be treated as approval.
