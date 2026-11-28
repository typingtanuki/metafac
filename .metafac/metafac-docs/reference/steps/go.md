---

id: "go"
title: "Go operations"
revision: 2
trailingNewlines: 0
---

# Go operations

The former TypeScript `createGoSteps` sequence is not part of the Rust crate; there is no packaged workflow-step catalog. Rust provides focused command/workspace helpers in [`go_commands`](../../../rust/src/go_commands.rs) and direct test/profile operations in [`go_test_operations`](../../../rust/src/go_test_operations.rs). There is no bundled build/test/format/vet step composition. Callers construct and sequence commands for their own validation policy.

Go commands, module resolution, network access, and project-controlled code are caller-selected effects. Review the Rust module contracts and the [Go test profile guide](../../how-tos/use-go-test-profiles.md) before choosing operations.
## Race detection and coverage

## Module cache integrity and privacy
