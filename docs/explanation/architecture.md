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

- **Workflow adapters (`src/workflow/actions/`, `src/workflow/checks/`, `src/workflow/steps/`)** translate caller inputs and results into workflow context. Actions and Checks declare Zod input/context schemas, stable IDs, self-describing metadata, and `run`/`evaluate` operations. The workflow runner projects and validates declared workflow-input and metadata properties before invocation; Actions write metadata only through runtime context.
- **Workflow graph contracts (`src/workflow/types.ts`, `src/workflow/runner.ts`)** provide graph validation, per-run context, and bounded transitions. `Step<T>` remains an orchestration node with `name`, `description`, Action/Check references, and transitions; it is not a schema-bearing executable declaration or plugin composite.
- **Documentation samples (`docs/reference/workflows/`)** show feature implementation and closed-bead review compositions. They are not imported by production code and are not automatically selected or executed.
- **Package exports** expose modules through `metafac/integrations/*` and `metafac/workflow/*`. There is no package root CLI or implicit workflow registration.

An LLM decides whether a direct utility call or a graph best fits the requested work. Integration operations stay usable without a runner; a caller may expose them through its own CLI or other interface. Workflow context is local to a run; metadata producers must precede their consumers. Conditional transitions use pure checks and named edges. Graph cycles require a finite execution bound.

## Failure and safety boundaries

Each integration validates its own input boundary, limits child-process or HTTP execution where applicable, and reports errors through its typed result or exception contract. Callers remain responsible for choosing authorized operations, reviewing destructive actions, and supplying operator-controlled credentials. Repository-controlled configuration must not broaden credential destinations.

Workflow execution does not provide automatic resume, retry, or rollback. A bounded graph cycle is caller-defined control flow and can repeat a mutation; it does not make that mutation idempotent. If a caller composes mutations across multiple utilities, it must define the failure and recovery behavior for that specific task, including uncertain external success and checkpoint failure. Tests should use injected runtimes and temporary repositories rather than live credentials or provider state.
