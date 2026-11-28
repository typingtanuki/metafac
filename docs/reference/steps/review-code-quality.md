---

id: "review-code-quality"
title: "Review code quality"
revision: 1
trailingNewlines: 1
---

# Review code quality

The former TypeScript model-backed quality-review step is not part of the Rust crate. Rust's generic [`workflow`](../../../rust/src/workflow.rs) module defines caller-owned graph/action contracts but provides no model selection, code-review service, source-bound review gate, or retry policy. Applications must supply and authorize review operations themselves.
