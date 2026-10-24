# Use pull-request workflow steps

Use `createPullRequestStep`, `readPullRequestStep`, and `mergePullRequestStep` to describe PR operations without embedding GitHub CLI commands in a workflow. The GitHub adapter uses the installed `gh` CLI and its existing authentication; no token is written to run history. It runs in the supplied `repositoryPath` and bounds each external command by `timeoutMs` (default 30 seconds, maximum five minutes).

`create` requires `title` and accepts `body`, `base`, and `head`. `read` and `merge` require `pullRequestId`. Merging is a separate explicit step and defaults to squash; workflows may select merge or rebase. Install and authenticate `gh` with the repository permissions required for the chosen operation. Provider can be set to `github` in `.software-factory.json` under `pullRequest.provider`; GitHub is the current default implementation.
