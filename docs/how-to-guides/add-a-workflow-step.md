# Add a workflow step

**Use this guide when:** an existing workflow needs one new named graph step.

## Steps

1. Decide what the step does and place its declaration in the matching lifecycle folder under `src/workflow/steps/`: `signal/` for prompting/detection, `triage/` for preconditions and task/model selection, `code/` for implementation/review, or `release/` for commit/closure. Put read-only decisions in `src/workflow/checks/` and state-changing work in `src/workflow/actions/`.
2. Define the step with its workflow options type, a unique name, a user-facing description, and at least one gate, switch, action, or post-execution gate:

   ```ts
   import type { Step } from "../../workflow/types.js";
   import { collectDiskUsageAction, type DiskUsageOptions } from "../../workflow/actions/system-resources.js";

   export const collectDiskUsageStep: Step<DiskUsageOptions> = {
     name: "Collect disk usage",
     description: "Capture filesystem usage for the selected path.",
     action: collectDiskUsageAction,
   };
   ```

3. Add the step to the workflow's `steps` array. Connect `next` to an existing step name; if this is the entry step, update `startStep` too.
4. For branches or retries, use a conditional `next: { check, onPass, onFailure }`. Keep graph control flow out of actions.
5. Test the step behavior and run `pnpm typecheck && pnpm test && git diff --check`.

## Rules

- A gate failure stops the workflow. A switch result string skips only that step and continues along the graph.
- Validate required inputs before using them; checks and actions must not assume a prior step ran unless the graph guarantees it. Declare required metadata on the relevant action or check with `requiresMetadata` when absence is a contract violation; the runner checks it immediately before execution. It does not statically infer producers, so connect every producer before its consumers.
- Do not duplicate an action just to create a branch. Reuse the action and route with graph edges.

## Keep steps usable outside the workflow runner

Put the operation in an exported function with an explicit, serializable options object and a stable result. The workflow `Action`/`Step` should be a thin adapter that reads those options, calls the operation, and stores its result; the operation must not require `WorkflowContext`, a prior step's hidden metadata, prompting, or runner-only globals.

Design that operation so a small command-line wrapper can call it directly: validate arguments, return structured data, and throw a useful sanitized error for execution failures. Keep human-readable formatting and process exit-code mapping in the CLI wrapper, not in the operation. Inject external command/network runtimes where needed so the same operation can be tested without live services. Document inputs, output, side effects, credentials, timeout, and an example direct call.

- The runner validates unique names, transition targets, reachability, and cycle limits.

## Example and common failures

[`examples/system-resources-workflow.ts`](../../examples/system-resources-workflow.ts) composes resource-collection steps and a disk-space gate. Its integration is covered by [`test/system-resources.test.ts`](../../test/system-resources.test.ts).

Duplicate or misspelled step names, unreachable nodes, and invalid transition targets fail workflow validation. A step that reads metadata before its producer runs fails at runtime; connect the producer first.
