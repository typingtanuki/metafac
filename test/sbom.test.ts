import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, test } from "node:test";
import { generateSbom, type SbomRuntime } from "../src/integrations/sbom.js";
import { createSbomStep, SBOM_RESULTS } from "../src/workflow/steps/code/sbom.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { invokeAction, invokeCheck } from "./workflow-contract-helpers.js";

const execFileAsync = promisify(execFile);
const roots: string[] = [];
const digestRef = `registry.example/app@sha256:${"a".repeat(64)}`;

async function repository() {
  const root = await mkdtemp(join(tmpdir(), "metafac-sbom-"));
  roots.push(root);
  await writeFile(join(root, ".gitignore"), "sbom/\n");
  await writeFile(join(root, "package.zip"), "package contents");
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src", "package.json"), '{"name":"demo"}');
  await execFileAsync("git", ["init", root]);
  await execFileAsync("git", ["-C", root, "config", "user.email", "test@example.com"]);
  await execFileAsync("git", ["-C", root, "config", "user.name", "Test"]);
  await execFileAsync("git", ["-C", root, "add", ".gitignore", "package.zip", "src/package.json"]);
  await execFileAsync("git", ["-C", root, "commit", "-m", "fixture"]);
  await mkdir(join(root, "sbom"));
  return root;
}

function runtimeFor(document: unknown = { bomFormat: "CycloneDX", specVersion: "1.6", components: [{ name: "example" }] }): SbomRuntime {
  return {
    async run(options) {
      if (options.args[0] === "version") {
        return { exitCode: 0, outputFile: "/tmp/syft-version.log", lineCount: 1, tail: ['{"version":"1.54.0"}'] };
      }
      const outputArgument = options.args[options.args.indexOf("--output") + 1];
      assert.ok(outputArgument);
      const outputPath = outputArgument.slice(outputArgument.indexOf("=") + 1);
      await writeFile(outputPath, JSON.stringify(document));
      return { exitCode: 0, outputFile: "/tmp/syft-scan.log", lineCount: 1, tail: [] };
    },
  };
}

