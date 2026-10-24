# Use Git workflow steps

**Use this guide when:** composing explicit branch, merge, or push operations in a workflow.

## Choose the operation

- `createGitBranchStep` creates a branch.
- `changeGitBranchStep` switches to a branch.
- `mergeGitBaseBranchStep` merges a base branch into the current branch.
- `pushGitBranchStep` pushes the current `HEAD` to a named remote branch.

Pass `repositoryPath` and the relevant `branch`, `baseBranch`, or `remote` option. Keep push as a separate, clearly visible step so a workflow cannot publish code implicitly.

## Safety rules

Branch names are validated, commands use argument arrays, and operations have a 30-second default timeout (maximum five minutes). Branch switching and merging rely on Git's normal refusal to overwrite conflicting local changes. Push is non-force; inspect the repository and target remote before enabling it.

Do not add a push step unless the workflow's purpose and user approval authorize a remote mutation. Test operations with a temporary Git repository; see [`test/git-workflow.test.ts`](../../test/git-workflow.test.ts).
