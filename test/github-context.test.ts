import assert from "node:assert/strict";
import { test } from "node:test";
import { createGitHubContextClient, type GitHubContextRuntime } from "../src/integrations/github-context.js";

const REPOSITORY = "acme/service";
const HEAD_SHA = "a".repeat(40);
const OTHER_SHA = "b".repeat(40);
const BASE_SHA = "c".repeat(40);
const REPOSITORY_RESPONSE = JSON.stringify({ nameWithOwner: REPOSITORY });

function pullRequestResponse(headSha = HEAD_SHA, baseRepository = REPOSITORY): string {
  return JSON.stringify({
    number: 12,
    title: "Improve service",
    state: "open",
    body: "PR body",
    url: "https://github.com/acme/service/pull/12",
    author: "octocat",
    labels: ["bug"],
    head: { sha: headSha, ref: "feature", repository: "contributor/service" },
    base: { sha: BASE_SHA, ref: "main", repository: baseRepository },
  });
}
function issueResponse(body: string, labels: string[]): string {
  return JSON.stringify({ number: 7, title: "Investigate", state: "open", body, url: "https://github.com/acme/service/issues/7", author: "octocat", labels, isPullRequest: false });
}
function reviewCommentsResponse(): string {
  return JSON.stringify([
    { id: 10, author: "reviewer", path: "src/app.ts", body: "x".repeat(2_100), commitSha: HEAD_SHA, createdAt: "2026-10-27T10:00:00Z", updatedAt: "2026-10-27T10:01:00Z" },
    { id: 11, author: "author", path: "src/app.ts", body: "Reply", commitSha: OTHER_SHA, createdAt: "2026-10-27T10:02:00Z", updatedAt: "2026-10-27T10:03:00Z", in_reply_to_id: 10 },
  ]);
}

function actionsRuntime(runSha = HEAD_SHA, log = "failed step output", runRepository = REPOSITORY, requestedRunId = 42): GitHubContextRuntime {
  return { run: async (_file, args) => {
    if (args[0] === "repo") return REPOSITORY_RESPONSE;
    if (args[0] === "run") return log;
    if (args[0] !== "api") throw new Error(`Unexpected command ${args.join(" ")}`);
    if (args[1] === `repos/${REPOSITORY}/actions/runs/${requestedRunId}`) return JSON.stringify({
      id: 42, head_sha: runSha, workflow_name: "CI", event: "pull_request", conclusion: "failure",
      html_url: "https://github.com/acme/service/actions/runs/42", repository: runRepository,
    });
    if (args[1] === `repos/${REPOSITORY}/actions/runs/42/jobs?per_page=100`) return JSON.stringify({ total_count: 2, jobs: [
      { name: "J".repeat(200), nameTruncated: true, conclusion: "failure", stepsTruncated: true, steps: [{ name: "Install", nameTruncated: false, conclusion: "success" }, { name: "ESLint", nameTruncated: false, conclusion: "failure" }] },
      { name: "tests", nameTruncated: false, conclusion: "success", stepsTruncated: false, steps: [{ name: "Tests", nameTruncated: false, conclusion: "success" }] },
    ] });
    throw new Error(`Unexpected API request ${args[1]}`);
  } };
}

test("issue context is repository-scoped and bounds bodies and label lists", async () => {
  const calls: { args: string[]; cwd: string }[] = [];
  const client = createGitHubContextClient({ run: async (_file, args, cwd) => {
    calls.push({ args, cwd });
    if (args[0] === "repo") return REPOSITORY_RESPONSE;
    return issueResponse("body".repeat(1_100), Array.from({ length: 25 }, (_, index) => `label-${index}`));
  } });

  const issue = await client.readIssue({ repositoryPath: "/checkout", issueNumber: 7 });

  assert.equal(issue.repository, REPOSITORY);
  assert.equal(issue.number, 7);
  assert.equal(issue.body.length, 4_000);
  assert.equal(issue.bodyTruncated, true);
  assert.equal(issue.labels.length, 20);
  assert.equal(issue.labelsTruncated, true);
  assert.equal(issue.isPullRequest, false);
  assert.deepEqual(calls.map(({ args }) => args.slice(0, 2)), [["repo", "view"], ["api", `repos/${REPOSITORY}/issues/7`]]);
  assert.ok(calls.every(({ cwd }) => cwd === "/checkout"));
  await assert.rejects(client.readIssue({ repositoryPath: "/checkout", issueNumber: 8 }), /returned issue 7 for requested issue 8/);
});

test("invalid identifiers and revision selectors fail before invoking GitHub", async () => {
  let invoked = false;
  const client = createGitHubContextClient({ run: async () => {
    invoked = true;
    return "";
  } });

  await assert.rejects(client.readIssue({ repositoryPath: "/checkout", issueNumber: 0 }), /positive safe integer/);
  await assert.rejects(client.readReviewComments({ repositoryPath: "/checkout", pullRequestNumber: 12, expectedHeadSha: "short" }), /full Git SHA/);
  await assert.rejects(client.readFailedActionsRun({ repositoryPath: "/checkout", runId: -1, expectedHeadSha: HEAD_SHA }), /positive safe integer/);
  assert.equal(invoked, false);
});

