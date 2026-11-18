import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkPullRequestChecksPassed,
  createPullRequestClient,
  PullRequestMutationError,
  type PullRequestRuntime,
} from "../src/integrations/pull-requests.js";
import { mergePullRequestStep } from "../src/workflow/steps/release/pull-requests.js";
import { PULL_REQUEST_CHECK_STATUS } from "../src/workflow/actions/pull-requests.js";
import { pullRequestChecksPassed } from "../src/workflow/checks/pull-requests.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { invokeCheck } from "./workflow-contract-helpers.js";

const SHA = "a".repeat(40);
const NEXT_SHA = "b".repeat(40);
const URL = "https://github.com/acme/app/pull/12";
function pr(sha = SHA, state = "OPEN") {
  return JSON.stringify({ number: 12, title: "Add feature", state, url: URL, headRefOid: sha, baseRepository: { nameWithOwner: "acme/app" } });
}
function successfulRuntime(onCall?: (args: string[], timeout: number) => void): PullRequestRuntime {
  let merged = false;
  return { run: async (_file, args, _cwd, timeout) => {
    onCall?.(args, timeout);
    if (args[0] === "api" && args[1]?.includes("/check-runs?")) return JSON.stringify({ total_count: 1, check_runs: [{ name: "CI", status: "completed", conclusion: "success" }] });
    if (args[0] === "api") return JSON.stringify({ state: "success", total_count: 0, statuses: [] });
    if (args[1] === "create") return URL;
    if (args[1] === "merge") { merged = true; return ""; }
    return pr(SHA, merged ? "MERGED" : "OPEN");
  } };
}

test("GitHub pull request client creates, reads, checks the exact head SHA, and explicitly merges", async () => {
  const calls: string[][] = [];
  const timeouts: number[] = [];
  const client = createPullRequestClient(successfulRuntime((args, timeout) => { calls.push(args); timeouts.push(timeout); }));
  const created = await client.create({ repositoryPath: "/repo", title: "Add feature", body: "Body", base: "main", head: "feature" });
  assert.equal(created.id, "12");
  assert.ok(calls[0]!.includes("--base") && calls[0]!.includes("main"));
  assert.equal((await client.read({ repositoryPath: "/repo", pullRequestId: "12" })).state, "OPEN");
  const status = await client.checks({ repositoryPath: "/repo", pullRequestId: "12" });
  assert.equal(status.state, "success");
  assert.equal(status.checkedSha, SHA);
  assert.equal(status.currentHeadSha, SHA);
  assert.deepEqual(status.checks, [{ name: "CI", state: "success" }]);
  assert.ok(calls.some((args) => args[0] === "api" && args[1] === `repos/acme/app/commits/${SHA}/check-runs?per_page=100`));
  assert.ok(calls.some((args) => args[0] === "api" && args[1] === `repos/acme/app/commits/${SHA}/status?per_page=100`));
  assert.ok(timeouts.length > 0 && timeouts.every((timeout) => timeout === 30_000));
  assert.equal((await client.merge({ repositoryPath: "/repo", pullRequestId: "12", mergeMethod: "rebase" })).id, "12");
  assert.ok(calls.some((args) => args[1] === "merge" && args.includes("--rebase") && args.includes("--match-head-commit") && args.includes(SHA)));
});

