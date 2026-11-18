# Select an execution provider explicitly

`metafac/integrations/execution-providers` provides an argument-array local command provider and an adapter for a host-owned remote execution transport. Hosts choose the provider; there is no default and selection never falls back to a different provider.

```ts
import {
  createLocalExecutionProvider,
  createRemoteExecutionProvider,
  selectExecutionProvider,
} from "metafac/integrations/execution-providers";

const provider = selectExecutionProvider("remote", {
  remote: createRemoteExecutionProvider(async (request) => {
    // Dispatch to the host's authenticated, isolated worker service.
    // Return { exitCode, outputReference?, timedOut?, launchErrorCode? }.
    return worker.execute(request);
  }),
  // Local is registered only if policy permits it; selection still uses "remote".
  local: createLocalExecutionProvider(),
});
const result = await provider.execute({
  workItemId,
  executable: "./gradlew",
  args: ["test"],
  workingDirectory: repositoryPath,
  timeoutMs: 120_000,
});
```

The local provider runs without a shell, retains full output in a temporary log, and returns its path and line count. It runs repository-controlled executables, so host authorization and isolation remain the caller's responsibility. The remote provider is a transport adapter, not a bundled remote service: the host must provide authenticated dispatch, worker isolation, and output retention. A rejected transport fails with an explicit unavailable error; it does not retry locally. Remote responses are validated before being returned. Do not return secrets or sensitive output references.

Both providers accept a UUID work-item ID, executable, argument array, working directory, and timeout (1–300,000 ms). Arguments are passed as supplied; validation is not authorization. The request's working directory is interpreted by the selected provider, so remote hosts must map it to an authorized worker workspace rather than assuming the caller's local filesystem exists remotely.
