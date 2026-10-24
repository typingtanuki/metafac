# Compose and register a workflow

A workflow is a typed graph, not a YAML document. Compose named steps with explicit `next` edges, then register the workflow only if it should appear in the CLI.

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

For a conditional route, set `next` to `{ check, onPass, onFailure }`. Make both destinations real step names. Keep checks pure and actions responsible for external effects or state updates. The runner validates names, edges, reachability, and cycle limits.

## Register for CLI selection

Import the workflow in `src/workflow/catalog.ts` and add it to `availableWorkflows`:

```ts
import { diskWorkflow } from "./disk-workflow.js";
export const availableWorkflows = [featureWorkflow, reviewWorkflow, diskWorkflow];
```

The CLI then presents its name, description, and step graph before execution. Standalone examples under `examples/` are not automatically registered.

## Test and validate

Test the action/check behavior and run at least one graph through `runWorkflow` with temporary paths or fake external commands. [`examples/system-resources-workflow.ts`](../../examples/system-resources-workflow.ts) is the checked-in typed composition example. Run `pnpm typecheck && pnpm test && git diff --check`.

## Common failures

- Reusing a step name or routing to a misspelled destination fails graph validation.
- A graph with an unreachable step is invalid.
- A consumer step that runs before its metadata producer will fail at runtime.
- Cycles are allowed but bounded; use explicit feedback/approval transitions and keep a retry limit.
