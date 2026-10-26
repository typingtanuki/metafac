# Organize workflow steps by lifecycle category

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
