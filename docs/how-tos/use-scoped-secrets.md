---

id: "use-scoped-secrets"
title: "Run an authorized secret-bearing command"
revision: 2
trailingNewlines: 1
description: "How-to for Run an authorized secret-bearing command; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Run an authorized secret-bearing command

Rust exposes `metafac::command_output::run_secret_command_with_env` to run a command with explicitly supplied environment bindings and return only exit status, timeout, and launch-error information. It does not provide a vault, secret-provider, or authorization policy; the host must authorize the exact executable, arguments, working directory, and secret bindings before retrieving credentials.

The helper takes `CapturedCommandOptions` and environment `(OsString, OsString)` pairs. It does not invoke a shell, uses a minimal inherited environment, and discards child output rather than retaining or returning it. Never put secret values in arguments, workflow metadata, logs, prompts, or artifacts.

This is not a sandbox: the process and its descendants can read injected variables and may transmit or write them elsewhere. Output suppression does not prevent files, network requests, exit behavior, or other side channels from exposing values. Use a dedicated low-privilege execution environment when stronger isolation is required.

See [`metafac::command_output`](../../rust/src/command_output.rs) for the exact Rust contract and validation rules. The former TypeScript host-provider integration has no direct Rust vault counterpart.
