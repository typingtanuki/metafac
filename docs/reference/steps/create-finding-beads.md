# Create finding beads

## Behavior

Creates one open priority-2 bug bead for each approved finding and links it to the reviewed issue with `discovered-from`. A switch skips creation when approval was declined or there are no findings.

## Requirements and parameters

Requires explicit approval, a selected source bead, and a functioning Beads CLI/workspace. Finding text is derived from the review; no separate input is prompted.

Implementation: `src/workflow/steps/code/review-closed-bead.ts` and `src/workflow/actions/create-finding-beads.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).