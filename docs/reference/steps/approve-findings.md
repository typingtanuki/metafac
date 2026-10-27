# Approve findings

## Behavior

Displays findings from the review and requires explicit operator approval. Empty findings or rejected approval skip the follow-up issue creation step.

## Requirements and parameters

Requires review findings from the previous step; the approval is interactive and has no additional configuration parameter.

Implementation: `src/workflow/actions/approve-review-findings.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).