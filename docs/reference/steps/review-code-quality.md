# Review code quality

## Behavior

Reviews implementation quality and returns model approval or feedback to development. This approval is a workflow gate, not human authorization for commit or other mutations.

## Requirements and parameters

Uses reviewer model and current source snapshot. Shares a five-failure retry budget with request review.

Implementation: `src/workflow/steps/code/review-feature.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).
