# Review request compliance

## Behavior

Checks implementation against the requested behavior; rejection routes back to development.

## Requirements and parameters

Uses reviewer model, request, and source snapshot; both review approvals must cover same source.

Implementation: `src/workflow/steps/code/review-feature.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).
