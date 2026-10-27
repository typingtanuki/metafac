# Review implementation

## Behavior

Uses the reviewer model and read-only repository tools to compare the current checkout with the selected closed bead's description, acceptance criteria, and design. Stores structured review findings for operator approval; malformed model output fails before issue creation.

## Requirements and parameters

Requires selected repository, closed bead, and reviewer model. The reviewer has read-only tools; this step does not change the source repository or reviewed bead.

Implementation: `src/workflow/steps/code/review-closed-bead.ts` and `src/workflow/actions/review-closed-bead.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).