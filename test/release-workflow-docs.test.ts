import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { parse } from "yaml";

test("release sample keeps publication behind the explicit protected promotion job", async () => {
  const markdown = await readFile(new URL("../docs/reference/workflows/release-approval.md", import.meta.url), "utf8");
  const yamlBlock = markdown.match(/^```yaml\n([\s\S]*?)^```/mu);
  assert.ok(yamlBlock?.[1], "release sample must contain a YAML workflow");
  const workflow = parse(yamlBlock[1]) as {
    on: { workflow_dispatch: { inputs: { promote: { type: string; required: boolean; default: boolean } } } };
    permissions: Record<string, string>;
    jobs: Record<string, {
      if?: string;
      needs?: string | string[];
      environment?: { name: string };
      permissions: Record<string, string>;
      steps: { uses?: string; with?: Record<string, unknown>; env?: Record<string, string>; run?: string }[];
    }>;
  };

  assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.promote, { description: "Publish this tagged source archive as a GitHub Release", type: "boolean", required: true, default: false });
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(workflow.jobs.validate.permissions, {});
  assert.equal(workflow.jobs.package.needs, "validate");
  assert.deepEqual(workflow.jobs.package.permissions, { contents: "read" });
  const tagValidation = workflow.jobs.validate.steps.find(({ run }) => run?.includes("RELEASE_REF"));
  assert.ok(tagValidation?.run?.includes("^refs/tags/v[0-9]+\\.[0-9]+\\.[0-9]+$"));
  assert.match(markdown, /required reviewers/u);
  assert.match(markdown, /Prevent self-review/u);

  const publish = workflow.jobs.publish;
  assert.equal(publish.needs, "package");
  assert.equal(publish.if, "${{ inputs.promote }}");
  assert.equal(publish.environment?.name, "production");
  assert.deepEqual(publish.permissions, { contents: "write" });
  assert.ok(publish.steps.some(({ run }) => run?.includes("sha256sum --check")));
  const releaseStep = publish.steps.find(({ run }) => run?.includes("gh release create"));
  assert.ok(releaseStep);
  assert.ok(releaseStep.env?.GH_TOKEN?.includes("github.token"));
  assert.ok(releaseStep.env?.RELEASE_TAG?.includes("github.ref_name"));
  assert.doesNotMatch(releaseStep.run ?? "", /\$\{\{/u, "untrusted expressions must not be interpolated into shell source");
  assert.doesNotMatch(JSON.stringify(workflow), /\$\{\{\s*secrets\./u);

  const actionReferences = Object.values(workflow.jobs).flatMap(({ steps }) => steps.flatMap(({ uses }) => uses ? [uses] : []));
  assert.deepEqual(actionReferences, [
    "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
    "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
    "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333",
  ]);
  assert.ok(actionReferences.every((reference) => /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+@[a-f0-9]{40}$/u.test(reference)));
  assert.equal(workflow.jobs.package.steps.find(({ uses }) => uses?.startsWith("actions/checkout@"))?.with?.["persist-credentials"], false);
});
