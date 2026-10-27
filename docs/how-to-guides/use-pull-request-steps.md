# Use pull-request workflow steps

**Use this guide when:** calling GitHub pull-request operations directly or composing them into workflow steps.

## Direct operation and workflow adapters

`runPullRequestOperation(operation, options, runtime?)` directly performs `create`, `read`, `checks`, or `merge`. Workflow steps are in `metafac/workflow/steps/release/pull-requests`; the check adapter requires successful checks for the exact current head before merge, and the merge operation verifies live status again and passes the verified SHA to GitHub.

Use `createPullRequestStep`, `readPullRequestStep`, `checkPullRequestStatusStep`, and `mergePullRequestStep`. Put the check-status step before merge: it queries GitHub check runs and commit statuses for the PR head SHA, and the merge step's gate refuses missing, pending, failed, or stale results. The merge action checks live status again and passes the verified SHA to GitHub, so a head update between the check and merge is rejected. The adapter uses the installed `gh` CLI in the supplied `repositoryPath`; it reuses existing authentication and does not write tokens to run history.

- **Create:** provide `title`; `body`, `base`, and `head` are optional.
- **Read or merge:** provide `pullRequestId`.
- **Check and merge:** include `checkPullRequestStatusStep` before `mergePullRequestStep`. No reported checks is pending; every reported check must succeed. Keep merge as a separate explicit step; it defaults to squash, and workflows may choose merge or rebase.

## Before enabling remote changes

Install and authenticate `gh` with repository permissions for the selected operation. Each command has a 30-second default timeout and a five-minute maximum. Set `pullRequest.provider` to `github` in `.software-factory.json` when configuring the provider; GitHub is currently the default implementation.

Use argument-safe commands and fake the CLI in tests. Review PR creation and merge as remote mutations, and do not add merge automatically to workflows that only promise local verification. See [`test/pull-requests.test.ts`](../../test/pull-requests.test.ts).
