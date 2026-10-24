# Write a workflow action

Actions do work that may change external state or collect a result into workflow context. Each action receives one options object, with workflow inputs and mutable `context`.

## Pattern

```ts
import type { Action } from "../../workflow/types.js";
import { DISK_USAGE, getDiskUsage, type DiskUsageOptions } from "../../integrations/system-resources.js";

export const collectDiskUsageAction: Action<DiskUsageOptions> = {
  name: "Collect disk usage",
  description: "Stores filesystem usage for the selected path.",
  async execute({ context, diskPath }) {
    if (!diskPath?.trim()) throw new Error("Disk path is required");
    context.metadata.set(DISK_USAGE, await getDiskUsage(diskPath));
  },
};
```

Validate values at the boundary before calling a command or changing state. Use `execFile` with an argument array rather than building a shell command. Never log credentials or command output that may contain secrets. For irreversible operations, preserve the existing recovery/checkpoint pattern rather than assuming a failed response means the side effect did not happen.

## Test and validate

Inject or fake external commands so tests do not contact real hosts or mutate user data. Cover success, invalid input, command failure, and partial side effects where relevant. [`examples/ssh-workflow.ts`](../../examples/ssh-workflow.ts) and [`test/ssh.test.ts`](../../test/ssh.test.ts) show bounded argument-safe command and file-transfer actions; [`test/system-resources.test.ts`](../../test/system-resources.test.ts) covers an action that records a structured result.

Run `pnpm typecheck && pnpm test && git diff --check`.

## Common failures

- Actions that only inspect conditions should be checks instead.
- Passing a shell string to `exec` invites interpolation; use `execFile(program, args)`.
- Persisting arbitrary results in history can leak secrets; run-history metadata is allowlisted, while the live context remains in memory.
- Catching an error and returning normally hides failure from the runner; throw a safe, useful error instead.
