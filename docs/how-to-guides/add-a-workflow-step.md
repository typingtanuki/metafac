# Add a workflow step

**Use this guide when:** an existing workflow needs one new named graph step.

## Steps

1. Decide what the graph node does and place reusable executable contracts in the matching lifecycle folder under `src/workflow/actions/` or `src/workflow/checks/`. Put graph control-flow and presentation labels in `src/workflow/steps/`.
2. Define the graph node with a unique name, user-facing description, and at least one gate, switch, action, or post-execution gate:

   ```ts
   import type { DiskUsageOptions } from "../../workflow/actions/system-resources.js";
   import { collectDiskUsageAction } from "../../workflow/actions/system-resources.js";

   export const collectDiskUsageStep: Step<DiskUsageOptions> = {
     name: "Collect disk usage",
     description: "Capture filesystem usage for the selected path.",
     action: collectDiskUsageAction,
   };
   ```

   `Step<T>` is an orchestration graph node, not an executable plugin declaration: it retains `name`, `description`, action/gate/switch references, and transitions. The referenced Action or Check owns the schema-driven executable contract.

3. Add the step to the workflow's `steps` array. Connect `next` to an existing step name; if this is the entry step, update `startStep` too.
4. For branches or retries, use a conditional `next: { check, onPass, onFailure }`. Keep graph control flow out of actions.
5. Test the step behavior.


## Rules

- A gate failure stops the workflow. A switch result string skips only that step and continues along the graph.
- Declare required context keys in an Action or Check `contextSchema`; the runner validates metadata against that schema immediately before execution. It does not statically infer producers, so connect every producer before its consumers.
- Do not duplicate an action just to create a branch. Reuse the action and route with graph edges.

## Keep steps usable outside the workflow runner

Keep the underlying operation independently callable with explicit serializable arguments. The executable `Action` schema validates workflow input and metadata context, and its `run(input, context, runtime?)` adapts those values to the operation. `runtime.workflowContext.metadata` is the workflow state write boundary. A `Step<T>` only composes Actions and Checks into an orchestration graph.

Design that operation so a small command-line wrapper can call it directly: validate arguments, return structured data, and throw a useful sanitized error for execution failures. Keep human-readable formatting and process exit-code mapping in the CLI wrapper, not in the operation. Inject external command/network runtimes where needed so the same operation can be tested without live services. Document inputs, output, side effects, credentials, timeout, and an example direct call.

- The runner validates unique names, transition targets, reachability, and cycle limits.

## Example and common failures

[`examples/system-resources-workflow.ts`](../../examples/system-resources-workflow.ts) composes resource-collection steps and a disk-space gate. Its integration is covered by [`test/system-resources.test.ts`](../../test/system-resources.test.ts).

Duplicate or misspelled step names, unreachable nodes, and invalid transition targets fail workflow validation. A step that reads metadata before its producer runs fails at runtime; connect the producer first.
