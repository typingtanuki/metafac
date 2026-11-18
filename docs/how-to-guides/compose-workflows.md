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

Workflow `Action` and `Check` declarations use the self-describing executable contract: stable `id`, Zod `inputSchema` and `contextSchema`, `describe()` metadata (`title`, `summary`, `description`, `resultSchema`, `effects`, `credentials`, and `requiredTools`), plus `run(input, context, runtime?)` or `evaluate(input, context)`. The runner projects schema-declared properties from workflow input and metadata, validates them, then passes those values to the executable. Actions write workflow state through `runtime.workflowContext.metadata` and return `null`; checks return `true` or a non-empty failure string. The graph's `Step<T>` remains an orchestration node with `name`, `description`, references to Actions/Checks, and transitions—not an executable declaration and not a schema-bearing composite.


## Preview and simulate without execution

`previewWorkflow` validates the graph and reports its steps, gate titles, declared side effects, routes, unreachable steps, cycles, and the runner's execution limit (default 100 step runs). `simulateWorkflow` follows the graph using explicit caller-provided boolean outcomes keyed by check ID. Neither function invokes checks or actions; simulation stops when it needs an outcome or would repeat a step. This is a route preview, not proof that a gate will pass or that a real run will succeed.

```ts
import { previewWorkflow, simulateWorkflow } from "metafac/workflow/preview";

const preview = previewWorkflow(workflow);
const hypothetical = simulateWorkflow(workflow, { reviewApproved: true });
```
## Consume structured run events

`runWorkflow(workflow, input, options)` accepts an optional synchronous `onEvent` callback. It receives typed workflow start/progress/success/failure/cancellation and step start/skip/route/completion/failure/cancellation events in execution order. Use `output: "silent"` to suppress runner-owned console output while handling events yourself:

```ts
await runWorkflow(workflow, { diskPath: process.cwd(), minimumAvailableBytes: 1 }, {
  output: "silent",
  eventContext: {
    correlationId: "trace-123",
    origin: "ci",
    toolVersions: { gradle: "8.14" },
    authorizationDecisions: [
      { operation: "deploy staging", decision: "allow", referenceId: "approval-9" },
    ],
    artifactIds: ["sha256:abc123"],
    redactedFields: ["authorization.token"],
    redactionPolicy: "ci-log-v1",
  },
  onEvent(event) {
    process.stdout.write(`${JSON.stringify(event)}\n`);
  },
});
```

The default `output: "console"` preserves the existing human-readable progress display. Action code may still write to the console independently. Event callback exceptions propagate through the runner, and failure text may contain subprocess diagnostics; redact it before sending events to external systems.

`eventContext` is optional run-scoped caller metadata copied onto each emitted event. It supports a correlation ID, origin label, tool-version map, scoped authorization-decision records, artifact IDs, and redaction field/policy labels. Values are bounded and snapshotted; they are not validated against external systems. A recorded `allow` is a caller claim, not a permission grant. Context is not persisted in workflow history, signed, or made tamper-evident; never put secrets or personal data in it.

To reduce retained events to diagnostic status and evidence without treating them as permission, use [`projectWorkflowStatus`](project-workflow-status.md).

## Cancel a workflow

Pass an `AbortSignal` in the runner options: `runWorkflow(workflow, input, { signal })`. The same signal is available to actions and checks; task-tracker fetch and Beads child-process operations forward it alongside their per-operation timeouts. Aborting rejects with an `AbortError`, persists a `cancelled` run status, and emits `step.cancelled` when a step is active plus `workflow.cancelled`.

Cancellation before a step prevents that step from starting. The runner cannot forcibly interrupt an action or check that ignores the signal; it waits for that operation to settle, then stops before running another stage or scheduling another step.

## Require durable run history

Run history and action checkpoints are best-effort by default: write failures emit `persistence.warning` and the workflow continues without durable history. Workflows that must not proceed unless run evidence can be written can opt into `persistenceFailurePolicy: "required"`:

```ts
await runWorkflow(workflow, input, {
  persistenceFailurePolicy: "required",
});
```

Required mode rejects the run on the first persistence failure, including failures from `checkpointWorkflowRun` called by actions, so later steps do not run. It cannot roll back an action that already produced an external side effect before its checkpoint failed. The selected policy is stored with successful run records.

Run files remain intentionally under `~/.software-factory/runs/` by default; set `SOFTWARE_FACTORY_RUNS_DIR` to choose another directory. This preserves the existing per-user location and deployment override; no storage-path migration is required.

The stored value is a bounded diagnostic snapshot, not an audit ledger or resumable checkpoint: raw inputs and arbitrary outputs are excluded, and no generic artifact or operator-authorization record is created. See the [durability boundary](../tasks/persist-workflow-history.md#durability-boundary) before treating run history as evidence for external side effects.

## Adapt a documented sample

The [feature workflow sample](../reference/workflows/feature-workflows.md) composes model-backed implementation, review, validation, and release steps. The [closed-bead review sample](../reference/workflows/review-closed-bead.md) composes repository review and approval steps. The [protected release sample](../reference/workflows/release-approval.md) demonstrates a caller-owned GitHub Actions release workflow with pinned actions and a protected approval environment. These are documentation examples, not registered production workflows. Adapt them in the agent's task context and use only the stages and side effects the task requires.

## Verify

Test each integration directly with injected commands or requests. For graphs, exercise `runWorkflow` with temporary directories and fake integrations; assert state transitions and failure behavior. Run the consumer repository's typecheck, tests, and build. Review all workflow side effects before execution.

## Rules

- Keep each step cohesive and name its purpose.
- Import only the APIs used by the task.
- Put side effects in actions and read-only decisions in checks.
- Ensure metadata consumers follow their producers on every reachable path.
- Keep imported modules side-effect-free; compose workflow objects at the callsite.
