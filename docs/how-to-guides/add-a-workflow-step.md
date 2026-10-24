# Add a workflow step

Use this when extending an existing workflow with one named graph node.

## Procedure

1. Decide whether the work is a pure check or a state-changing action. Put those implementations in `src/workflow/checks/` or `src/workflow/actions/`; keep the step as composition.
2. Define the step with the workflow's options type and give it a unique name and useful description:

```ts
import type { Step } from "../../workflow/types.js";
import { collectDiskUsageAction, type DiskUsageOptions } from "../../integrations/system-resources.js";

export const collectDiskUsageStep: Step<DiskUsageOptions> = {
  name: "Collect disk usage",
  description: "Capture filesystem usage for the selected path.",
  action: collectDiskUsageAction,
};
```

3. Add the step to the workflow's `steps` array and connect its `next` edge to an existing step name. If it is the entry point, set `startStep` to the exact step name.
4. Run `pnpm typecheck && pnpm test` and check that every transition target exists and every step is reachable.

A step must contain at least one gate, switch, action, or post-execution gate. A gate failure stops the workflow; a switch result string skips only that step. For branching or retries, use a conditional `next` transition instead of hiding graph control flow inside an action.

## Example

[`examples/system-resources-workflow.ts`](../../examples/system-resources-workflow.ts) composes resource-collection steps and a disk-space gate. Its integration is exercised by [`test/system-resources.test.ts`](../../test/system-resources.test.ts).

## Common failures

- Duplicate names or misspelled `next` targets fail runner validation.
- Unreachable steps fail validation even if their code is otherwise valid.
- Missing input fields should be reported by the action/check, not assumed to exist.
- Do not add the same action to multiple workflow steps just to implement a branch; use explicit graph edges.
