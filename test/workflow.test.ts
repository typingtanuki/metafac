import assert from "node:assert/strict";
import test from "node:test";
import { writeFile } from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { commitChanges, conventionalCommitMessage } from "../src/commit.js";
import { assertCleanRepository } from "../src/git.js";
import { runReviewLoop, runWorkflow } from "../src/workflow.js";

const execFileAsync = promisify(execFile);

async function git(repositoryPath: string, ...args: string[]) {
  await execFileAsync("git", ["-C", repositoryPath, ...args]);
}

async function makeRepository(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "software-factory-"));
  await git(path, "init", "-q");
  await git(path, "config", "user.name", "Factory Test");
  await git(path, "config", "user.email", "factory@example.test");
  await writeFile(join(path, "README.md"), "baseline\n");
  await git(path, "add", "README.md");
  await git(path, "commit", "-qm", "chore: initialize test repository");
  return path;
}

test("review feedback retries implementation and proceeds only after OK", async () => {
  const prompts: string[] = [];
  const reviewContext: string[][] = [];
  const feedback = ["Fix the null case", "Add a regression test", "OK"];
  await runReviewLoop(
    "Add feature",
    async (prompt) => { prompts.push(prompt); },
    async (priorFeedback) => { reviewContext.push([...priorFeedback]); return feedback.shift()!; },
  );
  assert.equal(prompts[0], "Add feature");
  assert.ok(prompts[1].includes("Add feature") && prompts[1].includes("Fix the null case"));
  assert.ok(prompts[2].indexOf("Fix the null case") < prompts[2].indexOf("Add a regression test"));
  assert.deepEqual(reviewContext, [[], ["Fix the null case"], ["Fix the null case", "Add a regression test"]]);
});

test("review loop aborts after five implementation retries", async () => {
  let implementations = 0;
  let reviews = 0;
  await assert.rejects(
    runReviewLoop(
      "Add feature",
      async () => { implementations++; },
      async () => { reviews++; return "CHANGES_REQUIRED: Still broken"; },
    ),
    /Review failed after 5 retries: CHANGES_REQUIRED: Still broken/,
  );
  assert.equal(implementations, 6);
  assert.equal(reviews, 6);
});

test("workflow logs each step transition", async () => {
  const logs: string[] = [];
  const originalLog = console.log;
  console.log = (message) => logs.push(message);
  try {
    await runWorkflow([{ id: "first", run: async () => {} }], {});
  } finally {
    console.log = originalLog;
  }
  assert.deepEqual(logs, ["[workflow] first: started", "[workflow] first: completed"]);
});

test("DAG waits for dependencies and does not run dependents after failure", async () => {
  const events: string[] = [];
  await assert.rejects(
    runWorkflow(
      [
        { id: "first", run: async () => { events.push("first"); } },
        { id: "failure", dependsOn: ["first"], run: async () => { throw new Error("failed"); } },
        { id: "last", dependsOn: ["failure"], run: async () => { events.push("last"); } },
      ],
      {},
    ),
    /failed/,
  );
  assert.deepEqual(events, ["first"]);
});

test("clean repository check accepts clean repositories and rejects dirty or invalid paths", async () => {
  const path = await makeRepository();
  try {
    await assertCleanRepository(path);
    await writeFile(join(path, "dirty.txt"), "dirty");
    await assert.rejects(assertCleanRepository(path), /uncommitted changes/);
    await assert.rejects(assertCleanRepository(join(path, "missing")));
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});

test("commit tool creates a Conventional Commit and handles missing changes", async () => {
  const path = await makeRepository();
  try {
    assert.equal(conventionalCommitMessage("Add profile settings"), "feat: add profile settings");
    await writeFile(join(path, "feature.txt"), "done");
    assert.equal(await commitChanges(path, "Add profile settings"), "feat: add profile settings");
    const { stdout } = await execFileAsync("git", ["-C", path, "log", "-1", "--format=%s"]);
    assert.equal(stdout.trim(), "feat: add profile settings");
    await assert.rejects(commitChanges(path, "No changes"), /no changes to commit/);
  } finally {
    await rm(path, { recursive: true, force: true });
  }
});
