# Choose closed bead

## Behavior

Lists closed Beads issues from the selected repository and prompts the operator to choose one. A pre-execution gate requires a valid Git repository before listing issues.

## Requirements and parameters

Requires `bd` and a Beads workspace containing at least one closed issue. Repository path is supplied by the preceding step; no additional user parameter is required.

Implementation: `src/workflow/steps/code/review-closed-bead.ts` and `src/workflow/actions/select-closed-bead.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).