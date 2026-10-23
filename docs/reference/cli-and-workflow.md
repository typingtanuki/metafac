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

The CLI first prompts for a workflow, displays its name, description, and graph, and asks whether to continue or go back. The selected workflow then runs its input steps. **Implement feature** asks for the feature prompt and target repository path before repository checks, and asks for one pi model inside development. There are no positional CLI arguments.

## Workflow steps

The workflow is defined in `src/workflow/feature-workflow.ts`; its step objects live under `src/workflow/steps/`, checks under `src/workflow/checks/`, and actions under `src/workflow/actions/`. The runner follows explicit `next` edges, including conditional edges for loops:

| Step | Behavior |
| --- | --- |
| `Enter feature request` | Its action uses Inquirer to collect the prompt and store it in workflow options. |
| `Enter repository path` | Its action uses Inquirer to collect the target path. |
| `Detect Beads` | A pre-execution switch runs `bd -C <repo> where --json`. If available, its action records `beadsEnabled=true`; otherwise the step skips and the workflow default remains false. |
| `Check clean repository` | A pre-execution gate uses Git to validate the repository and rejects staged, unstaged, or untracked changes. |
| `Create feature bead` | A pre-execution switch checks the Beads metadata; when enabled, its action creates a `feature` bead with the prompt as its description and stores its ID. |
| `Develop feature` | Its action selects one pi model, implements the request once, then routes to the separate review step. On graph re-entry it uses the feedback recorded in metadata. |
| `Review feature` | Its action reviews one implementation and records approval or feedback. A post-execution gate enforces at most five retries; a graph transition routes approval to commit or feedback back to development. |
| `Commit feature` | Its action stages all target-repository changes and commits them with a generated Conventional Commit subject. When available, the Beads ID is appended in parentheses. |
| `Close feature bead` | A pre-execution switch checks that an issue ID exists; its action closes the issue after a successful commit. |

A failed gate or action stops the workflow. A switch that returns an explanation skips that step, then execution follows its configured `next` edge. Therefore a failed commit does not close a bead. If closing the bead fails after the Git commit, the code is committed but the workflow reports failure and the bead may remain open.

## Workflow composition API

A `Workflow<T>` in `src/workflow/types.ts` has a name, description, a `startStep`, and a graph of named `Step<T>` values. Every step has a description, optional `next` edge or conditional transition, and one or more stages: pre-execution gate, pre-execution switch, action, or post-execution gate. TypeScript requires at least one stage; the runner also validates names, graph edges, and stage presence at runtime. `src/workflow/catalog.ts` lists workflows shown at startup, and the user can review a text rendering of each graph before execution.

A `Check<T>` has a name, description, and `check(options)` function. It returns `true` for pass or a non-empty explanation string for failure/skip. Checks receive `metadata` as a `ReadonlyMap` and must not mutate system state. For a gate, a string fails the workflow; for a switch, a string skips that step and allows dependent steps to continue.

An `Action<T>` has a name, description, and `execute(options)` function. It receives exactly one options object, containing the workflow input fields and mutable metadata. Actions may change the system or throw to fail the workflow.

`runWorkflow(workflow, input)` creates per-run metadata from `workflow.initialMetadata` and passes the input plus metadata to every check and action. The runner follows explicit `next` edges; conditional transitions route on a pure check's pass/failure result. Cycles are allowed and bounded by `maxStepExecutions` (default 100). The feature workflow starts with `beadsEnabled=false`; the detecting step records true when its switch passes and its action runs.

`WorkflowMetadata` is `Map<string, unknown>`. Existing keys are exported from `src/workflow/metadata.ts`:

| Key constant | Stored value | Consumer |
| --- | --- | --- |
| `BEADS_ENABLED` (`"beadsEnabled"`) | boolean | `create-bead` and `close-bead` |
| `BEAD_ID` (`"beadId"`) | string, when created | commit and close steps |
| `PI_MODEL` (`"piModel"`) | selected model and runtime | development and review steps |
| `REVIEW_APPROVED` (`"reviewApproved"`) | boolean | review transition |
| `REVIEW_FEEDBACK` (`"reviewFeedback"`) | string array | next development attempt and reviewer context |
| `REVIEW_RETRIES` (`"reviewRetries"`) | number | review retry-limit gate |

Connect steps with `next` edges; conditional transitions name both pass and failure destinations. Metadata is shared by all steps, so graph paths should route through each producer before a consumer.

## Commit format

The message subject is generated from the first part of the user prompt, normalized to one line and shortened when long:

```text
feat: <prompt summary>
feat: <prompt summary> (factory-abc)
```

The second form is used when a Beads issue was created. The implementation currently always uses the Conventional Commit type `feat`.