test("pull request context verifies the selected base repository and returns both revision SHAs", async () => {
  const client = createGitHubContextClient({ run: async (_file, args) => args[0] === "repo" ? REPOSITORY_RESPONSE : pullRequestResponse() });

  const context = await client.readPullRequest({ repositoryPath: "/checkout", pullRequestNumber: 12 });

  assert.equal(context.headSha, HEAD_SHA);
  assert.equal(context.baseSha, BASE_SHA);
  assert.equal(context.headRepository, "contributor/service");
  assert.equal(context.repository, REPOSITORY);

  const wrongRepository = createGitHubContextClient({ run: async (_file, args) => args[0] === "repo" ? REPOSITORY_RESPONSE : pullRequestResponse(HEAD_SHA, "someone/else") });
  await assert.rejects(wrongRepository.readPullRequest({ repositoryPath: "/checkout", pullRequestNumber: 12 }), /does not match selected repository/);
  await assert.rejects(client.readPullRequest({ repositoryPath: "/checkout", pullRequestNumber: 13 }), /returned pull request 12 for requested pull request 13/);
});

test("review comments require the expected revision and recheck the head after reading", async () => {
  let reads = 0;
  const client = createGitHubContextClient({ run: async (_file, args) => {
    if (args[0] === "repo") return REPOSITORY_RESPONSE;
    if (args[1] === `repos/${REPOSITORY}/pulls/12`) {
      reads++;
      return pullRequestResponse();
    }
    if (args[1] === `repos/${REPOSITORY}/pulls/12/comments?per_page=100`) return reviewCommentsResponse();
    throw new Error(`Unexpected API request ${args[1]}`);
  } });

  const comments = await client.readReviewComments({ repositoryPath: "/checkout", pullRequestNumber: 12, expectedHeadSha: HEAD_SHA, maxItems: 1 });

  assert.equal(comments.headSha, HEAD_SHA);
  assert.equal(comments.comments.length, 1);
  assert.equal(comments.comments[0]!.body.length, 2_000);
  assert.equal(comments.comments[0]!.bodyTruncated, true);
  assert.equal(comments.truncated, true);
  assert.equal(reads, 2);

  let commentRequestIssued = false;
  const stale = createGitHubContextClient({ run: async (_file, args) => {
    if (args[0] === "repo") return REPOSITORY_RESPONSE;
    if (args[1] === `repos/${REPOSITORY}/pulls/12`) return pullRequestResponse(OTHER_SHA);
    if (args[1] === `repos/${REPOSITORY}/pulls/12/comments?per_page=100`) commentRequestIssued = true;
    return reviewCommentsResponse();
  } });
  await assert.rejects(stale.readReviewComments({ repositoryPath: "/checkout", pullRequestNumber: 12, expectedHeadSha: HEAD_SHA }), /head changed/);
  assert.equal(commentRequestIssued, false);

  let unstableReads = 0;
  let commentsRequested = false;
  const unstable = createGitHubContextClient({ run: async (_file, args) => {
    if (args[0] === "repo") return REPOSITORY_RESPONSE;
    if (args[1] === `repos/${REPOSITORY}/pulls/12`) return pullRequestResponse(++unstableReads === 1 ? HEAD_SHA : OTHER_SHA);
    if (args[1] === `repos/${REPOSITORY}/pulls/12/comments?per_page=100`) {
      commentsRequested = true;
      return reviewCommentsResponse();
    }
    throw new Error(`Unexpected API request ${args[1]}`);
  } });
  await assert.rejects(unstable.readReviewComments({ repositoryPath: "/checkout", pullRequestNumber: 12, expectedHeadSha: HEAD_SHA }), /head changed while reading/);
  assert.equal(commentsRequested, true);
});

test("failed Actions evidence is repository- and SHA-scoped with bounded failed-job logs", async () => {
  const client = createGitHubContextClient(actionsRuntime(HEAD_SHA, `START${"L".repeat(9_000)}FINAL-ERROR`));

  const context = await client.readFailedActionsRun({ repositoryPath: "/checkout", runId: 42, expectedHeadSha: HEAD_SHA });

  assert.equal(context.repository, REPOSITORY);
  assert.equal(context.headSha, HEAD_SHA);
  assert.equal(context.jobs.length, 1);
  assert.deepEqual(context.jobs[0], { name: "J".repeat(200), nameTruncated: true, conclusion: "failure", failedSteps: [{ name: "ESLint", nameTruncated: false, conclusion: "failure" }], stepsTruncated: true });
  assert.ok(context.logSummary.length <= 8_000);
  assert.match(context.logSummary, /FINAL-ERROR/);
  assert.equal(context.logTruncated, true);

  const stale = createGitHubContextClient(actionsRuntime(OTHER_SHA));
  await assert.rejects(stale.readFailedActionsRun({ repositoryPath: "/checkout", runId: 42, expectedHeadSha: HEAD_SHA }), /head changed/);
  const wrongRepository = createGitHubContextClient(actionsRuntime(HEAD_SHA, "failed", "other/service"));
  const wrongRunId = createGitHubContextClient(actionsRuntime(HEAD_SHA, "failed", REPOSITORY, 43));
  await assert.rejects(wrongRunId.readFailedActionsRun({ repositoryPath: "/checkout", runId: 43, expectedHeadSha: HEAD_SHA }), /returned Actions run 42 for requested run 43/);
  await assert.rejects(wrongRepository.readFailedActionsRun({ repositoryPath: "/checkout", runId: 42, expectedHeadSha: HEAD_SHA }), /does not match selected repository/);
});

