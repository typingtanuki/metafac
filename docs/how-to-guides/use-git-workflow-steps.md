# Use Git workflow steps

Use `createGitBranchStep`, `changeGitBranchStep`, `mergeGitBaseBranchStep`, and `pushGitBranchStep` to express repository operations without embedding shell strings in workflows. Supply `repositoryPath` and operation-specific `branch`, `baseBranch`, or `remote` options.

All branch names are validated by Git before mutation. Calls use argument arrays and have a 30-second default timeout (maximum five minutes). Branch switching and merging rely on Git's normal refusal to overwrite conflicting local changes. Push is an explicit, separate step; it pushes the current `HEAD` to the named remote branch and never force-pushes. Validate the target remote and inspect the repository before adding push steps to automated workflows.
