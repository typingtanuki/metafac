# Use pull-request workflow steps

**Use this guide when:** calling GitHub or GitLab pull-request operations directly or composing them into workflow steps.

## Direct operation and workflow adapters

`runPullRequestOperation(operation, options, runtime?)` directly performs `create`, `read`, `checks`, or `merge`. Workflow steps are in `metafac/workflow/steps/release/pull-requests`; the check adapter requires successful checks for the exact current head before merge, and the merge operation verifies live status again and passes the verified SHA to GitHub.

Use `createPullRequestStep`, `readPullRequestStep`, `checkPullRequestStatusStep`, and `mergePullRequestStep`. Put the check-status step before merge: GitHub queries check runs and commit statuses; GitLab reads merge-request pipelines. Results are bound to the observed head SHA, and the merge step gate refuses missing, pending, failed, or stale results. The merge action is supported only for GitHub and rechecks live status before passing the verified SHA to GitHub.

- **Create:** provide `title`; `body`, `base`, and `head` are optional.
- **Read or merge:** provide `pullRequestId`.
- **Check and merge:** include `checkPullRequestStatusStep` before `mergePullRequestStep`. No reported checks is pending; every reported check must succeed. Keep merge as a separate explicit step; it defaults to squash, and workflows may choose merge or rebase.

## Before enabling remote changes

GitHub supports create/read/checks/merge through the authenticated `gh` CLI. GitLab supports read/checks through authenticated `glab api`, using a required `repositoryId` (project path or numeric ID); it filters pipelines to the observed head SHA and returns pending if no matching pipeline exists. GitLab create and merge are explicitly unsupported by this adapter and fail before mutation. GitHub remains the default provider. `repositoryId` is unnecessary for GitHub.

Use argument-safe commands and fake the CLI in tests. Caller authorization must cover the target GitHub repository for PR creation or the exact PR/head for merge; a successful check-status gate is not authorization. Do not add merge automatically to workflows that only promise local verification. See [`test/pull-requests.test.ts`](../../test/pull-requests.test.ts).

## Recovering uncertain mutations

Creation and merge errors after mutation dispatch throw `PullRequestMutationError` with `operation`, `outcome`, and (when known) `resourceReference`. A definite `failed` launch means `gh` could not start; fix the local executable/permission issue before a new attempt. An `unknown` result means GitHub may have applied the request; inspect PR state before retrying. For create, check repository PRs and the intended head. For merge, check the exact PR and head. A successful merge is returned only after a read confirms `MERGED`; a non-merged or unavailable read remains unknown. Neither operation automatically retries.
