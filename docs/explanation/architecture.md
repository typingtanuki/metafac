# Architecture and design

The factory is a local TypeScript CLI with two workflows: implement a feature request, or review an existing implementation against a closed Beads issue. It coordinates existing tools rather than managing source code itself: Git protects and commits implementation changes, the pi SDK runs developer/reviewer sessions, and Beads tracks work and review findings.

## System context

```mermaid
flowchart TB
    classDef person fill:#08427B,stroke:#073B6E,color:#FFFFFF;
    classDef internalSystem fill:#1168BD,stroke:#0F5DAA,color:#FFFFFF;
    classDef externalSystem fill:#999999,stroke:#888888,color:#FFFFFF;
    classDef boundary fill:none,stroke:#444444,stroke-dasharray: 5 5,color:#444444;

    User["<strong>User</strong><br/>[Person]<br/><br/>Chooses a workflow and provides its inputs"]:::person
    subgraph Local_Boundary["User machine"]
        Factory["<strong>Software Factory</strong><br/>[TypeScript CLI]<br/><br/>Runs a dependency-ordered workflow"]:::internalSystem
        Target["<strong>Target Git repository</strong><br/>[Software system]<br/><br/>Feature code, Git history, optional Beads workspace"]:::internalSystem
    end
    Pi["<strong>pi SDK and configured model provider</strong><br/>[External system]<br/><br/>Implements and reviews repository changes"]:::externalSystem
    Git["<strong>Git</strong><br/>[External tool]<br/><br/>Validates clean state and records commit"]:::externalSystem
    Beads["<strong>Beads CLI/database</strong><br/>[External tool]<br/><br/>Tracks feature issues and review findings"]:::externalSystem

    User -->|Enters request and chooses model| Factory
    Factory -->|Reads and writes within| Target
    Factory -->|Runs implementation and review sessions| Pi
    Factory -->|Checks status and commits| Git
    Factory -->|Reads closed issues; creates/closes issues| Beads
    class Local_Boundary boundary;
```

## Runtime workflow

```mermaid
flowchart LR
    Start["Workflow selector"] --> Preview["Display name, description, and step graph"]
    Preview -->|Go back| Start
    Preview -->|Continue| Prompt["Prompt-input action"]
    Prompt --> Repo["Repository-input action"]
    Repo --> Detect{"Beads switch\ncheck workspace"}
    Detect -->|Enabled: record true| Record["Record Beads metadata action"]
    Detect -->|Disabled: keep default false| Tracker["Detect configured task tracker"]
    Record --> Tracker
    Tracker --> Clean["Clean-repository gate"]
    Clean --> ChooseDeveloper["Select developer model"]
    ChooseDeveloper --> ChooseReviewer["Select reviewer model"]
    ChooseReviewer --> Create{"Beads enabled?"}
    Create -->|Yes| NewIssue["Create feature bead\nwrite beadId metadata"]
    Create -->|No| Implement["Develop feature step\ndeveloper action"]
    NewIssue --> Implement
    Implement --> Quality["Review code quality\nstandards only"]
    Quality -->|changes required; retry limit allows| Implement
    Quality -->|fifth rejection| Failure["Workflow stops"]
    Quality -->|OK| Compliance["Review request compliance\nuser request only"]
    Compliance -->|changes required; retry limit allows| Implement
    Compliance -->|fifth rejection| Failure
    Compliance -->|OK| Validate["Detected compile/lint/test checks"]
    Validate -->|failure; retries remain| Implement
    Validate -->|checks pass or none detected| Commit["Commit generated feat: subject\ninclude task ID when present"]
    Commit --> Close{"task ID present?"}
    Close -->|Yes| CloseIssue["Close task via selected tracker"]
    Close -->|No| Done["Done"]
    CloseIssue --> Done
```

The **Review closed feature bead** workflow follows a separate read-only path: it selects a repository and a closed bead, chooses a model, checks the current checkout against the bead's requirements, and creates linked bug beads for concrete gaps.

