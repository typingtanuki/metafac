# CLI and workflow reference

## Supported platforms

The built-in resource, disk, host, network, and SSH integrations target Linux, macOS, and Windows. Windows uses `tasklist.exe` for process listings and OpenSSH `ssh.exe`/`scp.exe` for remote operations; OpenSSH Client must be installed and on `PATH`. SSH transfers support POSIX absolute paths and Windows drive paths without spaces or shell metacharacters. The system snapshot reports `loadAverage: null` on Windows, where load average is unavailable. See the [supported-platform reference](platform-support.md) for platform behavior and verification.

## Requirements and commands

- Node.js 22.19 or newer (required by the pi coding-agent package).
- pnpm for the documented install and scripts.
- pi credentials for at least one available model.
- The `bd` CLI is needed for Beads issue tracking. **Implement feature** skips its optional Beads lifecycle when no workspace is found; **Review closed feature bead** requires a Beads workspace with at least one closed issue.

| Command | Purpose |
| --- | --- |
| `pnpm install` | Install dependencies. |
| `metafac init` | Add the local metafac dev dependency, install agent skills, and add repository instructions at the current Git root. |
| `metafac prime` | Print agent context for workflow composition, registered workflows/steps, and reusable modules. |
| `metafac check <workflow.ts>` | Load and validate a trusted repository-local TypeScript workflow without running its steps. |
| `metafac run [workflow.ts]` | Run a custom TypeScript workflow, or use a legacy `.metafac.json` when no file is given. |
| `pnpm start` | Choose and run an interactive feature or implementation-review workflow from the source checkout. |
| `metafac history [limit]` | Inspect recent workflow runs (10 by default; at most the newest 100 are retained). |
| `metafac show <run-id>` | Show one run's step attempts, safe references, errors, and manual recovery guidance. |
| `metafac metrics [limit | run-id]` | Report outcomes, step retries, and durations for recent runs or one selected run (10 recent by default). |
| `pnpm typecheck` | Run TypeScript type checking. |
| `pnpm test` | Run the Node.js test suite through `tsx`. |

The CLI first prompts for a workflow, displays its name, description, and graph, and asks whether to continue or go back. Choose Java Gradle, pnpm, npm, Jest, Kotlin Gradle, or KMP Gradle to implement a feature with explicit matching checks; these workflows do not autodetect project tooling. A mixed-stack repository requires separate workflow runs, one per stack. **Review closed feature bead** remains a separate review workflow. Feature workflows collect the prompt and repository path, then select separate developer and reviewer models. Every model-backed action must be preceded on every reachable path by selection of the role it consumes; the reviewer selection is required before documentation updates and review actions.

## Workflow steps

Technology-specific workflows are composed in `src/workflow/technology-workflows.ts`; focused command steps live in `src/integrations/technology-commands.ts`. Shared feature steps live in lifecycle directories under `src/workflow/steps/` (`signal/`, `triage/`, `code/`, and `release/`); checks live under `src/workflow/checks/`, and actions under `src/workflow/actions/`. The runner follows explicit `next` edges, including conditional edges for review retries:

| Step | Behavior |
| --- | --- |
| `Enter feature request` | Its action uses Inquirer to collect the prompt and store it in workflow options. |
| `Enter repository path` | Its action uses Inquirer to collect the target path. |
| `Detect Beads` | A pre-execution switch runs `bd -C <repo> where --json`. If available, its action records `beadsEnabled=true`; otherwise the step skips and the workflow default remains false. |
| `Detect task tracker` | Selects `.software-factory.json` tracker configuration, Jira environment configuration, or the detected Beads workspace. If none is available, task creation and closure are skipped. |
| `Check clean repository` | A pre-execution gate uses Git to validate the repository and rejects staged, unstaged, or untracked changes. |
| `Select developer model` | Its action stores the chosen pi model under the `developer` identifier in run context. |
| `Select reviewer model` | Its action stores an independent model under the `reviewer` identifier; it must precede documentation updates and review actions that consume that role. |
| `Create feature task` | Creates work through the selected provider-neutral tracker. Beads retains its exact-prompt recovery behavior; configured GitHub Projects and Jira use stable references to recover a previously created work item. |
| `Develop feature` | Its action retrieves the model selected for `developer`, implements the request, then routes to the separate review step. On graph re-entry it uses the feedback recorded in metadata. |
| `Update documentation` | Uses the `reviewer` model to review project documentation as a whole against relevant source, configuration, and tests, then make required documentation edits; the reviewer selector must have run first. |
| `Review code quality` | Checks code quality and repository standards. Approval advances to request-compliance review; feedback returns to development. |
| `Review request compliance` | Checks whether the implementation fulfills the user's request. Approval advances to the selected workflow's explicit build/test steps; feedback returns to development. Review failures across both steps are limited to five before the workflow fails. |
| Technology-specific steps | Java Gradle runs Gradle `build` and `test`; pnpm/npm run their respective `build` and `test` scripts; Jest runs `npm exec --offline -- jest --runInBand`; Kotlin Gradle runs `build` and `test`; KMP Gradle runs `build` and `allTests`. Failures stop before commit; no tooling is inferred or skipped. |
| `Commit feature` | Its action stages all target-repository changes and commits them with a generated Conventional Commit subject. The selected task ID is appended in parentheses when available. |
| `Close feature task` | A pre-execution switch checks that a task ID exists; its selected tracker adapter closes the issue after a successful commit. |

