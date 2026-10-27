# Write a pure workflow check

**Use this guide when:** a workflow needs to decide whether current inputs or context satisfy a condition. A check must not change state.

## Keep effects out of checks

Checks must not write files, run state-changing commands, mutate input, or update metadata. Put result-producing work in an action, then have the check inspect the stored result. Its input and context schemas declare the properties it needs from workflow input and metadata; the runner projects and validates those values before calling `evaluate(input, context)`.
Give each input/context schema and each property a concise `.describe()` string. Explain value meaning, units, format, and the source of metadata values; generated JSON Schema preserves these details for agent-facing operation context.


```ts
import { z } from "zod";
import type { Check } from "../../workflow/types.js";
import { DISK_USAGE } from "../../workflow/actions/system-resources.js";

const inputSchema = z.object({
  minimumAvailableBytes: z.number().int().nonnegative().describe("Minimum number of available bytes required to pass."),
}).describe("Threshold used to evaluate collected disk capacity.");
const contextSchema = z.object({
  [DISK_USAGE]: z.object({
    availableBytes: z.number().describe("Filesystem bytes available to non-privileged processes."),
  }).describe("Disk-capacity snapshot collected earlier in the workflow."),
}).describe("Metadata values used by the disk-capacity check.");

export const enoughDiskSpaceCheck: Check<object, typeof inputSchema, typeof contextSchema> = {
  id: "minimum-available-disk-space",
  inputSchema,
  contextSchema,
  describe: () => ({
    title: "Minimum available disk space",
    summary: "Checks a collected disk snapshot.",
    description: "Passes when the collected disk snapshot meets the requested minimum.",
    resultSchema: { anyOf: [{ const: true }, { type: "string", minLength: 1 }] },
    effects: [],
    credentials: [],
    requiredTools: [],
  }),
  evaluate({ minimumAvailableBytes }, { diskUsage }) {
    return diskUsage.availableBytes >= minimumAvailableBytes
      ? true
      : "Not enough disk space is available.";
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
