# Write a workflow action

**Use this guide when:** a workflow needs to perform work, call an external system, or record a result in run context.

## Validate and perform the work

An action declares its input and metadata-context schemas. The runner projects the declared properties from workflow input and metadata, validates them, then calls `run(input, context, runtime?)` with those projected values. Write state through `runtime.workflowContext.metadata`; actions return `null`.
Give each input/context schema and each property a concise `.describe()` string. Explain value meaning, units, format, and where context values come from; generated JSON Schema preserves these descriptions for agent-facing operation context.


```ts
import { z } from "zod";
import type { Action } from "../../workflow/types.js";
import { getDiskUsage } from "../../integrations/system-resources.js";
import { DISK_USAGE } from "../../workflow/actions/system-resources.js";

const inputSchema = z.object({
  diskPath: z.string().min(1).describe("Filesystem path whose capacity will be measured."),
}).describe("Inputs for collecting disk usage.");
const contextSchema = z.object({}).describe("This action requires no workflow metadata.");

export const collectDiskUsageAction: Action<object, typeof inputSchema, typeof contextSchema> = {
  id: "collect-disk-usage",
  inputSchema,
  contextSchema,
  describe: () => ({
    title: "Collect disk usage",
    summary: "Stores filesystem usage for the selected path.",
    description: "Reads filesystem usage for diskPath and stores the result in workflow metadata.",
    resultSchema: { type: "null" },
    effects: ["read-only"],
    credentials: [],
    requiredTools: [],
  }),
  async run({ diskPath }, _context, runtime) {
    if (!runtime) throw new Error("Collect disk usage requires workflow runtime context");
    runtime.workflowContext.metadata.set(DISK_USAGE, await getDiskUsage(diskPath));
    return null;
  },
};
```

## Keep actions independently callable

Implement the work in an exported operation that accepts explicit serializable arguments and returns a structured result. The workflow `Action` adapts the validated schema properties to that operation and records workflow state through `runtime.workflowContext.metadata`. A graph `Step` composes Actions and Checks; it is not the adapter. Do not make the operation depend on `WorkflowContext`, metadata keys, prompts, or a previously executed workflow step.

A standalone command-line wrapper must be able to call the operation without constructing a graph. The operation validates its inputs, returns machine-readable data, and reports failures through sanitized errors; the wrapper owns presentation and exit codes. Keep credentials and effect authorization at the outer caller boundary. Document direct invocation, required tools/configuration, side effects, and timeout.


Do not log credentials or untrusted command output that could contain secrets. For irreversible operations, preserve the existing checkpoint/recovery pattern; a failed response does not prove the side effect did not happen. Throw a useful, sanitized error rather than catching a failure and returning normally.

## Test and validate

Inject or fake external commands so tests do not contact live hosts or mutate user data. Cover success, invalid input, command failure, and partial side effects where relevant. [`examples/ssh-workflow.ts`](../../examples/ssh-workflow.ts) and [`test/ssh.test.ts`](../../test/ssh.test.ts) show bounded argument-safe commands and file transfers; [`test/system-resources.test.ts`](../../test/system-resources.test.ts) covers storing a structured result.

Run `pnpm typecheck && pnpm test && git diff --check`.

Actions that only inspect a condition should be checks. Persisting arbitrary results in run history can leak secrets; history metadata is allowlisted, while the live context remains in memory.
