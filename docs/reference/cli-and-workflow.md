# CLI and workflow reference

## Requirements and commands

- Node.js 22.19 or newer (required by the pi coding-agent package).
- pnpm for the documented install and scripts.
- pi credentials for at least one available model.
- The `bd` CLI is needed for Beads issue tracking. If it is missing or no workspace is found, the Beads detection switch skips issue management and logs the reason.

| Command | Purpose |
| --- | --- |
| `pnpm install` | Install dependencies. |
| `pnpm start` | Run the interactive feature workflow. |
| `pnpm typecheck` | Run TypeScript type checking. |
| `pnpm test` | Run the Node.js test suite through `tsx`. |

The CLI prompts in this order: feature prompt, target Git repository path, then pi model (after the workflow's initial checks and issue creation). There are no positional CLI arguments for the request or path.

## Workflow steps

The workflow is defined in `src/workflow/feature-workflow.ts`; its step objects live under `src/workflow/steps/`, checks under `src/workflow/checks/`, and actions under `src/workflow/actions/`. Each step waits for its declared predecessors:

| Step | Behavior |
| --- | --- |
| `Detect Beads` | A pre-execution switch runs `bd -C <repo> where --json`. If available, its action records `beadsEnabled=true`; if absent, the step skips and the workflow's default metadata remains false. |
| `Check clean repository` | A pre-execution gate uses Git to validate the repository and rejects staged, unstaged, or untracked changes. |
| `Create feature bead` | A pre-execution switch checks the Beads metadata; when enabled, its action creates a `feature` bead with the prompt as its description and stores its ID. |
| `Develop feature` | Its action prompts for one available pi model, implements the request, then invokes a separate reviewer. Reviewer feedback is retained across retries; there are at most five retries. |
| `Commit feature` | Its action stages all target-repository changes and commits them with a generated Conventional Commit subject. When available, the Beads ID is appended in parentheses. |
| `Close feature bead` | A pre-execution switch checks that an issue ID exists; its action closes the issue after a successful commit. |

A failed gate or action prevents dependent steps from running. A switch that returns an explanation skips its step but counts as complete for dependency ordering. Therefore a failed commit does not close a bead. If closing the bead fails after the Git commit, the code is committed but the workflow reports failure and the bead may remain open.

## Workflow composition API

A `Workflow<T>` in `src/workflow/types.ts` has a name, description, and graph of named `Step<T>` values. Every step has a description, optional dependency names, and one or more stages: pre-execution gate, pre-execution switch, action, or post-execution gate. TypeScript requires at least one stage; the runner also validates names, graph edges, and stage presence at runtime.

A `Check<T>` has a name, description, and `check(options)` function. It returns `true` for pass or a non-empty explanation string for failure/skip. Checks receive `metadata` as a `ReadonlyMap` and must not mutate system state. For a gate, a string fails the workflow; for a switch, a string skips that step and allows dependent steps to continue.

An `Action<T>` has a name, description, and `execute(options)` function. It receives exactly one options object, containing the workflow input fields and mutable metadata. Actions may change the system or throw to fail the workflow.

`runWorkflow(workflow, input)` creates per-run metadata from `workflow.initialMetadata` and passes the input plus metadata to every check and action. The feature workflow starts with `beadsEnabled=false`; the detecting step records true when its switch passes and its action runs.

`WorkflowMetadata` is `Map<string, unknown>`. Existing keys are exported from `src/workflow/metadata.ts`:

| Key constant | Stored value | Consumer |
| --- | --- | --- |
| `BEADS_ENABLED` (`"beadsEnabled"`) | boolean | `create-bead` and `close-bead` |
| `BEAD_ID` (`"beadId"`) | string, when created | commit and close steps |

Add step dependencies explicitly with `dependsOn`; metadata is shared by all steps, so dependencies should also express ordering for any producer/consumer pair.

## Commit format

The message subject is generated from the first part of the user prompt, normalized to one line and shortened when long:

```text
feat: <prompt summary>
feat: <prompt summary> (factory-abc)
```

The second form is used when a Beads issue was created. The implementation currently always uses the Conventional Commit type `feat`.
