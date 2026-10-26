# Update documentation

## Behavior

Uses the selected reviewer model via the Pi SDK to inspect working-tree changes and existing documentation, then apply any required documentation changes. It does not modify code. Documentation guidance comes from `docs/rules.md` when present; otherwise, bundled Diátaxis-based rules apply. Runs after feature development and before code-quality review; development retries pass through this step again.

## Requirements and parameters

Requires a target repository path and selected reviewer model. The workflow must select the reviewer model after prerequisite gates and before this step on every reachable path; developer-model selection does not satisfy this requirement. The Pi session runs in the target repository and may edit its files.

Implementation: `src/workflow/steps/code/update-documentation.ts`. Included in the [feature workflows](../workflows/feature-workflows.md).
