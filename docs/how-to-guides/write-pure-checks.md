# Write a pure workflow check

**Use this guide when:** a workflow needs to decide whether current inputs or context satisfy a condition. A check must not change state.

## Keep effects out of checks

Checks must not write files, run state-changing commands, mutate options, or update metadata. Put result-producing work in an action, then have the check inspect the stored result. Checks receive a read-only context view.

```ts
import type { Check } from "../../workflow/types.js";
import type { DiskCapacityOptions } from "../../integrations/system-resources.js";
import { DISK_USAGE, type DiskUsage } from "../../integrations/system-resources.js";

export const enoughDiskSpaceCheck: Check<DiskCapacityOptions> = {
  name: "Minimum available disk space",
  description: "Checks a collected disk snapshot without changing state.",
  check({ context, minimumAvailableBytes }) {
    if (!Number.isSafeInteger(minimumAvailableBytes) || minimumAvailableBytes! < 0) {
      return "Minimum available bytes must be a non-negative safe integer.";
    }
    const usage = context.metadata.get(DISK_USAGE) as DiskUsage | undefined;
    if (!usage) return "Disk usage has not been collected.";
    return usage.availableBytes >= minimumAvailableBytes! ? true : "Not enough disk space is available.";
  },
};

```

## Keep checks independently callable

Put the decision in an exported pure function that accepts explicit serializable inputs (including any collected result it needs) and returns `true` or a non-empty explanation. The workflow `Check` is a thin adapter that reads context and calls that function. Do not make the decision depend on an implicit metadata key, hidden runner state, prompting, I/O, or mutation.

A standalone command-line wrapper should be able to call the same pure function directly and map pass/fail to its own output and exit status. Document the input/result contract and keep the evaluator deterministic; any collection needed for the decision belongs in a separate directly callable operation or action.

Return `true` to pass or a non-empty explanation string to fail. Use a `preExecutionGate` when failure must stop the workflow, a `preExecutionSwitch` when only this step should be skipped, or a conditional `next` edge to route based on the result.

## Test and validate

Cover passing and failing values, missing metadata, invalid inputs, and unchanged metadata. The disk-capacity check in `src/integrations/system-resources.ts` and [`test/system-resources.test.ts`](../../test/system-resources.test.ts) are references.

Run `pnpm typecheck && pnpm test && git diff --check`.

A check returning `undefined`, an empty string, or another invalid value fails runtime validation. A check that runs a mutating command belongs in an action. Ensure the graph runs any metadata producer before the check.
