# Review request compliance

## Behavior

Checks implementation against the requested behavior; rejection routes back to development. Model approval allows the graph to continue after both reviews cover the same source, but is not human authorization for a commit or other mutation.

## Requirements and parameters

Uses reviewer model, request, and source snapshot; both review approvals must cover same source.

Implementation: `src/workflow/steps/code/review-feature.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).
