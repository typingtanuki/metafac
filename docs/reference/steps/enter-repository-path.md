# Enter repository path

## Behavior

Prompts for and passes the target checkout path.

## Requirements and parameters

Interactive path input; later Git/task-tracker steps require a valid repository.

Implementation: `src/workflow/steps/signal/prompt-for-repository.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).
