---
name: metafac
description: Use metafac to inspect workflow-building tools and create repository-specific TypeScript workflows from natural-language requirements.
---

# Metafac

When asked to create or change a workflow, run `metafac prime` and use its output as the source of truth for the workflows, steps, utilities, and import paths available in this installation. Inspect the closest existing workflow/example before composing code. Prefer reusing exported steps and actions over copying their implementation.

Keep generated workflow code in the user's repository, follow its TypeScript and documentation conventions, and validate the result with its available typecheck/build/test commands. Do not modify the metafac installation or register user workflows in metafac's built-in catalog unless explicitly requested.
