# Write a pure workflow check

**Use this guide when:** a workflow needs to decide whether current inputs or context satisfy a condition. A check must not change state.

## Keep effects out of checks

Checks must not write files, run state-changing commands, mutate options, or update metadata. Put result-producing work in an action, then have the check inspect the stored result. Checks receive a read-only context view.
If a workflow check requires metadata rather than treating it as an ordinary failed condition, declare its keys with `requiresMetadata`. The runner verifies those keys are present before calling the check and reports the check name plus missing keys. The check's standalone evaluator should still accept explicit inputs and handle missing values with its own result contract.

```ts
import type { Check } from "../../workflow/types.js";
import type { DiskCapacityOptions } from "../../workflow/checks/system-resources.js";
import { DISK_USAGE } from "../../workflow/actions/system-resources.js";
import type { DiskUsage } from "../../integrations/system-resources.js";

export function enoughDiskSpace(usage: DiskUsage, minimumAvailableBytes: number): true | string {
  if (!Number.isSafeInteger(minimumAvailableBytes) || minimumAvailableBytes < 0) {
    return "Minimum available bytes must be a non-negative safe integer.";
  }
  if (usage.availableBytes < minimumAvailableBytes) return "Not enough disk space is available.";
  return true;
}

export const enoughDiskSpaceCheck: Check<DiskCapacityOptions> = {
  name: "Minimum available disk space",
  description: "Checks a collected disk snapshot without changing state.",
  check({ context, minimumAvailableBytes }) {
    const usage = context.metadata.get(DISK_USAGE) as DiskUsage | undefined;
    if (!usage) return "Disk usage has not been collected.";
    return enoughDiskSpace(usage, minimumAvailableBytes!);
  },
};

```

## Keep checks independently callable

Put the decision in an exported pure function that accepts explicit serializable inputs (including any collected result it needs) and returns `true` or a non-empty explanation. The workflow `Check` is a thin adapter that reads context and calls that function. Do not make the decision depend on an implicit metadata key, hidden runner state, prompting, I/O, or mutation.

A standalone command-line wrapper should be able to call the same pure function directly and map pass/fail to its own output and exit status. Document the input/result contract and keep the evaluator deterministic; any collection needed for the decision belongs in a separate directly callable operation or action.

Return `true` to pass or a non-empty explanation string to fail. Use a `preExecutionGate` when failure must stop the workflow, a `preExecutionSwitch` when only this step should be skipped, or a conditional `next` edge to route based on the result.

## Test and validate

Cover passing and failing values, missing operation results, invalid inputs, and unchanged metadata. The pure evaluator can be called directly by a CLI; its workflow adapter reads the collected result from context. See [`src/workflow/checks/system-resources.ts`](../../src/workflow/checks/system-resources.ts) and [`test/system-resources.test.ts`](../../test/system-resources.test.ts).

Run `pnpm typecheck && pnpm test && git diff --check`.

A check returning `undefined`, an empty string, or another invalid value fails runtime validation. A check that runs a mutating command belongs in an action. Ensure the graph runs any metadata producer before the check.
