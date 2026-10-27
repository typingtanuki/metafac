# Write a workflow action

**Use this guide when:** a workflow needs to perform work, call an external system, or record a result in run context.

## Validate and perform the work

An action receives one options object containing workflow inputs and mutable `context`. Validate trust-boundary values before using them. Use `execFile` with an argument array rather than building shell strings.

```ts
import type { Action } from "../../workflow/types.js";
import { getDiskUsage } from "../../integrations/system-resources.js";
import { DISK_USAGE, type DiskUsageOptions } from "../../workflow/actions/system-resources.js";

export const collectDiskUsageAction: Action<DiskUsageOptions> = {
  name: "Collect disk usage",
  description: "Stores filesystem usage for the selected path.",
  async execute({ context, diskPath }) {
    if (!diskPath?.trim()) throw new Error("Disk path is required");
    context.metadata.set(DISK_USAGE, await getDiskUsage(diskPath));
  },
};
```

## Keep actions independently callable

Implement the work in an exported operation that accepts explicit serializable arguments and returns a structured result. The `Action` should only adapt workflow options/context to that operation and record the result. Do not make the operation depend on `WorkflowContext`, metadata keys, prompts, or a previously executed workflow step.

A standalone command-line wrapper must be able to call the operation without constructing a graph. The operation validates its inputs, returns machine-readable data, and reports failures through sanitized errors; the wrapper owns presentation and exit codes. Keep credentials and effect authorization at the outer caller boundary. Document direct invocation, required tools/configuration, side effects, and timeout.


Do not log credentials or untrusted command output that could contain secrets. For irreversible operations, preserve the existing checkpoint/recovery pattern; a failed response does not prove the side effect did not happen. Throw a useful, sanitized error rather than catching a failure and returning normally.

## Test and validate

Inject or fake external commands so tests do not contact live hosts or mutate user data. Cover success, invalid input, command failure, and partial side effects where relevant. [`examples/ssh-workflow.ts`](../../examples/ssh-workflow.ts) and [`test/ssh.test.ts`](../../test/ssh.test.ts) show bounded argument-safe commands and file transfers; [`test/system-resources.test.ts`](../../test/system-resources.test.ts) covers storing a structured result.

Run `pnpm typecheck && pnpm test && git diff --check`.

Actions that only inspect a condition should be checks. Persisting arbitrary results in run history can leak secrets; history metadata is allowlisted, while the live context remains in memory.
