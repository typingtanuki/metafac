---

id: "feature-workflows"
title: "Caller-owned Rust workflow composition"
revision: 2
trailingNewlines: 0
---

# Caller-owned Rust workflow composition

Metafac has no packaged workflow adapter or catalog, and the former TypeScript feature-workflow composition is not part of the Rust API. The Rust crate supplies a generic graph contract and execution utilities, not feature-specific prompts, model selection/review, task-tracker steps, technology presets, or commit composition. See the [workflow module](../../../rust/src/workflow.rs) and [composition example](../../../examples/workflows/compose.rs) for the current caller-owned graph API.

The separate [issue-to-reviewed-PR example](../../../examples/workflows/issue-to-reviewed-pr.rs) shows one application-owned graph and requires callers to provide every operation. It is not a default workflow or a replacement feature workflow. Rust utility modules such as [`task_tracker`](../../../rust/src/task_tracker.rs), [`technology_commands`](../../../rust/src/technology_commands.rs), and [`lighthouse`](../../../rust/src/lighthouse.rs) expose focused operations only; callers decide whether, where, and how to use them.

## Unsupported former composition

The former feature flow's prompt-for-request/repository, Beads detection, task-tracker detection, clean-tree gate, developer/reviewer model selection, implementation and model-backed review actions, documentation update, Lighthouse audit step integration, commit step, and task creation/closure sequence do not exist as a packaged Rust workflow or step adapters. Rust's generic graph API does not implement these policies. Applications may supply their own operations and graph, but must not assume the old TypeScript sample is executable or supported.

## Authorization and effects

Workflow graph definitions describe actions and effects; constructing or validating a graph does not perform those actions or grant authorization. Callers must independently authorize local execution, repository mutation, tracker writes, and any remote operations. Review and validation evidence, commit scope, retries, and uncertain remote outcomes remain caller policy. Preview/simulation are analysis utilities, not execution or authorization. See the [workflow utilities guide](../../how-tos/use-commit-bound-ci-feedback.md) for an example of a focused Rust workflow utility.
