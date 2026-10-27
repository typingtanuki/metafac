# Review code quality

## Behavior

Reviews implementation quality and returns approval or feedback to development.

## Requirements and parameters

Uses reviewer model and current source snapshot. Shares a five-failure retry budget with request review.

Implementation: `src/workflow/steps/code/review-feature.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).
