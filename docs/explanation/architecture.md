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
    ChooseReviewer --> Create{"Task tracker selected?"}
    Create -->|Yes| NewIssue["Create feature task\nrecord task ID"]
    Create -->|No| Implement["Develop feature step\ndeveloper action"]
    NewIssue --> Implement
    Implement --> Quality["Review code quality\nstandards only"]
    Quality -->|changes required; retry limit allows| Implement
    Quality -->|fifth rejection| Failure["Workflow stops"]
    Quality -->|OK| Compliance["Review request compliance\nuser request only"]
    Compliance -->|changes required; retry limit allows| Implement
    Compliance -->|fifth rejection| Failure
    Compliance -->|OK| Validate["Explicit technology build/test steps"]
    Validate -->|failure| Failure
    Validate -->|all commands pass| Commit["Commit generated feat: subject\ninclude task ID when present"]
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
- **Workflow composition (`src/workflow/steps/{signal,triage,code,release}/`, `src/workflow/technology-workflows.ts`, `src/workflow/review-workflow.ts`)** groups step declarations by lifecycle and assembles typed checks, actions, and integration results into graphs. Technology workflows explicitly name build/test steps; checks express gates and actions own side effects. Provider-specific process and network behavior lives in `src/integrations/`.
- **External integrations (`src/integrations/`)** own Git, Beads, task-tracker, pull-request, project-validation, and platform-specific process/API behavior. They return normalized typed results; workflow steps decide where those results route. The project keeps integrations as ordinary TypeScript modules rather than adding a plugin engine.
- **Pi integration (`src/workflow/actions/select-model.ts`, `implement-feature.ts`, `review-feature.ts`)** selects models under role identifiers in run context. Developer calls use the `developer` selection; code reviews use the separate `reviewer` selection. Reviewer sessions are limited to read-only tools with MCP tools excluded.

Feature workflows are selected explicitly by technology: Java Gradle, pnpm, npm, Jest, Kotlin Gradle, or KMP Gradle. They share implementation and review steps, then run only their named build/test commands; the factory does not infer tooling from repository contents. A mixed-stack project uses separate workflow runs. Shared step-to-step facts live in `WorkflowContext.metadata`; developer and reviewer model selections remain separate. Checks receive a read-only view and actions receive mutable context. Child processes stay in typed integrations, not workflow composition. Both reviews must approve the same source snapshot before the selected checks run; a rejected review returns to development. A failed focused command stops the workflow before commit and is not automatically retried.

## Failure and recovery boundaries

A dirty checkout fails before issue creation, model selection, or AI edits. A pi or review failure prevents commit. A successful commit is followed by task closure through the selected tracker, so a close failure can leave a committed change with an open task. Likewise, interruption after task creation but before completion may leave an open task. History checkpoints created IDs and offers `git show`/`bd show` inspection commands; users must verify the commit and issue before manually closing or retrying. The factory does not automatically close issues or resume interrupted runs.

The selected technology workflow runs its explicit build and test commands before commit. Missing commands or tools fail rather than being silently skipped. Workflows still have no automatic resume. The feature workflow has no rollback after the agent edits files. Beads feature-task creation reuses an existing open issue for an exact prompt; configured GitHub Projects and Jira tasks use a stable prompt reference. Finding beads are checkpointed one at a time and deduplicated across retries by a stable external reference. Bead closure checks the issue's current state before retrying. The history command offers manual recovery instructions but never changes Beads state itself. Automated review is not a substitute for project-specific tests or human review.
