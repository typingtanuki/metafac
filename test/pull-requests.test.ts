import assert from "node:assert/strict";
import { test } from "node:test";
import { createPullRequestClient } from "../src/integrations/pull-requests.js";

test("GitHub pull request client creates, reads, and explicitly merges with validated arguments", async () => {
  const calls: string[][] = [];
  const client = createPullRequestClient({ run: async (_file, args) => {
    calls.push(args);
    if (args[1] === "create") return "https://github.com/acme/app/pull/12";
    return JSON.stringify({ number: 12, title: "Add feature", state: "OPEN", url: "https://github.com/acme/app/pull/12" });
  } });
  const created = await client.create({ repositoryPath: "/repo", title: "Add feature", body: "Body", base: "main", head: "feature" });
  assert.equal(created.id, "12");
  assert.ok(calls[0].includes("--base") && calls[0].includes("main"));
  assert.equal((await client.read({ repositoryPath: "/repo", pullRequestId: "12" })).state, "OPEN");
  assert.equal((await client.merge({ repositoryPath: "/repo", pullRequestId: "12", mergeMethod: "rebase" })).id, "12");
  assert.ok(calls.some((args) => args.includes("--rebase")));
});

test("pull request client rejects invalid input and malformed CLI output", async () => {
  const client = createPullRequestClient({ run: async () => "not a URL" });
  await assert.rejects(client.create({ repositoryPath: "/repo", title: " " }), /title is required/);
  await assert.rejects(client.create({ repositoryPath: "/repo", title: "ok" }), /valid pull request URL/);
  const malformed = createPullRequestClient({ run: async () => "{}" });
  await assert.rejects(malformed.read({ repositoryPath: "/repo", pullRequestId: "1" }), /incomplete/);
  await assert.rejects(client.merge({ repositoryPath: "/repo", pullRequestId: "1", mergeMethod: "bad" as "merge" }), /Invalid/);
});
