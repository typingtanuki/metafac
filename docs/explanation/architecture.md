# Architecture and design

Metafac is a TypeScript utility library for coding agents. An LLM selects focused integrations for the task; it may compose them into a caller-owned workflow when explicit sequencing, state, or transitions are useful. Metafac contains no CLI entrypoint, default workflow catalog, or built-in task-specific workflow.

## System context

```mermaid
flowchart LR
    Agent["LLM coding agent"] -->|selects subpath API| Metafac["Metafac utility package"]
    Metafac -->|bounded commands and file operations| Repository["Target repository"]
    Metafac -->|authorized API calls| Providers["Git / Beads / task trackers / other providers"]
    Agent -->|optional caller-owned Workflow| Runner["Generic workflow runner"]
    Runner -->|runs actions and checks| Metafac
```

## Responsibilities and data flow

- **Integrations (`src/integrations/`)** own the details of process execution, network requests, input validation, timeouts, and normalized results. Direct integration calls are the preferred path when one operation is sufficient.
- **Workflow contracts (`src/workflow/types.ts`, `src/workflow/runner.ts`)** provide generic graph validation, step execution, per-run context, and bounded transitions. They do not select tasks or workflows.
- **Reusable steps, actions, and checks (`src/workflow/steps/`, `src/workflow/actions/`, `src/workflow/checks/`)** adapt utility integrations for caller-owned graphs. Checks are read-only decisions; actions perform side effects and may update metadata.
- **Documentation samples (`docs/reference/workflows/`)** show feature implementation and closed-bead review compositions. They are not imported by production code and are not automatically selected or executed.
- **Package exports** expose modules through `metafac/integrations/*` and `metafac/workflow/*`. There is no package root CLI or implicit workflow registration.

An LLM decides whether a direct utility call or a graph best fits the requested work. Workflow context is local to a run; metadata producers must precede their consumers. Conditional transitions use pure checks and named edges. Graph cycles require a finite execution bound.

## Failure and safety boundaries

Each integration validates its own input boundary, limits child-process or HTTP execution where applicable, and reports errors through its typed result or exception contract. Callers remain responsible for choosing authorized operations, reviewing destructive actions, and supplying operator-controlled credentials. Repository-controlled configuration must not broaden credential destinations.

Workflow execution does not provide automatic resume or rollback. If a caller composes mutations across multiple utilities, it must define the failure and recovery behavior for that specific task. Tests should use injected runtimes and temporary repositories rather than live credentials or provider state.
