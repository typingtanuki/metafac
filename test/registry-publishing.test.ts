import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { planRegistryPublication, publishRegistryArtifact } from "../src/integrations/registry-publishing.js";

test("registry publication is bound to a reviewed destination, version, and artifact digest", async () => {
  const root = await mkdtemp(join(tmpdir(), "metafac-registry-publish-"));
  try {
    const artifactPath = join(root, "package.tgz");
    await writeFile(artifactPath, "immutable package bytes");
    const plan = await planRegistryPublication({
      provider: "npm",
      packageName: "@example/package",
      version: "1.2.3",
      destination: "https://registry.npmjs.org/",
      repositoryPath: root,
      artifactPath: "package.tgz",
    });
    const requests: unknown[] = [];
    const published = await publishRegistryArtifact(plan, {
      async authorize(request) { requests.push(request); return true; },
      async publish(request) { requests.push(request); return { remoteReference: "@example/package@1.2.3" }; },
    });
    assert.equal(published.outcome, "published");
    assert.equal(published.plan.artifactSha256, plan.artifactSha256);
    assert.equal(requests.length, 2);
    assert.equal((requests[0] as typeof plan).destination, "https://registry.npmjs.org/");
    const denied = await publishRegistryArtifact(plan, {
      async authorize() { return false; },
      async publish() { throw new Error("must not publish"); },
    });
    assert.equal(denied.outcome, "denied");
    const unknown = await publishRegistryArtifact(plan, {
      async authorize() { return true; },
      async publish() { throw new Error("connection lost after request"); },
    });
    assert.equal(unknown.outcome, "unknown");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("registry plan rejects an artifact outside its repository and detects changed bytes", async () => {
  const root = await mkdtemp(join(tmpdir(), "metafac-registry-publish-"));
  try {
    const artifactPath = join(root, "package.tgz");
    await writeFile(artifactPath, "before");
    const plan = await planRegistryPublication({
      provider: "crates-io",
      packageName: "sample-crate",
      version: "0.1.0",
      destination: "https://crates.io/api/v1/crates",
      repositoryPath: root,
      artifactPath: "package.tgz",
    });
    await assert.rejects(planRegistryPublication({
      provider: "npm",
      packageName: "pkg",
      version: "1.0.0",
      destination: "https://registry.npmjs.org/",
      repositoryPath: root,
      artifactPath: "../outside.tgz",
    }));
    await writeFile(artifactPath, "after");
    await assert.rejects(publishRegistryArtifact(plan, {
      async authorize() { return true; },
      async publish() { return {}; },
    }), /changed after planning/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
