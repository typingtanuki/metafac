---
name: diataxis-documentation
description: Create or maintain project documentation with evidence-backed Diátaxis structure and the repository's documentation-authoring workflow.
license: MIT
---

# Project documentation

Use the repository's instructions and documentation tooling first. Inventory the existing README, documentation, public entry points, and relevant implementation before adding or changing claims. Distinguish verified behavior from inference; omit unsupported claims rather than filling gaps.

## Choose the right form

- **Tutorials** teach a newcomer through a complete learning path.
- **How-tos** give actionable steps for a specific task, including prerequisites, verification, and recovery when consequential.
- **References** state precise API, CLI, configuration, and compatibility contracts.
- **Explanations** describe purpose, observable behavior, design, lifecycle, boundaries, and trade-offs.
- Keep investigations, historical reviews, and decision records outside the categories when the repository's documentation system requires that distinction.

Use only the categories that materially help the audience. Do not require a roadmap, release notes, ADR register, feature inventory, architecture diagram, or other artifact for every project. If one already exists and remains useful, keep it accurate and preserve its history. Track actionable tasks in the project's task system, not in documentation TODO lists.

## Source Wiki repositories

When repository instructions use Source Wiki, it is the authoring source for rendered pages under `docs/`:

1. Run `source-wiki prime`; use `source-wiki list` and `source-wiki read <id>` to inspect current pages and revisions.
2. Create or update pages with `source-wiki add` / `source-wiki update-page`, and sections with their corresponding section commands. Include a concise, non-empty page description and use the current revision as the concurrency token.
3. Use lowercase, hyphenated page IDs. The standard rendered quadrants are `docs/tutorials/`, `docs/how-tos/`, `docs/reference/`, and `docs/explanations/`.
4. Run `source-wiki generate`, then prime again and inspect the rendered result.

Never directly create, edit, rename, or delete generated Markdown or its frontmatter. Use `source-wiki update --legacy --dry-run` before a legacy import; apply it only when migration is explicitly authorized. Do not use import as the normal editing path. Edit standalone files outside the wiki only through the repository's normal authoring process.

## Write for safe use

Explain the purpose and observable behavior first. Cover relevant inputs, outputs, defaults, side effects, invariants, failures, recovery, security, compatibility, and operational trade-offs in proportion to the feature's risk and complexity. Use examples and source links to support the explanation, not replace it.

Check commands and code against the current CLI, exports, manifests, and CI configuration. Explain when a commonly expected capability is absent if that absence would otherwise be ambiguous. Preserve chronology in existing release history; do not infer tags or release boundaries.

Use relative links where appropriate and verify them after moving or generating pages. Add diagrams only when they materially clarify verified relationships or flow; adapt or omit illustrative examples rather than treating them as required templates.

## Before finishing

Regenerate managed documentation, inspect the rendered output and changed links, then run the narrowest documentation or behavior check that exercises the change. Do not claim that a link check validates an example or that a deterministic fixture proves model behavior.