A failed gate or action stops the workflow. A switch that returns an explanation skips that step, then execution follows its configured `next` edge. Therefore a failed commit does not close a bead. If closing the bead fails after the Git commit, the code is committed but the workflow reports failure and the bead may remain open.

## Review closed feature bead workflow

This workflow lives in `src/workflow/review-workflow.ts`. It lists `bd` issues with status `closed` from the selected repository, loads the selected issue details, selects the model under the `reviewer` identifier, and uses it with read-only repository tools to assess the current checkout (including working-tree changes) against the bead description, acceptance criteria, and design. The model must return a JSON array of findings; an invalid response fails before any follow-up issue is created. The workflow previews valid findings and requires explicit approval before creating any beads. Each approved finding becomes an open priority-2 `bug` bead linked to the reviewed bead with `discovered-from`. Declined or empty findings do not create beads. It does not modify the source repository or the selected closed bead.

## Host resource integration

`src/integrations/system-resources.ts` exports read-only host snapshots (`getSystemResources`), filesystem capacity (`getDiskUsage`), workflow actions that store each result in metadata, and a pure minimum-available-space check. `examples/system-resources-workflow.ts` shows how to compose them into a typed workflow; `pnpm test` covers the structured results and check behavior.

## Host diagnostics

`src/integrations/host-diagnostics.ts` combines the resource snapshot with a bounded process listing (`ps -eo pid=,comm=` on POSIX or `tasklist.exe /FO CSV /NH` on Windows). It records only process IDs and names, not command-line arguments. The action stores results in workflow metadata; `processCountCheck` is pure. `examples/host-diagnostics-workflow.ts` demonstrates the composition.

## Network diagnostics

`src/integrations/network-diagnostics.ts` exposes bounded DNS resolution and TCP-handshake probes that return structured success/error results instead of interpolating into a shell. The paired checks read those results from workflow metadata; actions execute the probes. `examples/network-diagnostics-workflow.ts` composes DNS validation before the TCP probe.

## SSH integration

`src/integrations/ssh.ts` exports a readiness check, remote-command action, and upload/download actions. They use the user's existing OpenSSH config or agent credentials, require strict known-host verification, disable agent forwarding, and impose a maximum five-minute process timeout. A remote command is intentionally interpreted by the remote shell; use only explicit trusted commands. File-transfer paths are restricted to absolute remote paths without shell metacharacters. `examples/ssh-workflow.ts` shows the typed workflow composition; tests use fake `ssh`/`scp` executables and never contact a host.

## Workflow authoring guides

- [Add a workflow step](../how-to-guides/add-a-workflow-step.md)
- [Write a pure check](../how-to-guides/write-pure-checks.md)
- [Write a workflow action](../how-to-guides/write-workflow-actions.md)
- [Compose and register a workflow](../how-to-guides/compose-workflows.md)

## Workflow composition API

A `Workflow<T>` in `src/workflow/types.ts` has a name, description, a `startStep`, and a graph of named `Step<T>` values. Every step has a description, optional `next` edge or conditional transition, and one or more stages: pre-execution gate, pre-execution switch, action, or post-execution gate. TypeScript requires at least one stage; the runner also validates names, graph edges, and stage presence at runtime. `src/workflow/catalog.ts` lists workflows shown at startup, and the user can review a text rendering of each graph before execution.

A `Check<T>` has a name, description, and `check(options)` function. It returns `true` for pass or a non-empty explanation string for failure/skip. Checks receive a read-only `context` view, including metadata as a `ReadonlyMap`, and must not mutate system state. For a gate, a string fails the workflow; for a switch, a string skips that step and allows dependent steps to continue.

