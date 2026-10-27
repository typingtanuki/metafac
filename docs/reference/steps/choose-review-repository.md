# Choose repository

## Behavior

Prompts the operator for the repository whose implementation will be compared with a closed Beads issue.

## Requirements and parameters

No positional parameter; the Inquirer prompt collects the repository path into workflow options. The path must be a Git checkout usable by subsequent Beads and review operations.

Implementation: `src/workflow/steps/code/review-closed-bead.ts` and `src/workflow/actions/prompt-for-review-repository.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).