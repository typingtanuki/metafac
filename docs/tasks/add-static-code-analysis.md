# Add static code analysis workflow steps and technology examples

**Status:** Proposed (Beads: `factory-2q6`).

## Goal

Provide an explicit static-analysis step with actionable pass/fail results, plus examples that show how to compose analysis into supported technology workflows.

## Scope

Support Java Gradle, pnpm, npm, Jest, Kotlin Gradle, and KMP Gradle examples. Document configuration, requirements, execution behavior, and test successful, failed, and unavailable tool paths. Keep side effects in actions and checks pure, consistent with workflow conventions.

## Acceptance criteria

- Static analysis can be invoked as an explicit workflow step and reports pass/fail.
- Examples show integration for all supported technology workflows.
- Tests cover successful, failed, and unavailable/configured tool behavior.
- Documentation explains configuration and composition.