An `Action<T>` has a name, description, and `execute(options)` function. It receives exactly one options object, containing the workflow input fields and mutable `context`. Actions may change the system or throw to fail the workflow.

`runWorkflow(workflow, input)` creates a `WorkflowContext` with a stable run ID, timestamps, terminal status, step-attempt history, and a metadata map initialized from `workflow.initialMetadata`. Actions receive the mutable context; checks receive a read-only context view. The runner follows explicit `next` edges; conditional transitions route on a pure check's pass/failure result. Cycles are allowed and bounded by `maxStepExecutions` (default 100). Before each step it prints a plain-text progress header with the previous, current, and next step; conditional steps show both possible destinations until the branch resolves, retries include their attempt number, and terminal lines mark completion or failure. The feature workflow starts with `beadsEnabled=false`; the detecting step records true in `context.metadata` when its switch passes and its action runs.

Run records are stored atomically under `~/.software-factory/runs/` (or `SOFTWARE_FACTORY_RUNS_DIR` when set), with private file permissions; the newest 100 are kept. `pnpm start -- history [limit]` lists recent runs, `show <run-id>` displays one run's status, step attempts, safe references, review outcomes, validation evidence, workflow-definition fingerprint, and manual recovery instructions, and `metrics [limit | run-id]` summarizes terminal outcomes, per-step retries, and durations. Metrics are deterministic and read-only; a step duration is reported unavailable when any attempt lacks valid start/end timestamps. Bead and commit IDs are checkpointed immediately after creation. Repeating an exact feature prompt reuses its matching open issue; finding creation uses a stable external reference to avoid duplicates when the same finding is retried, and closure checks whether a bead is already closed before issuing another close. These lookups are not atomic across concurrent runs. History persists only allowlisted references, review counters, bounded redacted validation evidence, concise source-bound review outcomes, source fingerprints, the workflow's declared-graph fingerprint, and the selected provider/model identifier: prompts, model runtime objects, full reviewer feedback/transcripts, full tool output, and arbitrary metadata are excluded. The workflow fingerprint covers declared graph metadata and transitions, not implementation function bodies. Error messages and diagnostic summaries are bounded and common credential patterns are redacted. History persistence is best-effort and cannot change a workflow's success or failure.

`WorkflowMetadata` is `Map<string, unknown>` held at `context.metadata`. Existing keys are exported from `src/workflow/metadata.ts`:

| Key constant | Stored value | Consumer |
| --- | --- | --- |
| `BEADS_ENABLED` (`"beadsEnabled"`) | boolean | `create-bead` and `close-bead`; persisted in run history |
| `BEAD_ID` (`"beadId"`) | string, when selected or created | commit, close, and run-history reference |
| `BEAD_CLOSED` (`"beadClosed"`) | boolean, after verified closure | recovery state and run history |
| `PI_MODEL` (`"piModel:<role>"`) | selected model and runtime under `developer` or `reviewer` | generator and reviewer retrieve their own model; only provider/model identifiers are persisted |
| `REVIEW_APPROVED` (`"reviewApproved"`) | boolean | current review transition |
| `QUALITY_REVIEW_FEEDBACK` (`"qualityReviewFeedback"`) | string array | quality reviewer context and next development attempt |
| `REQUEST_REVIEW_FEEDBACK` (`"requestReviewFeedback"`) | string array | request-compliance reviewer context and next development attempt |
| `LAST_REVIEW_FEEDBACK` (`"lastReviewFeedback"`) | string | details from the most recent rejected review, shown if the retry gate fails |
| `REVIEW_RETRIES` (`"reviewRetries"`) | number | shared retry-limit gate across both review steps; persisted |
| `REVIEW_OUTCOMES` (`"reviewOutcomes"`) | bounded array of sanitized decisions, summaries, source fingerprints, and per-scope attempts | run details and privacy-filtered history |
| `WORKFLOW_DEFINITION_FINGERPRINT` (`"workflowDefinitionFingerprint"`) | SHA-256 of workflow name, description, declared stages, and transitions | persisted as top-level run provenance |
| `COMMIT_ID` (`"commitId"`) | string | commit reference in run history |
| `FINDING_BEAD_IDS` (`"findingBeadIds"`) | string array | created review-finding references in run history |

Connect steps with `next` edges; conditional transitions name both pass and failure destinations. Context metadata is shared by all steps, so graph paths should route through each producer before a consumer.

## Commit format

The message subject is generated from the first part of the user prompt, normalized to one line and shortened when long:

```text
feat: <prompt summary>
feat: <prompt summary> (factory-abc)
```

The second form is used when a Beads issue was created. The implementation currently always uses the Conventional Commit type `feat`.
