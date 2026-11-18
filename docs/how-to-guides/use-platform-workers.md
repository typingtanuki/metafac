# Dispatch work to an exact platform worker

`executeOnPlatformWorker` requests an explicit OS and architecture from a host-owned worker pool. It dispatches the command only after the selected worker's reported identity matches exactly. No available worker returns `unavailable`; a mismatched worker returns `failed` without executing the command. Nonzero exit codes remain failures.

```ts
import { executeOnPlatformWorker } from "metafac/integrations/platform-workers";

const result = await executeOnPlatformWorker(workerPool, {
  os: "macos",
  architecture: "arm64",
}, { executable: "./gradlew", args: ["test"], workingDirectory, timeoutMs: 120_000 });
```

Metafac does not provide hosted workers or transport credentials. The pool is responsible for authenticating workers, ensuring `select` reports the actual executor platform before dispatch, isolating workspaces, and retaining output. Do not let a transport silently fall back to a local or differently targeted worker.
