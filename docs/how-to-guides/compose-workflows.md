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

Before wiring model-backed actions, identify the model role each action reads and place that role's selector on every reachable path before the first consumer. Model roles are independent. Run prerequisite gates (such as clean-repository checks) first, then select the needed model before documentation updates, reviews, or other model work. In particular, documentation updates consume the reviewer model; selecting a developer model alone is not sufficient.

## Create a repository-specific workflow

For a workflow tailored to one user repository, run `metafac init`, then `metafac prime` and follow the installed [`metafac-workflow-author` skill](../../agent/skills/metafac-workflow-author/SKILL.md). Import public types and reusable actions/checks from `metafac/workflow/...` and `metafac/integrations/...`, export a named `workflow`, then use `metafac check workflows/<name>.ts` and `metafac run workflows/<name>.ts`. Do not add this workflow to metafac's built-in catalog unless it should ship as a built-in workflow.

## Register for built-in CLI selection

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

Use unique names, valid transition targets, and a reachable path from `startStep`. A consumer must run after its metadata producer, including a model-consuming action after its role's model selector. Cycles are allowed but bounded, so give retry routes an explicit limit. The runner rejects duplicate names, unreachable steps, invalid edges, and unbounded execution.
