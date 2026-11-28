---

id: "review-request-compliance"
title: "Review request compliance"
revision: 1
trailingNewlines: 1
---

# Review request compliance

The former TypeScript model-backed request-review step and source-bound review gate are not part of the Rust crate. Rust's generic [`workflow`](../../../rust/src/workflow.rs) module provides graph contracts only; callers supply review actions, evidence, approval conditions, and authorization policy.
