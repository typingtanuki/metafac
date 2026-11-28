---

id: "organize-workflow-steps"
title: "Organize workflow steps by lifecycle category"
revision: 3
trailingNewlines: 0
description: "Historical record of step-catalog organization; the current Rust library exposes operations and caller-owned graphs."
quadrant: explanation
---

# Organize workflow steps by lifecycle category

> Historical record: this describes the former TypeScript lifecycle step catalog, which is not present in the Rust project. See the current [workflow reference](../reference/workflows.md) and [operation reference](../reference/steps.md).

**Status:** Complete (Beads: `factory-3km`).

## Goal

Make step declarations and documentation easier to find by arranging them around lifecycle categories such as signal, triage, code, validate, release, document, and monitor.

## Scope

Reorganize step modules and their reference documentation while preserving existing behavior and step identities unless a change is necessary. Update workflow imports, tests, and catalog references affected by the move.

## Outcome

Moved workflow step declarations into `signal`, `triage`, `code`, and `release` directories without changing step names or graph transitions. Updated imports, tests, workflow-authoring guidance, architecture explanation, and the step reference catalog.

## Acceptance criteria

- Steps are discoverable under clear lifecycle categories. **Complete.**
- Registered workflows retain behavior and valid transitions. **Complete.**
- Tests and reference documentation match the new organization. **Complete.**