function workflowContext(): WorkflowContext {
  return { id: "sbom-run", workflowName: "SBOM", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map() };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("generates digest-bound CycloneDX for an explicitly selected package", async () => {
  const root = await repository();
  const result = await generateSbom({
    repositoryPath: root,
    target: { kind: "package", path: "package.zip" },
    format: "cyclonedx-json",
    outputPath: "sbom/package.cdx.json",
  }, runtimeFor());
  assert.equal(result.passed, true);
  assert.equal(result.scope, "deployed-artifact");
  assert.equal(result.generator?.version, "1.54.0");
  assert.equal(result.componentCount, 1);
  assert.match(result.inputSha256 ?? "", /^[a-f0-9]{64}$/u);
  assert.match(result.sbomSha256 ?? "", /^[a-f0-9]{64}$/u);
  assert.equal(result.commands.length, 2);
});

test("labels source-directory SBOM scope and supports SPDX JSON", async () => {
  const root = await repository();
  const result = await generateSbom({
    repositoryPath: root,
    target: { kind: "source-directory", path: "src" },
    format: "spdx-json",
    outputPath: "sbom/source.spdx.json",
  }, runtimeFor({ spdxVersion: "SPDX-2.3", SPDXID: "SPDXRef-DOCUMENT", packages: [{ name: "demo" }] }));
  assert.equal(result.passed, true);
  assert.equal(result.scope, "source");
  assert.equal(result.componentCount, 1);
});

test("requires immutable image references and does not run Syft for mutable tags", async () => {
  const root = await repository();
  let invoked = false;
  await assert.rejects(generateSbom({
    repositoryPath: root,
    target: { kind: "image", reference: "registry.example/app:latest", source: "registry" },
    format: "cyclonedx-json",
    outputPath: "sbom/image.json",
  }, { run: async () => { invoked = true; return { exitCode: 0, outputFile: "unused", lineCount: 0, tail: [] }; } }), /pinned to an immutable sha256 digest/);
  assert.equal(invoked, false);
});

test("rejects malformed SBOM output and refuses to overwrite prior results", async () => {
  const root = await repository();
  const invalid = await generateSbom({
    repositoryPath: root,
    target: { kind: "binary", path: "package.zip" },
    format: "cyclonedx-json",
    outputPath: "sbom/invalid.json",
  }, runtimeFor({ notAnSbom: true }));
  assert.equal(invalid.outcome, "invalid-output");
  await mkdir(join(root, "sbom"), { recursive: true });
  await writeFile(join(root, "sbom", "existing.json"), "{}");
  let invoked = false;
  await assert.rejects(generateSbom({
    repositoryPath: root,
    target: { kind: "binary", path: "package.zip" },
    format: "cyclonedx-json",
    outputPath: "sbom/existing.json",
  }, { run: async () => { invoked = true; return { exitCode: 0, outputFile: "unused", lineCount: 0, tail: [] }; } }), /never overwritten/);
  assert.equal(invoked, false);
});

test("rejects output parent symlinks that escape the repository before running Syft", async () => {
  const root = await repository();
  await symlink(tmpdir(), join(root, "external"));
  let invoked = false;
  await assert.rejects(generateSbom({
    repositoryPath: root,
    target: { kind: "binary", path: "package.zip" },
    format: "cyclonedx-json",
    outputPath: "external/escape.json",
  }, { run: async () => { invoked = true; return { exitCode: 0, outputFile: "unused", lineCount: 0, tail: [] }; } }), /resolve inside the repository/);
  assert.equal(invoked, false);
});

test("pins image scan to an explicit source and digest", async () => {
  const root = await repository();
  let scanArgs: readonly string[] = [];
  const runtime: SbomRuntime = {
    async run(options) {
      if (options.args[0] === "version") return { exitCode: 0, outputFile: "/tmp/version.log", lineCount: 1, tail: ['{"version":"1.54.0"}'] };
      scanArgs = options.args;
      const outputSpec = options.args[options.args.indexOf("--output") + 1];
      assert.ok(outputSpec);
      await writeFile(outputSpec.slice(outputSpec.indexOf("=") + 1), JSON.stringify({ bomFormat: "CycloneDX", specVersion: "1.6", components: [] }));
      return { exitCode: 0, outputFile: "/tmp/scan.log", lineCount: 1, tail: [] };
    },
  };
  const result = await generateSbom({
    repositoryPath: root,
    target: { kind: "image", reference: digestRef, source: "registry" },
    format: "cyclonedx-json",
    outputPath: "sbom/image.json",
  }, runtime);
  assert.equal(result.passed, true);
  assert.equal(result.scope, "deployed-artifact");
  assert.equal(result.imageDigest, `sha256:${"a".repeat(64)}`);
  assert.ok(scanArgs.includes(`registry:${digestRef}`));
});

test("fails the result when source changes during generation", async () => {
  const root = await repository();
  const baseRun = runtimeFor().run;
  assert.ok(baseRun);
  const runtime: SbomRuntime = {
    async run(options) {
      const result = await baseRun(options);
      if (options.args[0] === "scan") await writeFile(join(root, "src", "package.json"), '{"name":"changed"}');
      return result;
    },
  };
  const result = await generateSbom({
    repositoryPath: root,
    target: { kind: "source-directory", path: "src" },
    format: "cyclonedx-json",
    outputPath: "sbom/source.json",
  }, runtime);
  assert.equal(result.passed, false);
  assert.equal(result.outcome, "source-changed");
});

test("workflow action records generation result and check passes", async () => {
  const root = await repository();
  const context = workflowContext();
  const input = { repositoryPath: root, target: { kind: "package" as const, path: "package.zip" }, format: "cyclonedx-json" as const, outputPath: "sbom/workflow.json" };
  const step = createSbomStep(runtimeFor());
  assert.ok(step.action);
  assert.ok(step.postExecutionGate);
  await invokeAction(step.action, input, context);
  assert.equal((context.metadata.get(SBOM_RESULTS) as { passed: boolean }[])[0]?.passed, true);
  assert.equal(await invokeCheck(step.postExecutionGate, input, context), true);
});
