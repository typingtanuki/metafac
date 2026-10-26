# Run a feature workflow

**Use this guide when:** operating the interactive factory to implement a user request in a target repository. The CLI takes inputs through prompts, not positional arguments.

## Operator procedure

1. From the factory checkout, run `pnpm start`.
2. Choose a workflow and read its name and description.
3. Review the step graph. Continue to run it or go back and choose another workflow.
4. For **Implement feature**, enter the user's feature request and target repository path.
5. Select developer and reviewer models separately. **Review closed feature bead** asks for one reviewer model.
6. Let the workflow implement the change and complete both review passes. Review feedback returns to development; five rejected reviews stop the workflow before another retry.
7. Once both reviews approve the same source tree, the selected technology workflow runs its explicit build/test commands. A failed command stops the workflow before commit; inspect the diagnostic and rerun after resolving the cause.
8. After the workflow reports success, inspect the commit and run any additional project-specific checks not included by that workflow.

## Agent procedure

When running the factory for a user:

1. Start it with `pnpm start` from the factory root. Choose the requested workflow, inspect its description and graph, and continue only when it matches the task.
2. Use the user's exact feature request and repository path. Do not silently substitute either.
3. Select the requested model for each role. Let the workflow own its implementation and review cycle; do not edit the target repository separately while it is running.
4. Do not bypass the clean-tree gate or claim that a review or check passed unless the workflow reports it.
5. On success, report the commit subject and task-tracker result. The workflow's explicit technology commands run before commit; note any additional checks that were not run.
6. On failure or interruption, report the failed step. Inspect `pnpm start -- history`, then verify any recorded commit and issue with `git show <commit>` and `bd show <id>` in the target repository before retrying.

## Safety and recovery

Cancel an Inquirer prompt with Ctrl+C. Avoid killing the process during a commit. Do not overwrite, reset, or clean user changes. A matching open feature issue is reused; a matching closed issue stops for inspection. Do not automatically rerun an interrupted workflow until you have checked the target repository, run history, and Beads state. History suggests manual recovery but never changes Beads state itself.

## Expected outcomes

- **Dirty repository:** stops before implementation.
- **No configured pi models:** model selection fails; configure credentials and retry.
- **A review requests changes:** its scoped feedback returns to development; the workflow stops on the fifth rejected review.
- **A required technology command is unavailable or fails:** the workflow stops before commit and reports a bounded diagnostic. Resolve the cause and start a new run; command failures are not automatically retried.
- **No task tracker is configured:** task creation and closure are skipped. Beads is detected locally; GitHub Projects or Jira can be configured in `.software-factory.json` as described in [task-tracker steps](use-task-tracker-steps.md).
- **Commit succeeds:** the feature is committed with a generated `feat:` subject; a recorded task is then closed through its selected tracker.
