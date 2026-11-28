---

id: "review-implementation"
title: "Review implementation"
revision: 1
trailingNewlines: 0
---

# Review implementation

The former TypeScript closed-Bead model-review action is not part of the Rust crate. Rust exposes direct tracker operations in [`task_tracker`](../../../rust/src/task_tracker.rs) and generic graph contracts in [`workflow`](../../../rust/src/workflow.rs), but no model reviewer, review findings, operator approval, or finding-creation composition. Applications supply and authorize those behaviors.
