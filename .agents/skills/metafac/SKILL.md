---
name: metafac
description: Use Metafac's typed repository, Git, diagnostics, validation, security, and workflow utilities from an LLM coding agent.
---

# Metafac utilities

Metafac is a TypeScript utility library, not a CLI or workflow orchestrator. There is no built-in workflow catalog. Import only the focused APIs needed for the current task from `metafac/integrations/*` or `metafac/workflow/*`.

Before use, inspect the exported symbols and types for the selected module. Prefer one bounded utility call over composing a workflow when a direct integration suffices. Follow its documented input, side-effect, credential, timeout, and result contracts.

For task-oriented API selection, read the [capability index](../../../docs/reference/capabilities.md); for exact schemas and boundaries, read the [library API](../../../docs/reference/library-api.md). `agentToolContracts` covers selected operations only; it is not a complete registry or dispatcher, and a host must wire tools and enforce authorization.

For work requiring explicit sequencing, compose a caller-owned `Workflow` from reusable steps/actions/checks and run it with `runWorkflow`. Use the [workflow samples](../../../docs/reference/workflows/) as examples, not defaults. Keep composition code in the caller's project; never add a task-specific workflow to Metafac's production source.

Do not look for or invoke `metafac init`, `prime`, `check`, `run`, or other CLI commands. The package exports library subpaths only. A `metafac` executable in the environment may be an older global installation; do not treat its `prime` output as current package guidance.
