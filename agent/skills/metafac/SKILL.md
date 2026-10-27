---
name: metafac
description: Use Metafac's typed repository, Git, diagnostics, validation, security, and workflow utilities from an LLM coding agent.
---

# Metafac utilities

Metafac provides a TypeScript utility library and a CLI for managing trusted project-local plugins. There is no built-in workflow catalog. Import focused APIs from `metafac/integrations/*` or `metafac/workflow/*`; use the CLI commands below for plugin lifecycle only.

Before use, inspect the exported symbols and types for the selected module. Prefer one bounded utility call over composing a workflow when a direct integration suffices. Follow its documented input, side-effect, credential, timeout, and result contracts.

For task-oriented API selection, read the [capability index](../../../docs/reference/capabilities.md); for exact schemas and boundaries, read the [library API](../../../docs/reference/library-api.md). `agentToolContracts` covers selected operations only; it is not a complete registry or dispatcher, and a host must wire tools and enforce authorization.

For work requiring explicit sequencing, compose a caller-owned `Workflow` from reusable steps/actions/checks and run it with `runWorkflow`. Use the [workflow samples](../../../docs/reference/workflows/) as examples, not defaults. Keep composition code in the caller's project; never add a task-specific workflow to Metafac's production source.

Use `metafac install <canonical-package-name>`, `metafac list`, `metafac update --plugins`, and `metafac remove <canonical-package-name>` to manage project-local plugins. Install and update require explicit user trust; `--trust` is only for authorized non-interactive use. `metafac prime` is not available yet; until its generated context ships, inspect installed plugins with `metafac list` and their package documentation.
