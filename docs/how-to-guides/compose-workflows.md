# Compose workflows from utilities

Use this guide when an LLM needs to sequence Metafac utilities for one task. Metafac ships no workflow catalog or executable CLI. Workflow compositions belong to the calling agent's project; these docs contain reference samples.

Workflows are typed TypeScript graphs. Reuse direct operations from `metafac/integrations/*` and workflow steps, checks, and actions from `metafac/workflow/*`; do not copy utility implementations into the caller.

## Define a graph

```ts
import { collectDiskUsageAction } from "metafac/workflow/actions/system-resources";
import { minimumAvailableDiskCheck, type DiskCapacityOptions } from "metafac/workflow/checks/system-resources";
import type { DiskUsageOptions } from "metafac/workflow/actions/system-resources";
import { runWorkflow } from "metafac/workflow/runner";
import type { Workflow } from "metafac/workflow/types";

type Options = DiskCapacityOptions & DiskUsageOptions;
const workflow: Workflow<Options> = {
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

await runWorkflow(workflow, { diskPath: process.cwd(), minimumAvailableBytes: 1 });
```

Checks are pure and return `true` or an explanation string. Actions perform effects and update run context. A conditional transition uses `{ check, onPass, onFailure }`; both targets must exist. Bound retry cycles with a gate or `maxStepExecutions`.

## Adapt a documented sample

The [feature workflow sample](../reference/workflows/feature-workflows.md) composes model-backed implementation, review, validation, and release steps. The [closed-bead review sample](../reference/workflows/review-closed-bead.md) composes repository review and approval steps. They are documentation examples, not registered production workflows. Adapt them in the agent's task context and use only the stages and side effects the task requires.

## Verify

Test each integration directly with injected commands or requests. For graphs, exercise `runWorkflow` with temporary directories and fake integrations; assert state transitions and failure behavior. Run the consumer repository's typecheck, tests, and build. Review all workflow side effects before execution.

## Rules

- Keep each step cohesive and name its purpose.
- Import only the APIs used by the task.
- Put side effects in actions and read-only decisions in checks.
- Ensure metadata consumers follow their producers on every reachable path.
- Keep imported modules side-effect-free; compose workflow objects at the callsite.
