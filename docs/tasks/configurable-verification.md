# Configurable verification before commit

**Status:** Implemented in the feature workflow.

## Outcome

The feature workflow detects supported compiler, linter, and unit-test integrations from the target repository and runs them after both reviews approve and before commit. Project validation failures are summarized for development and route back to implementation, with a limit of five failed validation attempts. A workflow with no supported checks skips validation. Integrations use argument-safe execution rather than evaluating arbitrary shell strings.

See [the feature workflow guide](../how-to-guides/run-a-feature-workflow.md) and the [compiler](../how-to-guides/use-compiler-steps.md), [linter](../how-to-guides/use-linter-steps.md), and [unit-test](../how-to-guides/use-unit-test-steps.md) integration guides.