test("failed and pending checks remain distinct and prevent merge", async () => {
  const calls: string[][] = [];
  const failed = createPullRequestClient({ run: async (_file, args) => {
    calls.push(args);
    if (args[0] === "api" && args[1]?.includes("/check-runs?")) return JSON.stringify({ total_count: 1, check_runs: [{ name: "CI", status: "completed", conclusion: "failure" }] });
    if (args[0] === "api") return JSON.stringify({ state: "failure", total_count: 0, statuses: [] });
    return pr();
  } });
  assert.equal((await failed.checks({ repositoryPath: "/repo", pullRequestId: "12" })).state, "failure");
  await assert.rejects(failed.merge({ repositoryPath: "/repo", pullRequestId: "12" }), /checks are failure/);
  assert.equal(calls.some((args) => args[1] === "merge"), false);

  const pending = createPullRequestClient({ run: async (_file, args) => {
    if (args[0] === "api" && args[1]?.includes("/check-runs?")) return JSON.stringify({ total_count: 1, check_runs: [{ name: "CI", status: "in_progress", conclusion: null }] });
    if (args[0] === "api") return JSON.stringify({ state: "pending", total_count: 0, statuses: [] });
    return pr();
  } });
  assert.equal((await pending.checks({ repositoryPath: "/repo", pullRequestId: "12" })).state, "pending");
  const none = createPullRequestClient({ run: async (_file, args) => {
    if (args[0] === "api" && args[1]?.includes("/check-runs?")) return JSON.stringify({ total_count: 0, check_runs: [] });
    if (args[0] === "api") return JSON.stringify({ state: "success", total_count: 0, statuses: [] });
    return pr();
  } });
  assert.equal((await none.checks({ repositoryPath: "/repo", pullRequestId: "12" })).state, "pending");
  const incomplete = createPullRequestClient({ run: async (_file, args) => {
    if (args[0] === "api" && args[1]?.includes("/check-runs?")) return JSON.stringify({ total_count: 101, check_runs: [{ name: "CI", status: "completed", conclusion: "success" }] });
    if (args[0] === "api") return JSON.stringify({ state: "success", total_count: 0, statuses: [] });
    return pr();
  } });
  const incompleteStatus = await incomplete.checks({ repositoryPath: "/repo", pullRequestId: "12" });
  assert.equal(incompleteStatus.state, "pending");
  assert.match(incompleteStatus.reason ?? "", /incomplete check list/);
});

test("stale head-SHA check results are pending and cannot authorize merge", async () => {
  // Return the old SHA for the first read and a new SHA for the confirming read.
  let views = 0;
  const changing = createPullRequestClient({ run: async (_file, args) => {
    if (args[0] === "api" && args[1]?.includes("/check-runs?")) return JSON.stringify({ total_count: 1, check_runs: [{ name: "CI", status: "completed", conclusion: "success" }] });
    if (args[0] === "api") return JSON.stringify({ state: "success", total_count: 0, statuses: [] });
    if (args[1] === "merge") return "";
    return pr(++views % 2 === 1 ? SHA : NEXT_SHA);
  } });
  const status = await changing.checks({ repositoryPath: "/repo", pullRequestId: "12" });
  assert.equal(status.state, "pending");
  assert.equal(status.checkedSha, SHA);
  assert.equal(status.currentHeadSha, NEXT_SHA);
  assert.match(status.reason ?? "", /head changed/);

  views = 0;
  const guarded = createPullRequestClient({ run: async (_file, args) => {
    if (args[0] === "api" && args[1]?.includes("/check-runs?")) return JSON.stringify({ total_count: 1, check_runs: [{ name: "CI", status: "completed", conclusion: "success" }] });
    if (args[0] === "api") return JSON.stringify({ state: "success", total_count: 0, statuses: [] });
    if (args[1] === "merge") return "";
    return pr(++views % 2 === 1 ? SHA : NEXT_SHA);
  } });
  await assert.rejects(guarded.merge({ repositoryPath: "/repo", pullRequestId: "12" }), /checks are pending/);
  assert.equal(views, 3);
});

test("merge retry returns an already-merged pull request without issuing another mutation", async () => {
  const calls: string[][] = [];
  const client = createPullRequestClient({ run: async (_file, args) => {
    calls.push(args);
    return pr(SHA, "MERGED");
  } });

  const merged = await client.merge({ repositoryPath: "/repo", pullRequestId: "12" });

  assert.equal(merged.state, "MERGED");
  assert.equal(calls.length, 1);
  assert.equal(calls.some((args) => args[1] === "merge"), false);
});

test("merge recovers an ambiguous CLI failure when GitHub confirms the PR is merged", async () => {
  let merged = false;
  let mergeCalls = 0;
  const client = createPullRequestClient({ run: async (_file, args) => {
    if (args[0] === "api" && args[1]?.includes("/check-runs?")) return JSON.stringify({ total_count: 1, check_runs: [{ name: "CI", status: "completed", conclusion: "success" }] });
    if (args[0] === "api") return JSON.stringify({ state: "success", total_count: 0, statuses: [] });
    if (args[1] === "merge") {
      mergeCalls++;
      merged = true;
      throw new Error("connection lost after merge request");
    }
    return pr(SHA, merged ? "MERGED" : "OPEN");
  } });

  const result = await client.merge({ repositoryPath: "/repo", pullRequestId: "12" });

  assert.equal(result.state, "MERGED");
  assert.equal(mergeCalls, 1);
});

