# Technology build/test

## Behavior

Runs explicit project build/test commands selected by the workflow, not autodetection.

## Requirements and parameters

See workflow references for exact commands. Requires the selected project toolchain/scripts; failures prevent commit.

Implementation: `src/workflow/steps/` (technology commands: `src/integrations/technology-commands.ts`). This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).
