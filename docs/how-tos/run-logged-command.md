---

id: "run-logged-command"
title: "Run a command with a retained output log"
revision: 2
trailingNewlines: 2
description: "How-to for Run a command with a retained output log; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Run a command with a retained output log

The Rust `metafac::command_output` module exports `run_logged_command` and `run_logged_command_with_env`; use their Rust `CommandOutputOptions`/result contracts rather than the removed TypeScript `runLoggedCommand` API. The operation executes a command with captured output; consult the module for exact options and behavior.

The operation does not make nonzero status an authorization or success decision. Callers decide whether the result should fail their operation. Commands may execute repository-controlled code; review command and repository before execution.

Command output is untrusted and may contain sensitive data. Treat displayed and retained output accordingly.
