# Run a feature workflow

Use this guide as an operator runbook or as an agent procedure. The CLI prompts interactively; it does not take the feature or repository as positional arguments.

## Human procedure

1. From the factory checkout, run `pnpm start`.
2. Choose a workflow from the list. Read its name and description.
3. Review the displayed step graph. Continue to run it or go back to choose another workflow.
4. Provide workflow inputs when its input steps prompt you. For **Implement feature**, enter the feature request and target repository path.
5. For **Implement feature**, select the developer model and reviewer model separately; the workflow remembers each by role. **Review closed feature bead** asks for one reviewer model.
6. Follow the workflow output. The implementation first receives a code-quality and standards review, then a separate request-compliance review. Feedback from either review is sent back to development; after approval, detected compiler, lint, and unit-test checks run. A failing check sends a bounded output excerpt with common credentials redacted back to development as untrusted diagnostic data, with five validation failures allowed before the workflow stops.
7. After both reviews approve, inspect the commit in the target repository and run any project-specific checks yourself; the factory does not run them.

Cancel an Inquirer question with Ctrl+C. Avoid killing the process during a commit. If a run fails or is interrupted, inspect `pnpm start -- history` for its Bead and commit references, then verify them with `bd show <id>` and `git show <commit>`. History suggests manual recovery commands but never changes Beads state. An exact feature prompt reuses its matching open issue; do not rerun until you have checked the repository and issue.

## Agent procedure

When operating this factory on behalf of a user:

1. Start the CLI with `pnpm start` from the factory root.
2. Choose the intended workflow, read its description and displayed steps, then choose Continue. Go back if the user should select another workflow.
3. When workflow input steps prompt, use the user's exact feature request and repository path; do not silently substitute either.
4. Select the requested model for each role. Let the workflow make the requested changes in the target repository; do not make separate edits while the run is in progress.
5. Let the clean-tree gate, implementation, and review loop run. Do not bypass the gate or claim review passed unless the workflow reports approval.
6. If the workflow commits, report the commit subject and whether Beads was used. Remind the user that automated project checks are not run.
7. If it fails or is interrupted, report the failing step. Inspect `pnpm start -- history`, then verify any recorded commit and issue with `git show <commit>` and `bd show <id>` in the target repository before taking action.

Do not automatically retry a failed workflow without checking repository status and Beads first. A matching open feature issue is reused; a matching closed issue stops creation for inspection. Do not overwrite, reset, or clean user changes.

## Expected outcomes

- **Dirty repository:** workflow stops before implementation.
- **No configured pi models:** model selection fails; configure credentials and retry.
- **Either review requests changes:** its scoped actionable feedback and previous feedback history are sent to development. The workflow stops on the fifth rejected review, before a sixth retry cycle.
- **Commit succeeds:** changes are committed with a generated `feat:` subject; when Beads is enabled, the Beads issue ID is included and the issue is closed afterward.
- **No task tracker is configured:** the workflow skips task creation and closure. Beads is auto-detected; GitHub Projects or Jira can be selected in `.software-factory.json` as documented in [task-tracker steps](use-task-tracker-steps.md).
- **Project checks fail:** the check summary is added to the next implementation prompt; after five failed validation attempts the workflow stops before committing.
