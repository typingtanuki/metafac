# Create finding beads

## Behavior

Creates one open priority-2 bug bead for each approved finding and links it to the reviewed issue with `discovered-from`. A switch skips creation when approval was declined or there are no findings. This writes only to the selected local Beads workspace, but it creates persistent issues and links; there is no rollback if some creations succeed before a later one fails.

## Requirements and parameters

Requires explicit approval for the current findings, a selected source bead, and a functioning Beads CLI/workspace. Finding text is derived from the review; no separate input is prompted. Caller must authorize issue creation in that workspace; approval does not authorize other mutations.

Implementation: `src/workflow/steps/code/review-closed-bead.ts` and `src/workflow/actions/create-finding-beads.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).