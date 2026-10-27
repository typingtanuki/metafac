---
name: metafac-workflow-author
description: Compose caller-owned TypeScript workflow graphs from Metafac utilities when an LLM task needs explicit sequencing.
---

# Compose a caller-owned workflow

Use this skill only when the task benefits from sequencing multiple utilities. Metafac ships no CLI, built-in workflow catalog, or task-specific graph. Prefer a direct utility API when it fully serves the task.

## Before composing

1. Read the caller repository's instructions and requirements.
2. Inspect the relevant exports and declarations under `metafac/workflow/*` and `metafac/integrations/*`.
3. Read the [feature workflow](../../../docs/reference/workflows/feature-workflows.md) or [closed-bead review](../../../docs/reference/workflows/review-closed-bead.md) sample only when it matches the task.
4. Identify side effects, credentials, error handling, and which values must flow between operations.

## Compose locally

Place a workflow in the caller's repository and export a typed `Workflow<Options>`. Import the generic contract and runner:

```ts
import type { Workflow } from "metafac/workflow/types";
import { runWorkflow } from "metafac/workflow/runner";
```

Each step should have one purpose, explicit transitions, and a minimal options type. Checks are pure; actions perform effects and update context. A conditional edge uses `{ check, onPass, onFailure }`. Every target must exist, metadata consumers must follow producers, and retry cycles must be bounded.

Do not copy Metafac integration code into the workflow. Import its exported utility instead. Keep top-level workflow module initialization free of side effects; execute only when the caller explicitly chooses to run the graph.

## Validate

Run the caller repository's typecheck, tests, and build. Exercise the graph with isolated temporary repositories and injected commands/requests for external services. Review actions for destructive operations and confirm authorization before running them.

There is no `metafac init`, `prime`, `check`, or `run` CLI. Do not register task-specific workflows in Metafac. These workflows belong to the calling agent and should be documented there when they become reusable.
