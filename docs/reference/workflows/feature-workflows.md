---

id: "feature-workflows"
title: "Repository-owned factory pipelines"
revision: 3
trailingNewlines: 0
---

# Repository-owned factory pipelines

Metafac's Rust graph API can serve as the orchestration layer for a repository-owned factory pipeline. The library supplies graph contracts and execution utilities; the target repository supplies actions, checks, fixed operation choices, policy, and host integration.

Use the compile-checked [Rust composition example](../../../examples/workflows/compose.rs) as a graph-building example, not as a project factory. Keep the finished graph and its tests in the target repository so agents and teammates share one reviewed contract. The `metafac` CLI does not discover, generate, or run that repository-specific graph; the caller's application or agent host selects and invokes it.
