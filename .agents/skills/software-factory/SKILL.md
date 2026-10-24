---
name: software-factory
description: Run this project's interactive feature implementation workflow safely, including the clean-repository gate, pi model selection, review loop, commit, and optional Beads lifecycle.
---

# Software Factory workflow

Use this skill when a user asks you to run this repository's feature factory. Follow the complete human-and-agent runbook at [Run a feature workflow](../../../docs/how-to-guides/run-a-feature-workflow.md); it is the canonical procedure and documents expected failures and recovery.

In brief: run `pnpm start` from the factory root, provide the user's exact feature request and target repository path, select an available pi model, let the workflow validate the clean tree and complete its implementation/review cycle, then report the result. Do not bypass the clean-tree gate, silently alter user inputs, reset/clean user changes, or claim checks ran when they did not. Check for an open Beads issue before retrying an interrupted workflow.

## Build and extend workflows

When implementing workflow code, follow these focused guides:

- [Add a workflow step](../../../docs/how-to-guides/add-a-workflow-step.md)
- [Write a pure check](../../../docs/how-to-guides/write-pure-checks.md)
- [Write a workflow action](../../../docs/how-to-guides/write-workflow-actions.md)
- [Compose and register a workflow](../../../docs/how-to-guides/compose-workflows.md)

Checks must remain pure; put external effects in actions. Keep workflows in TypeScript and register CLI-visible workflows in `src/workflow/catalog.ts`.
