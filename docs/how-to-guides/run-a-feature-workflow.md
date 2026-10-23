# Run a feature workflow

Use this guide as an operator runbook or as an agent procedure. The CLI prompts interactively; it does not take the feature or repository as positional arguments.

## Human procedure

1. Make sure the target repository is the intended one and its Git working tree is clean. The factory will stop if it is not.
2. From the factory checkout, run `pnpm start`.
3. Enter a clear feature request and the path to the target repository.
4. Select a model from the available pi model list.
5. Follow the workflow output. The implementation is reviewed, and reviewer feedback is sent back to the developer for up to five retries.
6. After review approval, inspect the commit in the target repository and run any project-specific checks yourself; the factory does not run them.

Cancel an Inquirer question with Ctrl+C. Avoid killing the process during a commit. If the process exits after creating a Beads issue but before closing it, the issue can remain open; check the issue in that repository before retrying.

## Agent procedure

When operating this factory on behalf of a user:

1. Confirm the user-provided feature request and repository path are the intended inputs. Do not silently substitute either.
2. Start the CLI with `pnpm start` from the factory root and answer its prompts with those exact inputs.
3. Select an available model. Let the workflow make the requested changes in the target repository; do not make separate edits while the run is in progress.
4. Let the clean-tree gate, implementation, and review loop run. Do not bypass the gate or claim review passed unless the workflow reports approval.
5. If the workflow commits, report the commit subject and whether Beads was used. Remind the user that automated project checks are not run.
6. If it fails or is interrupted, report the failing step. If an issue may have been created, inspect Beads in the target repository so an open issue is not mistaken for a completed feature.

Do not automatically retry a failed workflow without checking repository status and any open Beads issue first. Do not overwrite, reset, or clean user changes.

## Expected outcomes

- **Dirty repository:** workflow stops before implementation.
- **No configured pi models:** model selection fails; configure credentials and retry.
- **Reviewer requests changes:** its actionable feedback and previous feedback history are sent to the next implementation attempt. The loop stops after five retries if it does not converge.
- **Commit succeeds:** changes are committed with a generated `feat:` subject; when Beads is enabled, the Beads issue ID is included and the issue is closed afterward.
- **Beads is not enabled:** the workflow skips issue creation and closure and commits without a Beads ID.