test("an unresolved merge error preserves the original failure without retrying the mutation", async () => {
  let viewCalls = 0;
  let mergeCalls = 0;
  const client = createPullRequestClient({ run: async (_file, args) => {
    if (args[0] === "api" && args[1]?.includes("/check-runs?")) return JSON.stringify({ total_count: 1, check_runs: [{ name: "CI", status: "completed", conclusion: "success" }] });
    if (args[0] === "api") return JSON.stringify({ state: "success", total_count: 0, statuses: [] });
    if (args[1] === "merge") {
      mergeCalls++;
      throw new Error("merge response was lost");
    }
    viewCalls++;
    return pr(SHA);
  } });

  await assert.rejects(
    client.merge({ repositoryPath: "/repo", pullRequestId: "12" }),
    (error: unknown) => {
      assert.ok(error instanceof PullRequestMutationError);
      assert.equal(error.operation, "merge");
      assert.equal(error.outcome, "unknown");
      assert.match(error.message, /inspect the GitHub target before retrying/u);
      return true;
    },
  );
  assert.equal(viewCalls, 4);
  assert.equal(mergeCalls, 1);
});

test("merge workflow gate requires recorded successful checks for the same SHA", () => {
  const context: WorkflowContext = { id: "run", workflowName: "test", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map() };
  assert.ok(mergePullRequestStep.preExecutionGate);
  assert.throws(() => invokeCheck(pullRequestChecksPassed, { repositoryPath: "/repo" }, context), /expected object/);
  context.metadata.set(PULL_REQUEST_CHECK_STATUS, { state: "success", checkedSha: SHA, currentHeadSha: SHA, checks: [{ name: "CI", state: "success" }] });
  assert.equal(invokeCheck(pullRequestChecksPassed, { repositoryPath: "/repo" }, context), true);
  context.metadata.set(PULL_REQUEST_CHECK_STATUS, { state: "success", checkedSha: SHA, currentHeadSha: NEXT_SHA, checks: [{ name: "CI", state: "success" }] });
  assert.match(String(invokeCheck(pullRequestChecksPassed, { repositoryPath: "/repo" }, context)), /merge is blocked/);
  assert.equal(checkPullRequestChecksPassed({ state: "success", checkedSha: SHA, currentHeadSha: SHA, checks: [{ name: "CI", state: "success" }] }), true);
  assert.match(String(checkPullRequestChecksPassed({ state: "success", checkedSha: SHA, currentHeadSha: NEXT_SHA, checks: [{ name: "CI", state: "success" }] })), /merge is blocked/);
});

test("pull request client rejects invalid input and malformed CLI output", async () => {
  const client = createPullRequestClient({ run: async () => "not a URL" });
  await assert.rejects(client.create({ repositoryPath: "/repo", title: " " }), /title is required/);
  await assert.rejects(client.create({ repositoryPath: "/repo", title: "ok" }), /valid pull request URL/);
  const malformed = createPullRequestClient({ run: async () => "{}" });
  await assert.rejects(malformed.read({ repositoryPath: "/repo", pullRequestId: "1" }), /incomplete/);
  await assert.rejects(client.merge({ repositoryPath: "/repo", pullRequestId: "1", mergeMethod: "bad" as "merge" }), /Invalid/);
  await assert.rejects(client.read({ repositoryPath: "/repo", pullRequestId: "1", timeoutMs: 300_001 }), /timeout/);
});

test("ambiguous PR creation exposes unknown outcome and never retries", async () => {
  let createCalls = 0;
  const client = createPullRequestClient({ run: async (_file, args) => {
    if (args[1] === "create") {
      createCalls++;
      throw new Error("connection reset after request dispatch");
    }
    return "";
  } });
  await assert.rejects(
    client.create({ repositoryPath: "/repo", title: "Add feature" }),
    (error: unknown) => {
      assert.ok(error instanceof PullRequestMutationError);
      assert.equal(error.operation, "create");
      assert.equal(error.outcome, "unknown");
      assert.match(error.message, /inspect the GitHub target before retrying/u);
      return true;
    },
  );
  assert.equal(createCalls, 1);
});

