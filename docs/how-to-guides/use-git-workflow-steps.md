# Use Git workflow steps

**Use this guide when:** calling Git branch/merge/push utilities directly or composing them into a workflow.

## Choose the operation

`createGitWorkflowOperations()` provides directly callable `changeBranch`, `createBranch`, `mergeBaseBranch`, and `push` functions. Use these without a workflow runner when one operation is sufficient. Workflow adapters are declared in `metafac/workflow/steps/release/git-workflow`.

- `createGitBranchStep` creates a branch.
- `changeGitBranchStep` switches to a branch.
- `mergeGitBaseBranchStep` merges a base branch into the current branch.
- `pushGitBranchStep` pushes the current `HEAD` to a named remote branch.

Pass `repositoryPath` and the relevant `branch`, `baseBranch`, or `remote` option. Branch creation/switching and merging mutate local Git state; authorize the exact repository and refs before invoking them. Keep push as a separate, clearly visible step so a workflow cannot publish code implicitly.

`prepareBackport` and `prepareBackportStep` create a new local branch from an explicit target branch, then cherry-pick one exact full source commit SHA. Use a distinct backport branch per release target. The result binds source SHA, target branch, created branch, and (on success) result SHA; a conflict returns `status: "conflict"` and leaves Git's conflict state in place for review. It does not resolve or abort conflicts, push, open PRs, or merge. The caller must handle the conflict state before reusing the worktree and separately authorize any remote PR operation.

## Safety rules

Branch names are validated, commands use argument arrays, and operations have a 30-second default timeout (maximum five minutes). Branch switching and merging rely on Git's normal refusal to overwrite conflicting local changes; this is not a clean-tree gate or a substitute for caller authorization. Push is non-force, but still changes the named remote branch; inspect and authorize the target remote before enabling it.

Do not add a push step unless the workflow's purpose and caller authorization cover the exact remote/branch mutation. Test operations with a temporary Git repository; see [`test/git-workflow.test.ts`](../../test/git-workflow.test.ts).
