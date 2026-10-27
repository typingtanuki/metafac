# Feature workflows

The six registered implementation workflows share one graph defined in `src/workflow/technology-workflows.ts`: prompt for feature and repository, detect Beads and task tracker, require a clean checkout, select independent developer and reviewer models, create task, develop, review and update project documentation against the implemented project, run code-quality and request-compliance reviews, run the explicit technology checks, commit, and close task. Reviewer-model selection precedes documentation and review actions; each model-backed step must follow the selector for its role. Review rejection routes back to development; both approvals must cover the same source. Five failed review attempts stop the workflow.

## Requirements and inputs

The CLI prompts for feature request, repository path, developer model, and reviewer model. Requires Git, Node/pnpm to run the factory, pi credentials for selected models, and tooling/scripts needed for the selected build and test commands. Beads and task tracking are optional; configured tracker credentials are required if used. The repository must be clean before implementation.

## Variants

- [Java Gradle](java-gradle.md): Gradle `build` and `test`.
- [pnpm](pnpm.md): pnpm build and test scripts.
- [npm](npm.md): npm build and test scripts.
- [Jest](jest.md): offline npm-exec Jest suite.
- [Kotlin Gradle](kotlin-gradle.md): Gradle `build` and `test`.
- [KMP Gradle](kmp-gradle.md): Gradle `build` and `allTests`.

Build/test failure blocks commit. The workflow does not infer toolchains or skip missing required commands.

After technology validation, every workflow runs the optional [Lighthouse audit](../steps/lighthouse-audit.md). It skips when no Lighthouse configuration exists; configured audits require an already-running application URL and a locally installed Lighthouse CLI. Audit scores and failed audit titles are reported before commit.