test("PR creation reports a command launch failure as definitive", async () => {
  const launchFailure = Object.assign(new Error("gh missing"), { code: "ENOENT" });
  const client = createPullRequestClient({ run: async () => { throw launchFailure; } });
  await assert.rejects(
    client.create({ repositoryPath: "/repo", title: "Add feature" }),
    (error: unknown) => {
      assert.ok(error instanceof PullRequestMutationError);
      assert.equal(error.outcome, "failed");
      assert.match(error.message, /correct the launch failure before retrying/u);
      return true;
    },
  );
});

test("successful merge command with unconfirmed readback stays unknown", async () => {
  let mergeCalls = 0;
  const client = createPullRequestClient({ run: async (_file, args) => {
    if (args[0] === "api" && args[1]?.includes("/check-runs?")) return JSON.stringify({ total_count: 1, check_runs: [{ name: "CI", status: "completed", conclusion: "success" }] });
    if (args[0] === "api") return JSON.stringify({ state: "success", total_count: 0, statuses: [] });
    if (args[1] === "merge") { mergeCalls++; return ""; }
    return pr();
  } });
  await assert.rejects(
    client.merge({ repositoryPath: "/repo", pullRequestId: "12" }),
    (error: unknown) => {
      assert.ok(error instanceof PullRequestMutationError);
      assert.equal(error.outcome, "unknown");
      assert.match(error.message, /inspect the pull request before retrying/u);
      return true;
    },
  );
  assert.equal(mergeCalls, 1);
});

test("GitLab read and checks use the shared PR contract with exact-head pipeline binding", async () => {
  const calls: string[][] = [];
  let reads = 0;
  const runtime: PullRequestRuntime = {
    run: async (_file, args) => {
      calls.push(args);
      if (args[0] !== "api") throw new Error("unexpected GitLab operation");
      if (args.some((argument) => argument.includes("/pipelines"))) return JSON.stringify([
        { id: 10, status: "success", sha: SHA },
        { id: 9, status: "failed", sha: NEXT_SHA },
      ]);
      reads++;
      return JSON.stringify({ iid: 12, title: "Add feature", state: "opened", web_url: "https://gitlab.example/acme/app/-/merge_requests/12", sha: SHA });
    },
  };
  const client = createPullRequestClient(runtime);
  const options = { repositoryPath: "/repo", provider: "gitlab" as const, repositoryId: "acme/app", pullRequestId: "12" };
  const result = await client.checks(options);
  assert.equal(result.state, "success");
  assert.equal(result.checkedSha, SHA);
  assert.deepEqual(result.checks, [{ name: "pipeline/10", state: "success" }]);
  assert.equal(reads, 2);
  assert.ok(calls.some((args) => args[1] === "projects/acme%2Fapp/merge_requests/12"));
});

test("GitLab check results remain pending after a head change; create and merge are explicitly unsupported", async () => {
  let reads = 0;
  const runtime: PullRequestRuntime = {
    run: async (_file, args) => {
      if (args.some((argument) => argument.includes("/pipelines"))) return JSON.stringify([{ id: 10, status: "success", sha: SHA }]);
      reads++;
      return JSON.stringify({ iid: 12, title: "Add feature", state: "opened", web_url: "https://gitlab.example/acme/app/-/merge_requests/12", sha: reads === 1 ? SHA : NEXT_SHA });
    },
  };
  const client = createPullRequestClient(runtime);
  const options = { repositoryPath: "/repo", provider: "gitlab" as const, repositoryId: "acme/app", pullRequestId: "12" };
  const result = await client.checks(options);
  assert.equal(result.state, "pending");
  assert.equal(result.currentHeadSha, NEXT_SHA);
  await assert.rejects(client.create({ ...options, title: "Feature", head: "feature", base: "main" }), /not supported/);
  await assert.rejects(client.merge(options), /cannot authorize merge/);
});
