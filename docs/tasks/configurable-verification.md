# Configurable verification before commit

**Status:** Superseded by explicit technology workflows.

## Outcome

The feature workflows now select build and test commands explicitly by technology (Java Gradle, pnpm, npm, Jest, Kotlin Gradle, or KMP Gradle). They do not infer project tooling or skip missing commands. Mixed-stack projects run separate workflows. The generic compiler/linter/test integrations remain available for explicit workflow composition, but are not auto-run by these feature workflows. Commands use argument-safe execution rather than evaluating arbitrary shell strings.

See [the feature workflow guide](../how-to-guides/run-a-feature-workflow.md) and the [compiler](../how-to-guides/use-compiler-steps.md), [linter](../how-to-guides/use-linter-steps.md), and [unit-test](../how-to-guides/use-unit-test-steps.md) integration guides.
