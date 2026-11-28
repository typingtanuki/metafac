---

id: "add-static-code-analysis"
title: "Add static code analysis workflow steps and technology examples"
revision: 3
trailingNewlines: 0
description: "Historical implementation record; current Rust static analysis is a direct operation, not a workflow-step adapter."
quadrant: explanation
---

# Add static code analysis workflow steps and technology examples

> Historical record: this describes the former TypeScript step adapter, which is not part of the current Rust API. See the [current static-analysis guide](../how-tos/use-static-analysis.md) and [`static_analysis`](../../rust/src/static_analysis.rs).

**Status:** Complete (Beads: `factory-2q6`).

## Goal

Provide an explicit static-analysis step with actionable pass/fail results, plus examples that show how to compose analysis into supported technology workflows.

## Scope

Support Java Gradle, pnpm, npm, Jest, Kotlin Gradle, and KMP Gradle examples. Document configuration, requirements, execution behavior, and test successful, failed, and unavailable tool paths. Keep side effects in actions and checks pure, consistent with workflow conventions.

## Outcome

Added the reusable `createStaticAnalysisStep` integration, with bounded no-shell process execution, normalized results, a pass/fail gate, and runtime injection for tests. Added example step configurations for Java Gradle, pnpm, npm, Jest, Kotlin Gradle, and KMP Gradle, with setup guidance.

## Acceptance criteria

- Static analysis can be invoked as an explicit workflow step and reports pass/fail. **Complete.**
- Examples show integration for all supported technology workflows. **Complete.**
- Tests cover successful, failed, and unavailable/configured tool behavior. **Complete.**
- Documentation explains configuration and composition. **Complete.**
