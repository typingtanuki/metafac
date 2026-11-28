---

id: "configurable-verification"
title: "Configurable verification before commit"
revision: 3
trailingNewlines: 0
description: "Historical record of the superseded configurable verification workflow and its library-first replacement."
quadrant: explanation
---

# Configurable verification before commit

> Historical record: this design was superseded by the library-first composition model. See the current [library API](../reference/library-api.md) and [caller-owned workflow samples](../reference/workflows.md); this page is not a current API contract.

**Status:** Superseded by the library-first composition model.

## Outcome

The former feature graphs selected build and test commands explicitly by technology, without inferring tooling or skipping missing commands. Those command helpers and generic compiler, linter, and test integrations remain reusable APIs. Metafac now ships no feature graph: callers choose which utilities to run and how to sequence them. Commands use argument-safe execution rather than evaluating arbitrary shell strings.

See the [feature workflow sample](../reference/workflows/feature-workflows.md) and the [compiler](../how-tos/use-compiler-steps.md), [linter](../how-tos/use-linter-steps.md), and [unit-test](../how-tos/use-unit-test-steps.md) integration guides.
