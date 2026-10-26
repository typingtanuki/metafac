# Compose and register a workflow

**Use this guide when:** adding a complete workflow or making one available in the CLI.

When authoring a repository-specific workflow with an installed metafac CLI, run `metafac prime` first to load the current workflow patterns, registered steps, utility modules, and composition guidance into the agent context.

Workflows are typed TypeScript graphs, not YAML documents. Compose them from named steps with explicit `next` edges.

## Define the graph

```ts
import type { Workflow } from "./types.js";
import { collectDiskUsageAction, minimumAvailableDiskCheck, type DiskCapacityOptions, type DiskUsageOptions } from "../integrations/system-resources.js";

type Options = DiskCapacityOptions & DiskUsageOptions;

export const diskWorkflow: Workflow<Options> = {
  name: "Check disk space",
  description: "Collect filesystem usage and enforce the requested minimum.",
  startStep: "Collect disk usage",
  steps: [
    {
      name: "Collect disk usage",
      description: "Capture usage for diskPath.",
      action: collectDiskUsageAction,
      next: "Check disk space",
    },
    {
      name: "Check disk space",
      description: "Require the configured available bytes.",
      preExecutionGate: minimumAvailableDiskCheck,
    },
  ],
};
```

For conditional routing, set `next` to `{ check, onPass, onFailure }` and make both destination names real steps. Checks stay pure; actions perform external work or update run context.

## Register for CLI selection

Import the workflow in `src/workflow/catalog.ts` and add it to `availableWorkflows`:

```ts
import { diskWorkflow } from "./disk-workflow.js";
export const availableWorkflows = [featureWorkflow, reviewWorkflow, diskWorkflow];
```

The CLI then shows its name, description, and graph before execution. Files under `examples/` are standalone and are not registered automatically.

## Verify

Test the action and check directly, then run at least one graph with `runWorkflow` using temporary paths or fake external commands. Run `pnpm typecheck && pnpm test && git diff --check`.

[`examples/system-resources-workflow.ts`](../../examples/system-resources-workflow.ts) is a typed composition example.

## Rules and common failures

Use unique names, valid transition targets, and a reachable path from `startStep`. A consumer must run after its metadata producer. Cycles are allowed but bounded, so give retry routes an explicit limit. The runner rejects duplicate names, unreachable steps, invalid edges, and unbounded execution.
