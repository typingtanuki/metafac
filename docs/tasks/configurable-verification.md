# Configurable verification before commit

**Status:** Superseded by the library-first composition model.

## Outcome

The former feature graphs selected build and test commands explicitly by technology, without inferring tooling or skipping missing commands. Those command helpers and generic compiler, linter, and test integrations remain reusable APIs. Metafac now ships no feature graph: callers choose which utilities to run and how to sequence them. Commands use argument-safe execution rather than evaluating arbitrary shell strings.

See the [feature workflow sample](../reference/workflows/feature-workflows.md) and the [compiler](../how-to-guides/use-compiler-steps.md), [linter](../how-to-guides/use-linter-steps.md), and [unit-test](../how-to-guides/use-unit-test-steps.md) integration guides.
