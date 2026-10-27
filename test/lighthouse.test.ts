import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { lighthouseAuditStep } from "../src/workflow/steps/code/lighthouse-audit.js";
import { runConfiguredLighthouse } from "../src/integrations/lighthouse.js";
import { invokeAction } from "./workflow-contract-helpers.js";
const root = await mkdtemp(join(tmpdir(), "factory-lighthouse-"));
after(() => rm(root, { recursive: true, force: true }));
test("Lighthouse workflow step skips cleanly for projects without Lighthouse configuration", async () => {
  const action = lighthouseAuditStep.action;
  assert.ok(action);
  await invokeAction(action, { repositoryPath: root }, {
    id: "test", workflowName: "test", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map(),
  });
});
test("Lighthouse is opt-in and reports four audit categories", async () => {
  assert.equal(await runConfiguredLighthouse(root), undefined);
  await writeFile(join(root, ".software-factory.json"), JSON.stringify({ lighthouse: { url: "http://localhost:4173" } }));
  let invocation: string[] = [];
  const result = await runConfiguredLighthouse(root, { run: async (file, args) => {
    invocation = [file, ...args];
    return { exitCode: 0, stdout: JSON.stringify({
      categories: Object.fromEntries(["accessibility", "performance", "seo", "best-practices"].map((key) => [key, { score: 0.9 }])),
      audits: { "color-contrast": { score: 0, scoreDisplayMode: "binary", title: "Background and foreground colors do not have a sufficient contrast ratio." } },
    }) };
  } });
  assert.match(result!.summary, /accessibility 90, performance 90, seo 90, best-practices 90/);
  assert.match(result!.summary, /findings: Background and foreground colors do not have a sufficient contrast ratio/);
  assert.ok(invocation.includes("http://localhost:4173/"));
});
test("Lighthouse rejects unsafe configuration and reports failed audit execution", async () => {
  await writeFile(join(root, ".software-factory.json"), JSON.stringify({ lighthouse: { url: "file:///etc/passwd" } }));
  await assert.rejects(runConfiguredLighthouse(root), /HTTP\(S\) URL/);
  await writeFile(join(root, ".software-factory.json"), JSON.stringify({ lighthouse: { url: "https://user:secret@example.test" } }));
  await assert.rejects(runConfiguredLighthouse(root), /without credentials/);
  await writeFile(join(root, ".software-factory.json"), JSON.stringify({ lighthouse: { url: "https://example.test" } }));
  const result = await runConfiguredLighthouse(root, { run: async () => ({ exitCode: 1, stderr: "audit failed" }) });
  assert.equal(result?.passed, false);
  assert.match(result!.summary, /audit failed/);
});
