# Configurable verification before commit

**Status:** Proposed; not scheduled.

## Problem

The MVP commits after implementation review without running the target repository's tests, linters, or build. Review approval cannot guarantee that the project's own checks pass.

## Scope

Define an opt-in way to select or configure repository checks, run them after implementation review and before commit, capture their output, and stop without committing if a required check fails. Preserve the current no-check behavior unless the user opts in or a repository policy says otherwise.

## Acceptance criteria

- Checks execute only when configured for the target repository or explicitly requested.
- Output and exit status are visible to the user.
- A failing required check prevents the commit and bead closure.
- The design avoids evaluating arbitrary shell strings without clear user trust/consent.
