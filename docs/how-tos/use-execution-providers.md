---

id: "use-execution-providers"
title: "Select an execution provider explicitly"
revision: 2
trailingNewlines: 1
description: "How-to for Select an execution provider explicitly; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Select an execution provider explicitly

`metafac::execution_providers` exposes `select_execution_provider`, an argument-array local command provider, and an adapter for a host-owned remote execution transport. Hosts choose the provider; there is no default and selection never falls back to a different provider.

Selection uses `ExecutionProviderId` and configured `ExecutionProviders`. The remote provider is a transport adapter, not a bundled remote service: the host must provide authenticated dispatch, worker isolation, and output retention. A rejected transport fails explicitly; it does not retry locally. Remote responses are validated before being returned.

The local provider runs without a shell, retains full output in a temporary log, and returns its path and line count. It runs repository-controlled executables, so host authorization and isolation remain the caller's responsibility. Do not return secrets or sensitive output references.

Execution requests contain a UUID work-item ID, executable, argument array, working directory, and timeout (1–300,000 ms). Arguments are passed as supplied; validation is not authorization. Remote hosts must map the working directory to an authorized worker workspace rather than assuming the caller's local filesystem exists remotely.
