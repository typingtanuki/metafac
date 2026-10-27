# Read bounded GitHub context

Use `createGitHubContextClient` from `metafac/integrations/github-context` for read-only issue, pull-request, review-comment, and failed Actions-run evidence. It uses the authenticated `gh` CLI in `repositoryPath`, resolves that checkout's `owner/name`, and sends every API request to that explicit repository. The result contains the resolved repository identity; pull-request operations reject a base repository that differs from the selected checkout.

```ts
import { createGitHubContextClient } from "metafac/integrations/github-context";

const github = createGitHubContextClient();
const pullRequest = await github.readPullRequest({
  repositoryPath: "/workspace/service",
  pullRequestNumber: 42,
});
const comments = await github.readReviewComments({
  repositoryPath: "/workspace/service",
  pullRequestNumber: 42,
  expectedHeadSha: pullRequest.headSha,
});
const failedRun = await github.readFailedActionsRun({
  repositoryPath: "/workspace/service",
  runId: 123456,
  expectedHeadSha: pullRequest.headSha,
});
```

`readIssue` returns issue metadata and marks whether the numbered issue is also a pull request. `readPullRequest` returns base/head repository, branch, and full SHA details. Review comments require `expectedHeadSha`; the utility checks the PR head before and after fetching comments and rejects a stale revision. Each comment carries its own commit SHA because a thread can refer to an earlier commit.

`readFailedActionsRun` requires the expected full SHA and rejects a run from another repository or revision. It returns failed job/step summaries (at most 20 jobs and 20 source steps per job, with explicit truncation flags) plus a bounded tail of `gh run view --log-failed` output; it does not expose complete logs. Bodies are limited to 4,000 characters, labels to 20, review comments to 50 by default (at most 100, with each body limited to 2,000 characters), job/step names to 200 characters, and log summaries to 8,000 characters. Result flags identify clipped bodies, labels, names, comment lists, job lists, steps, or logs. Operations have a 30-second default timeout and accept `timeoutMs` from 1,000 through 300,000.

These are network reads, not authorization grants. The caller remains responsible for repository access and whether issue text, comments, or logs may be supplied to a model. The client is injectable with a `GitHubContextRuntime` for deterministic tests; see [`test/github-context.test.ts`](../../test/github-context.test.ts).
