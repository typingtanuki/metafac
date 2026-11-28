---

id: "review-closed-bead"
title: "Closed-Bead review composition"
revision: 1
trailingNewlines: 0
---

# Closed-Bead review composition

This package has no built-in closed-Bead review workflow or TypeScript step adapters. Rust exposes Beads/task-tracker operations through [`task_tracker`](../../../rust/src/task_tracker.rs) and generic caller-owned graph contracts through [`workflow`](../../../rust/src/workflow.rs); it does not provide the old repository prompt, closed-bead selection, model review, approval UI, or finding-creation step composition.

The [Rust graph example](../../../examples/workflows/compose.rs) demonstrates generic composition only. The [issue-to-reviewed-PR example](../../../examples/workflows/issue-to-reviewed-pr.rs) is a distinct caller-owned graph whose application supplies every operation; neither implements this former review flow. Applications may build their own review with explicit authorization, but must supply review/finding behavior and policy rather than rely on the removed TypeScript sample.
