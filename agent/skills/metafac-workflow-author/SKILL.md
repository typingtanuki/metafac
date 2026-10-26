---
name: metafac-workflow-author
description: Create and validate repository-specific TypeScript workflow graphs with metafac's installed steps and integrations.
---

# Author a repository-specific metafac workflow

Use this skill when the user asks you to create or adapt a workflow in this repository. Turn the request into a small, typed TypeScript graph that reuses the installed metafac API rather than duplicating existing actions, checks, or integrations.

## Before writing

1. Read the repository's `AGENTS.md` and other applicable instructions.
2. Run `metafac init` if metafac is not installed as a local dev dependency or its agent skill is missing. Resolve any dependency conflict rather than replacing an existing package declaration silently.
3. Run `metafac prime`. Treat its registered workflow/step list and package subpaths as the source of truth; inspect relevant exports and `.d.ts` types before choosing imports.
4. Inspect the closest repository workflow or example. Clarify requirements only when the request leaves an important choice (especially side effects, credentials, or destructive operations) unresolved.

## Create the TypeScript module

Place the file in the repository's existing workflow/convention directory, or use `workflows/<short-name>.ts` if there is none. Export one named `workflow` object. Import types, steps, and helpers through the `metafac/...` package subpaths shown by `metafac prime`.

A workflow is a directed graph of named steps. Give each step one responsibility and explicit transitions. Use pure checks for gates/routing, actions for side effects and metadata writes, and only add options needed by the requested behavior. Reuse an existing step/action/check whenever it fits; do not register a repository-specific workflow in metafac's built-in catalog.

Minimal shape (replace the example action with the relevant export for the user's request):

```ts
import type { Workflow } from "metafac/workflow/types";
import { collectSystemResourcesAction } from "metafac/integrations/system-resources";

export const workflow: Workflow<object> = {
  name: "Inspect host resources",
  description: "Collects a read-only host resource snapshot.",
  startStep: "Collect resources",
  steps: [{
    name: "Collect resources",
    description: "Record current host CPU, memory, and uptime information.",
    action: collectSystemResourcesAction,
  }],
};
```

For conditional routing, set `next` to `{ check, onPass, onFailure }`; both targets must exist. Any step that reads metadata must follow the step that writes it. Bound cycles with a gate or `maxStepExecutions`. Keep module top-level code declarative: `metafac check` imports and evaluates the module, so do not perform workflow side effects at import time.

## Validate and run

1. Run `metafac check workflows/<short-name>.ts`. This loads the module and validates the graph without executing steps. Only check trusted code because module imports and top-level statements still execute.
2. Run the repository's TypeScript check/build/tests when available; `metafac check` validates graph structure, not static TypeScript types.
3. After reviewing the actions and their effects, run `metafac run workflows/<short-name>.ts` only when the user requested execution. Metafac supplies the repository root as `repositoryPath`.

The local `metafac` dev dependency currently links to the installation checkout. It is intentionally machine-local; on another machine, run `metafac init` to refresh the link before typechecking or running the workflow. Do not silently replace a different metafac dependency or publish a repository-specific workflow.
