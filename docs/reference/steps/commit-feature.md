# Commit feature

## Behavior

Stages target changes and creates a Conventional Commit, including task ID when available. By default `commitReviewedChanges` runs `git add -A`, so the commit includes every non-ignored Git-addable change in the target repository, not only files produced by the workflow. Set `FactoryOptions.commitPaths` to repository-relative file or directory scopes to constrain this; unrelated pre-staged files cause the scoped commit to fail.

## Requirements and parameters

Requires Git identity and a source fingerprint identical to the version reviewed and validated by both review steps and project checks. Mutates local Git history. The commit step does not obtain human authorization; the caller must authorize the commit and its full staging scope (or supply `commitPaths`). In the feature sample, the earlier clean-repository step rejects any staged, unstaged, or untracked changes before implementation; this gate does not replace commit scope review.

Implementation: `src/workflow/steps/release/commit.ts`. This reusable component may be composed into a caller-owned workflow; see the [workflow samples](../index.md).
