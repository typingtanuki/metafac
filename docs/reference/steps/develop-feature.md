---

id: "develop-feature"
title: "Develop feature"
revision: 1
trailingNewlines: 1
---

# Develop feature

The former TypeScript model-backed feature-development step is not part of the Rust crate. The generic [`workflow`](../../../rust/src/workflow.rs) graph API does not provide a developer model, code-generation action, or review-feedback retry loop. Applications must supply and authorize their own implementation action.
