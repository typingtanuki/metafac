import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acceptFactoryIntake, acceptGitHubWebhook } from "../src/workflow/intake.js";
import type { FactoryIntakeRequest } from "../src/workflow/intake.js";
const previousDirectory = process.env.SOFTWARE_FACTORY_WORK_ITEMS_DIR;
const workItemsDirectory = await mkdtemp(join(tmpdir(), "metafac-intake-"));
process.env.SOFTWARE_FACTORY_WORK_ITEMS_DIR = workItemsDirectory;
after(async () => {
  if (previousDirectory === undefined) delete process.env.SOFTWARE_FACTORY_WORK_ITEMS_DIR;
  else process.env.SOFTWARE_FACTORY_WORK_ITEMS_DIR = previousDirectory;
  await rm(workItemsDirectory, { recursive: true, force: true });
});

const manualRequest: FactoryIntakeRequest = {
  source: "manual",
  idempotencyKey: "operator-request-42",
  title: "Add account setting",
  request: "Add a setting to account preferences.",
  repository: "acme/app",
};

const allow = async () => true;

test("manual and scheduled intake persist before returning and deduplicate retries", async () => {
  const first = await acceptFactoryIntake(manualRequest, allow);
  assert.equal(first.accepted, true);
  assert.equal(first.workItem.stage, "intake");
  const duplicate = await acceptFactoryIntake(manualRequest, allow);
  assert.equal(duplicate.accepted, false);
  assert.equal(duplicate.workItem.id, first.workItem.id);
  const persisted = JSON.parse(await readFile(join(workItemsDirectory, `${first.workItem.id}.json`), "utf8")) as { inputs: { request: string } };
  assert.equal(persisted.inputs.request, manualRequest.request);

  const scheduled: FactoryIntakeRequest = {
    source: "schedule",
    idempotencyKey: "nightly/2026-11-18T02:00:00Z",
    title: "Nightly dependency review",
    request: "Review dependency updates.",
  };
  const occurrence = await acceptFactoryIntake(scheduled, allow);
  const retried = await acceptFactoryIntake(scheduled, allow);
  assert.equal(occurrence.accepted, true);
  assert.equal(retried.accepted, false);
  const concurrentRequest = { ...scheduled, idempotencyKey: "nightly/concurrent/1" };
  const concurrent = await Promise.all([
    acceptFactoryIntake(concurrentRequest, allow),
    acceptFactoryIntake(concurrentRequest, allow),
  ]);
  assert.equal(concurrent.filter((result) => result.accepted).length, 1);
});

test("GitHub issue and PR-comment webhooks normalize into durable work items", async () => {
  const issue = await acceptGitHubWebhook({
    eventName: "issues",
    action: "opened",
    deliveryId: "delivery-issue-1",
    payload: {
      action: "opened",
      repository: { full_name: "acme/app" },
      issue: { number: 17, title: "Add search", body: "Add search to the list.", html_url: "https://github.com/acme/app/issues/17" },
    },
  }, allow);
  assert.equal(issue.workItem.inputs.source, "github-issue");
  assert.equal(issue.workItem.inputs.request, "Add search to the list.");
  assert.equal((await acceptGitHubWebhook({
    eventName: "issues",
    action: "opened",
    deliveryId: "delivery-issue-1",
    payload: {
      action: "opened",
      repository: { full_name: "acme/app" },
      issue: { number: 17, title: "Add search", body: "Add search to the list.", html_url: "https://github.com/acme/app/issues/17" },
    },
  }, allow)).accepted, false);

  const comment = await acceptGitHubWebhook({
    eventName: "issue_comment",
    action: "created",
    deliveryId: "delivery-comment-1",
    payload: {
      action: "created",
      repository: { full_name: "acme/app" },
      issue: { number: 18, title: "Search sorting", html_url: "https://github.com/acme/app/pull/18", pull_request: { url: "https://api.github.com/repos/acme/app/pulls/18" } },
      comment: { body: "Please preserve the existing sort order." },
    },
  }, allow);
  assert.equal(comment.workItem.inputs.source, "github-pr-comment");
  assert.match(comment.workItem.title, /PR #18/);
});

test("intake authorization fails closed and unsupported or malformed webhook events are rejected", async () => {
  await assert.rejects(() => acceptFactoryIntake(manualRequest, () => false), /not authorized/);
  await assert.rejects(() => acceptFactoryIntake(manualRequest, () => { throw new Error("secret policy detail"); }), /authorization failed/);
  await assert.rejects(() => acceptFactoryIntake({ ...manualRequest, request: "" }, allow));
  await assert.rejects(() => acceptGitHubWebhook({
    eventName: "issues", action: "edited", deliveryId: "unsupported", payload: {},
  }, allow), /Unsupported/);
  await assert.rejects(() => acceptGitHubWebhook({
    eventName: "issue_comment", action: "created", deliveryId: "not-pr", payload: {
      action: "created", repository: { full_name: "acme/app" },
      issue: { number: 3, title: "Issue", html_url: "https://github.com/acme/app/issues/3" },
      comment: { body: "not a PR comment" },
    },
  }, allow));
});

test("same delivery key with changed content is rejected instead of silently reused", async () => {
  await acceptFactoryIntake(manualRequest, allow);
  await assert.rejects(() => acceptFactoryIntake({ ...manualRequest, request: "Changed request." }, allow), /inconsistent/);
});
