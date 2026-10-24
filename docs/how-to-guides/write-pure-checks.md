# Write a pure workflow check

Checks answer a question about current inputs or workflow context. They do not write files, call state-changing commands, mutate options, or update metadata. Put the result-producing work in an action, then let a check inspect its result.

## Pattern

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

Checks receive a read-only context view. Return `true` to pass, or a non-empty explanation string to fail/skip. Use a `preExecutionGate` when failure must stop the workflow; use a `preExecutionSwitch` when the step should skip and continue. Conditional `next` edges can route on a check result.

## Test and validate

Test pass, failure, missing metadata, and invalid inputs. Assert that metadata is unchanged. `minimumAvailableDiskCheck` and its tests in `src/integrations/system-resources.ts` and `test/system-resources.test.ts` are a working reference.

Run `pnpm typecheck && pnpm test && git diff --check`.

## Common failures

- A check that returns `undefined`, an empty string, or another value fails runtime validation.
- A check that runs a mutating command violates the boundary; move that command to an action.
- A check expecting metadata before its producer step runs will fail; connect the producer earlier in the graph.
