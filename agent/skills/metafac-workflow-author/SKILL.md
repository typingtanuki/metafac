---
name: metafac-workflow-author
description: Compose caller-owned TypeScript workflow graphs from Metafac utilities when an LLM task needs explicit sequencing.
---

# Compose a caller-owned workflow

Use this skill only when the task benefits from sequencing multiple utilities. Metafac's CLI manages plugins and generates trusted plugin capability context; it does not select or execute a default workflow. Prefer a direct utility API when it fully serves the task.

## Before composing

1. Read the caller repository's instructions and requirements.
2. Inspect the relevant exports and declarations under `metafac/workflow/*` and `metafac/integrations/*`.
3. Read the [feature workflow](../../../docs/reference/workflows/feature-workflows.md) or [closed-bead review](../../../docs/reference/workflows/review-closed-bead.md) sample only when it matches the task.
4. Identify side effects, credentials, error handling, and which values must flow between operations.

## Compose locally

Place a caller-owned workflow under `.metafac/` (for example, `.metafac/pipeline.ts`) and export a typed `Workflow<Options>`. `metafac init` creates the directory and local package context but does not generate a workflow. Import the generic contract and runner:

```ts
import type { Workflow } from "metafac/workflow/types";
import { runWorkflow } from "metafac/workflow/runner";
```

Each workflow `Step` is a graph node; executable `Action`s and `Check`s use the same contract as plugin entries: stable `id`, Zod `inputSchema` and `contextSchema`, synchronous `describe()` metadata, and `run(input, context, runtime?)` or `evaluate(input, context)`. Input schemas describe workflow inputs; context schemas describe metadata values. Add concise `.describe()` text to each schema root and property, explaining accepted values, formats, units, and metadata sources; generated JSON Schema preserves these details for agent-facing context. Actions update workflow metadata through `runtime.workflowContext`; checks are pure. A conditional edge uses `{ check, onPass, onFailure }`. Every target must exist, metadata consumers must follow producers, and retry cycles must be bounded.

Do not copy Metafac integration code into the workflow. Import its exported utility instead. Keep top-level workflow module initialization free of side effects; execute only when the caller explicitly chooses to run the graph.

## Keep steps, checks, and tool APIs independently usable

When adding a step or check, put its behavior in an exported operation with explicit serializable inputs and a stable structured result. Keep the workflow graph node as composition and context/runtime access in the thin executable adapter. A small CLI wrapper must be able to call the same operation directly; the wrapper owns formatting and process exit codes. Checks must expose a pure evaluator that can run without workflow orchestration, prompts, or I/O; declare required metadata values in its context schema.

For command-backed tools, fix the executable, arguments, configuration source, timeout, and failure interpretation to match the repository's supported workflow; avoid exposing arbitrary switches that can produce contradictory results. Keep agent-visible output concise and retain full logs for diagnosis when useful. Add a focused skill and a proper usage guide for each new agent-facing tool, then update `AGENTS.md` and relevant discovery context so agents use it instead of the usual native command for the covered task.

For LLM tool boundaries, publish input and result JSON Schemas with the TypeScript API, side-effect class, and credential requirements. Update `agentToolContracts` in `metafac/integrations/tool-contracts` for new agent-facing operations. Validate tool arguments before dispatch, but keep authorization in the host and repeat security-sensitive validation in the operation.

When a task needs API discovery, use the [capability index](../../../docs/reference/capabilities.md); for agent-facing schemas, consult the [library API](../../../docs/reference/library-api.md). The exported tool contracts cover selected operations only and are neither a complete tool registry nor a dispatcher; the host still wires each operation and enforces authorization.

## Validate

Run the caller repository's typecheck, tests, and build. Exercise the graph with isolated temporary repositories and injected commands/requests for external services. Review actions for destructive operations and confirm authorization before running them.

`metafac init` creates `.metafac/package.json`, installs the local Metafac development dependency there, installs the generic skills, and appends managed `AGENTS.md` guidance. It does not change root package files or create workflow configuration. There is no `metafac check` or `metafac run` workflow CLI. `pnpm --dir .metafac exec metafac prime` describes trusted compatible plugins; it does not execute plugin operations or caller-owned workflows. A globally installed command may be older; verify its version and commands. Do not register task-specific workflows in Metafac. Reusable workflows belong to the calling agent.
