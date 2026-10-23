# Architecture and design

The factory is a local TypeScript CLI. Its input is a feature request and a path to a Git checkout. It coordinates existing tools rather than managing source code itself: Git protects the initial state and commits the result, the pi SDK runs developer and reviewer sessions in the target directory, and Beads is optional issue tracking.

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
    Beads["<strong>Beads CLI/database</strong><br/>[Optional external tool]<br/><br/>Tracks feature issue when enabled"]:::externalSystem

    User -->|Enters request and chooses model| Factory
    Factory -->|Reads and writes within| Target
    Factory -->|Creates developer and reviewer sessions| Pi
    Factory -->|Checks status and commits| Git
    Factory -->|Detects, creates, closes issue| Beads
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
    Detect -->|Disabled: keep default false| Clean["Clean-repository gate"]
    Record --> Clean
    Clean --> Create{"Beads enabled?"}
    Create -->|Yes| NewIssue["Create feature bead\nwrite beadId metadata"]
    Create -->|No| Choose
    NewIssue --> Choose["Choose pi model once"]
    Choose --> Implement["Develop feature step\ndeveloper action"]
    Implement --> Review["Review feature step\nreview action records approval/feedback"]
    Review -->|not OK; retries ≤5| Implement
    Review -->|retry count >5: gate fails| Failure["Workflow stops"]
    Review -->|OK| Commit["Commit generated feat: subject\ninclude beadId when present"]
    Commit --> Close{"beadId present?"}
    Close -->|Yes| CloseIssue["Close bead"]
    Close -->|No| Done["Done"]
    CloseIssue --> Done
```

## Responsibilities and data flow

- **CLI (`src/index.ts`)** presents the workflow catalog, previews the selected graph, and asks whether to continue or return to selection.
- **Workflow model (`src/workflow/types.ts`, `src/workflow/runner.ts`)** defines named workflows, steps, checks, actions, and per-run metadata. The runner evaluates switches and gates, follows explicit graph edges (including conditional loops), executes actions, runs post-execution gates, logs transitions, and stops on failure.
- **Catalog and presentation (`src/workflow/catalog.ts`, `src/workflow/presentation.ts`)** list workflows with bold names and descriptions, and render their named steps and descriptions before execution.
- **Composition (`src/workflow/steps/`, `src/workflow/feature-workflow.ts`)** keeps step declarations separate from reusable checks (`src/workflow/checks/`) and state-changing actions (`src/workflow/actions/`). Git cleanliness and Beads availability are checks; issue creation, metadata recording, feature implementation, commit, and issue closure are actions.
- **Pi integration (`src/workflow/actions/implement-feature.ts`, `review-feature.ts`)** selects one configured model and reuses it in separate developer and reviewer sessions. Both sessions run with the target repository as their working directory.

The user request and target path are collected by the first two workflow actions and stored in mutable workflow options. Shared step-to-step facts (currently Beads availability and issue ID) go in per-run `WorkflowMetadata`. Checks receive a read-only metadata view and are expected not to mutate system state; actions receive one options object with the input fields and mutable metadata. Explicit edges ensure a consumer cannot run before its producer. Review approval routes to commit; requested changes route back to development. A failed switch skips its step, while a failed gate or action fails the workflow.

## Failure and recovery boundaries

A dirty checkout fails before issue creation, model selection, or AI edits. A pi or review failure prevents commit. A successful commit is followed by bead closure, so a close failure can leave a committed change with an open issue. Likewise, interruption after issue creation but before completion may leave an open issue. Check both Git status and Beads before rerunning; the factory does not automatically recover an interrupted run.

The workflow currently has no persistent run record, automatic project test command, or rollback after the agent edits files. A reviewer approval is not a substitute for project-specific tests or human review.
