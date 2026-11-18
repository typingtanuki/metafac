import assert from "node:assert/strict";
import { test } from "node:test";
import { createCiStatusClient } from "../src/integrations/ci-status.js";

const sha = "a".repeat(40);

test("GitHub Actions adapter reports successful and incomplete checks for exact SHA", async () => {
  const client = createCiStatusClient({ run: async (_file, args) => args[1]?.includes("/status")
    ? JSON.stringify({ state: "success", total_count: 1, statuses: [{ context: "lint", state: "success" }] })
    : JSON.stringify({ total_count: 1, check_runs: [{ name: "tests", status: "completed", conclusion: "success" }] }) });
  const result = await client.read({ repositoryPath: "/repo", provider: "github-actions", repositoryId: "acme/app", commitSha: sha });
  assert.equal(result.state, "success");
  assert.equal(result.completeness, "complete");
  assert.equal(result.commitSha, sha);
  assert.deepEqual(result.checks.map(({ name }) => name), ["tests", "lint"]);
  const incomplete = createCiStatusClient({ run: async (_file, args) => args[1]?.includes("/status")
    ? JSON.stringify({ state: "success", total_count: 2, statuses: [{ context: "lint", state: "success" }] })
    : JSON.stringify({ total_count: 0, check_runs: [] }) });
  const missing = await incomplete.read({ repositoryPath: "/repo", provider: "github-actions", repositoryId: "acme/app", commitSha: sha });
  assert.equal(missing.state, "pending");
  assert.equal(missing.completeness, "incomplete");
});

test("GitLab adapter retains commit binding and fails closed for empty or pending pipelines", async () => {
  const client = createCiStatusClient({ run: async () => JSON.stringify([
    { id: 1, status: "success", sha },
    { id: 2, status: "failed", sha: "b".repeat(40) },
  ]) });
  const result = await client.read({ repositoryPath: "/repo", provider: "gitlab", repositoryId: "group/app", commitSha: sha });
  assert.equal(result.state, "success");
  assert.equal(result.completeness, "complete");
  assert.deepEqual(result.checks, [{ name: "pipeline/1", state: "success" }]);
  const empty = await createCiStatusClient({ run: async () => "[]" }).read({ repositoryPath: "/repo", provider: "gitlab", repositoryId: "group/app", commitSha: sha });
  assert.equal(empty.state, "pending");
  assert.equal(empty.completeness, "incomplete");
});

test("CI status rejects invalid SHA and repository scope before provider calls", async () => {
  let calls = 0;
  const client = createCiStatusClient({ run: async () => { calls++; return "{}"; } });
  await assert.rejects(client.read({ repositoryPath: "/repo", provider: "github-actions", repositoryId: "acme/app", commitSha: "main" }), /full commit SHA/);
  await assert.rejects(client.read({ repositoryPath: "/repo", provider: "github-actions", repositoryId: "-bad/repo", commitSha: sha }), /repositoryId is required/);
  assert.equal(calls, 0);
});