```mermaid
flowchart LR
    Start["Choose repository"] --> Closed["Select closed bead"]
    Closed --> Model["Select reviewer model"]
    Model --> Review["Read-only implementation review"]
    Review -->|findings| Approve{"Operator approves findings?"}
    Approve -->|Yes| Issues["Create one linked bug bead per finding"]
    Approve -->|No| Done
    Review -->|no findings| Done["Done"]
```

## Responsibilities and data flow

- **CLI (`src/index.ts`)** presents the workflow catalog, previews the selected graph, and asks whether to continue or return to selection.
- **Workflow engine (`src/workflow/types.ts`, `src/workflow/runner.ts`)** defines the generic graph and per-run context. It validates graph targets, records step attempts and terminal status, and follows explicit edges (including conditional loops). It contains no provider-specific process or network implementation.
- **Catalog and presentation (`src/workflow/catalog.ts`, `src/workflow/presentation.ts`)** list workflows with bold names and descriptions, and render their named steps and descriptions before execution.
- **Workflow composition (`src/workflow/steps/`, `src/workflow/feature-workflow.ts`, `src/workflow/review-workflow.ts`)** assembles typed checks, actions, and integration results into graphs. Checks express gates; actions own side effects. Provider-specific process and network behavior lives in `src/integrations/`, behind typed operations consumed by workflow steps.
- **External integrations (`src/integrations/`)** own Git, Beads, task-tracker, pull-request, project-validation, and platform-specific process/API behavior. They return normalized typed results; workflow steps decide where those results route. The project keeps integrations as ordinary TypeScript modules rather than adding a plugin engine.
- **Pi integration (`src/workflow/actions/select-model.ts`, `implement-feature.ts`, `review-feature.ts`)** selects models under role identifiers in run context. Developer calls use the `developer` selection; code reviews use the separate `reviewer` selection. Reviewer sessions are limited to read-only tools with MCP tools excluded.

The feature request and target path are collected by workflow actions and stored in workflow options. The feature workflow selects its task tracker from project configuration or a local Beads workspace; Beads keeps its exact-prompt recovery behavior, and GitHub Projects/Jira use stable task references. Shared step-to-step facts live in the run's `WorkflowContext.metadata`; model-selection steps store each choice under a role identifier so generation and review can use different models. Checks receive a read-only view, while actions receive the mutable context. A source-level architecture test prevents direct child-process and network implementation from returning to `src/workflow`; Git, Beads, task-tracker, validation, and container operations are delegated to typed integration functions. Persistent history stores only allowlisted references (such as Bead and commit IDs) and the selected provider/model identifier, not prompts, model runtime objects, or reviewer transcripts. `pnpm start -- history` inspects recent runs. Explicit edges ensure a consumer cannot run before its producer. Code-quality approval advances to request-compliance review; approval from both reviewers advances to project validation, and only passing checks route to commit. A rejection by either reviewer routes back to development, and the shared gate stops after the fifth rejection, before another retry. Failed project checks also route back to development with their summaries, up to five failures. A failed switch skips its step, while a failed gate or action fails the workflow.

## Failure and recovery boundaries

A dirty checkout fails before issue creation, model selection, or AI edits. A pi or review failure prevents commit. A successful commit is followed by task closure through the selected tracker, so a close failure can leave a committed change with an open task. Likewise, interruption after task creation but before completion may leave an open task. History checkpoints created IDs and offers `git show`/`bd show` inspection commands; users must verify the commit and issue before manually closing or retrying. The factory does not automatically close issues or resume interrupted runs.

The feature workflow runs detected compile, lint, and test checks before commit. A failed check routes back to development with its summary, bounded to five validation failures; projects with no supported check configuration skip validation. Workflows still have no automatic resume. The feature workflow has no rollback after the agent edits files. Beads feature-task creation reuses an existing open issue for an exact prompt; configured GitHub Projects and Jira tasks use a stable prompt reference. Finding beads are checkpointed one at a time and deduplicated across retries by a stable external reference. Bead closure checks the issue's current state before retrying. The history command offers manual recovery instructions but never changes Beads state itself. Automated review is not a substitute for project-specific tests or human review.
