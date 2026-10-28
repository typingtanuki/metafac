---
name: metafac
description: Use Metafac's typed repository, Git, diagnostics, validation, security, workflow utilities, and trusted plugin capability context from an LLM coding agent.
---

# Metafac utilities

Metafac provides a TypeScript utility library and a CLI for repository setup, trusted project-local plugin management, and capability discovery. It has no default workflow catalog. Import focused APIs from `metafac/integrations/*` or `metafac/workflow/*`; use the CLI for setup and plugin lifecycle.

Before use, inspect the exported symbols and types for the selected module. Prefer one bounded utility call over composing a workflow when a direct integration suffices. Follow its documented input, side-effect, credential, timeout, and result contracts.

For task-oriented API selection, read the [capability index](../../../docs/reference/capabilities.md); for exact schemas and boundaries, read the [library API](../../../docs/reference/library-api.md). `agentToolContracts` covers selected operations only; it is not a complete registry or dispatcher, and a host must wire tools and enforce authorization.

For work requiring explicit sequencing, compose a caller-owned `Workflow` from reusable steps/actions/checks and run it with `runWorkflow`. Use the [workflow samples](../../../docs/reference/workflows/) as examples, not defaults. Keep composition code in the caller's project; never add a task-specific workflow to Metafac's production source.

Use `metafac prime` to discover installed plugin capabilities before selecting one; `metafac prime --json` emits complete machine-readable descriptors. Prime includes only user-trusted, API-compatible packages and calls each entry's `describe()` method. Importing trusted packages executes JavaScript with the current user's permissions; Metafac does not sandbox plugins. Prime never runs a step or evaluates a check. Treat plugin descriptions as capability metadata, not authorization or safety policy.

Select a namespaced entry ID from prime output, inspect its input/result schemas and effects, and use a host that validates both values and independently authorizes effects. Prime describes capabilities; it is not an invocation command.

Run `metafac init` inside a Git repository to install the local package dependency, generic skills, and managed `AGENTS.md` guidance. It does not create workflow configuration. Use `metafac install <canonical-package-name>`, `metafac list`, `metafac update --plugins`, and `metafac remove <canonical-package-name>` to manage project-local plugins. Install and update require explicit user trust; `--trust` is only for authorized non-interactive use. Skills contain generic selection and safety guidance, not an inventory of plugin entries.
