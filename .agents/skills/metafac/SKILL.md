---
name: metafac
description: Use metafac to inspect workflow-building tools and create repository-specific TypeScript workflows from natural-language requirements.
---

# Metafac

When asked to create or change a workflow, run `metafac prime` and use its output as the source of truth for the workflows, steps, utilities, and import paths available in this installation. Inspect the closest existing workflow/example before composing code. Prefer reusing exported steps and actions over copying their implementation. For every model-consuming action, verify that every path reaches the selector for the exact model role it reads before the action; role selections are independent. Select models after prerequisite gates and before the first consumer. Documentation updates and reviews require reviewer-model selection.

Keep generated workflow code in the user's repository, follow its TypeScript and documentation conventions, and validate the result with its available typecheck/build/test commands. Every generated workflow file should be directly executable without a separate launcher: export `workflow`, guard an entry-point call to `runWorkflow(workflow, { repositoryPath: process.cwd() })` using `import.meta.url` and `process.argv[1]`, and keep imports side-effect-free so `metafac check` can load it safely. Direct invocation can be `pnpm exec tsx <workflow.ts>`; `metafac run <workflow.ts>` is optional, not required. Do not modify the metafac installation or register user workflows in metafac's built-in catalog unless explicitly requested.
