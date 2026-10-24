# Run a feature workflow

**Use this guide when:** operating the interactive factory to implement a user request in a target repository. The CLI takes inputs through prompts, not positional arguments.

## Operator procedure

1. From the factory checkout, run `pnpm start`.
2. Choose a workflow and read its name and description.
3. Review the step graph. Continue to run it or go back and choose another workflow.
4. For **Implement feature**, enter the user's feature request and target repository path.
5. Select developer and reviewer models separately. **Review closed feature bead** asks for one reviewer model.
6. Let the feature workflow implement the change, complete both reviews, then run detected compiler, linter, and unit-test checks. Review feedback or bounded check-output excerpts are sent back to development. Check output is treated as untrusted data; common credential patterns are redacted. Five rejected reviews or five failed validation attempts stop the workflow before another retry.
7. After the workflow reports success, inspect the commit and run any additional project-specific checks that were not detected.

## Agent procedure

When running the factory for a user:

1. Start it with `pnpm start` from the factory root. Choose the requested workflow, inspect its description and graph, and continue only when it matches the task.
2. Use the user's exact feature request and repository path. Do not silently substitute either.
3. Select the requested model for each role. Let the workflow own its implementation and review cycle; do not edit the target repository separately while it is running.
4. Do not bypass the clean-tree gate or claim that a review or check passed unless the workflow reports it.
5. On success, report the commit subject and task-tracker result. Detected project checks run before commit; note any additional checks that were not run.
6. On failure or interruption, report the failed step. Inspect `pnpm start -- history`, then verify any recorded commit and issue with `git show <commit>` and `bd show <id>` in the target repository before retrying.

## Safety and recovery

Cancel an Inquirer prompt with Ctrl+C. Avoid killing the process during a commit. Do not overwrite, reset, or clean user changes. A matching open feature issue is reused; a matching closed issue stops for inspection. Do not automatically rerun an interrupted workflow until you have checked the target repository, run history, and Beads state. History suggests manual recovery but never changes Beads state itself.

## Expected outcomes

- **Dirty repository:** stops before implementation.
- **No configured pi models:** model selection fails; configure credentials and retry.
- **A review requests changes:** its scoped feedback returns to development; the workflow stops on the fifth rejected review.
- **Project checks fail:** a bounded output excerpt is included in retry feedback; after five failed validation attempts, the workflow stops before committing.
- **No supported project checks are detected:** validation is skipped. Add or run other required checks yourself.
- **No task tracker is configured:** task creation and closure are skipped. Beads is detected locally; GitHub Projects or Jira can be configured in `.software-factory.json` as described in [task-tracker steps](use-task-tracker-steps.md).
- **Commit succeeds:** the feature is committed with a generated `feat:` subject; a recorded task is then closed through its selected tracker.
