# Use pull-request workflow steps

**Use this guide when:** calling GitHub pull-request operations directly or composing them into workflow steps.

## Direct operation and workflow adapters

`runPullRequestOperation(operation, options, runtime?)` directly performs `create`, `read`, `checks`, or `merge`. Workflow steps are in `metafac/workflow/steps/release/pull-requests`; the check adapter requires successful checks for the exact current head before merge, and the merge operation verifies live status again and passes the verified SHA to GitHub.

Use `createPullRequestStep`, `readPullRequestStep`, `checkPullRequestStatusStep`, and `mergePullRequestStep`. Put the check-status step before merge: it queries GitHub check runs and commit statuses for the PR head SHA, and the merge step's gate refuses missing, pending, failed, or stale results. The merge action checks live status again and passes the verified SHA to GitHub, so a head update between the check and merge is rejected. The adapter uses the installed `gh` CLI in the supplied `repositoryPath`; it reuses existing authentication and does not write tokens to run history.

- **Create:** provide `title`; `body`, `base`, and `head` are optional.
- **Read or merge:** provide `pullRequestId`.
- **Check and merge:** include `checkPullRequestStatusStep` before `mergePullRequestStep`. No reported checks is pending; every reported check must succeed. Keep merge as a separate explicit step; it defaults to squash, and workflows may choose merge or rebase.

## Before enabling remote changes

The only supported `PullRequestProvider` is `github`; provider selection accepts `github` in options or `.software-factory.json`, and GitHub is the default. GitLab, Bitbucket, and other PR providers are not implemented. `gh` must be installed and authenticated. The current create-response contract requires a `https://github.com/...` URL.

Use argument-safe commands and fake the CLI in tests. Caller authorization must cover the target GitHub repository for PR creation or the exact PR/head for merge; a successful check-status gate is not authorization. Do not add merge automatically to workflows that only promise local verification. See [`test/pull-requests.test.ts`](../../test/pull-requests.test.ts).

## Recovering uncertain mutations

Creation and merge errors after mutation dispatch throw `PullRequestMutationError` with `operation`, `outcome`, and (when known) `resourceReference`. A definite `failed` launch means `gh` could not start; fix the local executable/permission issue before a new attempt. An `unknown` result means GitHub may have applied the request; inspect PR state before retrying. For create, check repository PRs and the intended head. For merge, check the exact PR and head. A successful merge is returned only after a read confirms `MERGED`; a non-merged or unavailable read remains unknown. Neither operation automatically retries.
