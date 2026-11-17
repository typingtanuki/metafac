import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { createNugetRestoreCommand, runNugetRestore } from "../src/integrations/nuget-restore.js";
import { createNugetRestoreStep, NUGET_RESTORE_RESULTS } from "../src/workflow/steps/code/nuget-restore.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { invokeAction } from "./workflow-contract-helpers.js";

const git = promisify(execFile);
const nugetConfig = `<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources><clear/><add key="nuget.org" value="https://api.nuget.org/v3/index.json"/><add key="internal" value="https://packages.example.test/v3/index.json"/></packageSources>
  <packageSourceMapping>
    <packageSource key="nuget.org"><package pattern="*"/></packageSource>
    <packageSource key="internal"><package pattern="Contoso.*"/></packageSource>
  </packageSourceMapping>
  <auditSources><clear/><add key="nuget.org" value="https://data.nuget.org/v3/index.json"/></auditSources>
</configuration>`;

async function repository(config = nugetConfig) {
  const root = await mkdtemp(join(tmpdir(), "metafac-nuget-restore-"));
  await writeFile(join(root, "App.csproj"), "<Project />");
  await writeFile(join(root, "NuGet.Config"), config);
  await writeFile(join(root, ".gitignore"), "obj/\n");
  await git("git", ["init", "-q"], { cwd: root });
  await git("git", ["add", "."], { cwd: root });
  await git("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "initial"], { cwd: root });
  return root;
}

function runtime(restoreOutput = "Restore completed.", restoreExitCode = 0, sdkVersion = "9.0.100") {
  const calls: { file: string; args: string[]; cwd: string; timeoutMs: number }[] = [];
  return {
    calls,
    async run(file: string, args: string[], cwd: string, timeoutMs: number) {
      calls.push({ file, args, cwd, timeoutMs });
      if (args[0] === "--version") return { exitCode: 0, stdout: `${sdkVersion}\n` };
      return { exitCode: restoreExitCode, stdout: restoreOutput };
    },
  };
}

function context(): WorkflowContext {
  return { id: "nuget-run", workflowName: "NuGet restore", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map() };
}

const options = (repositoryPath: string) => ({ repositoryPath, targetPath: "App.csproj", nugetConfigPath: "NuGet.Config" });

test("NuGet restore command locks packages, uses the explicit config, and audits all severities and transitive packages", () => {
  assert.deepEqual(createNugetRestoreCommand("/repo/App.csproj", "/repo/NuGet.Config"), {
    file: "dotnet",
    args: ["restore", "/repo/App.csproj", "--configfile", "/repo/NuGet.Config", "--locked-mode", "-p:NuGetAudit=true", "-p:NuGetAuditMode=all", "-p:NuGetAuditLevel=low", "--verbosity", "minimal"],
  });
  assert.throws(() => createNugetRestoreCommand("-p:malicious", "/repo/NuGet.Config"), /target/u);
});

test("NuGet restore applies source mapping and reports a clean, available audit", async () => {
  const root = await repository();
  try {
    const commands = runtime();
    const result = await runNugetRestore(options(root), commands);
    assert.equal(result.passed, true);
    assert.equal(result.outcome, "clean");
    assert.equal(result.auditStatus, "complete");
    assert.equal(result.signaturePolicy, "not-required");
    assert.equal(result.packageSourceCount, 2);
    assert.equal(result.mappedSourceCount, 2);
    assert.equal(result.auditSourceCount, 1);
    assert.deepEqual(commands.calls.map((call) => call.args[0]), ["--version", "restore"]);
    assert.deepEqual(commands.calls[1]!.args.slice(2), [
      "--configfile", join(root, "NuGet.Config"), "--locked-mode", "-p:NuGetAudit=true", "-p:NuGetAuditMode=all", "-p:NuGetAuditLevel=low", "--verbosity", "minimal",
    ]);
    assert.equal(result.sourceStable, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("NuGet advisory-source failures are not reported as clean audits", async () => {
  const root = await repository();
  try {
    const unavailable = await runNugetRestore(options(root), runtime("warning NU1900: audit feed is unreachable\nwarning NU1905: feed has no vulnerability data"));
    assert.equal(unavailable.passed, false);
    assert.equal(unavailable.outcome, "audit-unavailable");
    assert.equal(unavailable.auditStatus, "unavailable");
    assert.deepEqual(unavailable.advisoryDataWarningCodes, ["NU1900", "NU1905"]);
    assert.match(unavailable.summary, /advisory data unavailable/u);
    assert.doesNotMatch(unavailable.summary, /https?:/u);

    const vulnerable = await runNugetRestore(options(root), runtime("warning NU1903: a high severity advisory was found"));
    assert.equal(vulnerable.outcome, "vulnerabilities-found");
    assert.equal(vulnerable.auditStatus, "complete");
    assert.deepEqual(vulnerable.vulnerabilityWarningCodes, ["NU1903"]);
    assert.equal(vulnerable.passed, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("NuGet restore requires explicit package mappings and audit sources before invoking dotnet", async () => {
  const noAuditSource = nugetConfig.replace(/<auditSources>[\s\S]*?<\/auditSources>/u, "");
  const root = await repository(noAuditSource);
  try {
    const commands = runtime();
    await assert.rejects(runNugetRestore(options(root), commands), /explicit audit sources/u);
    assert.equal(commands.calls.length, 0);
  } finally { await rm(root, { recursive: true, force: true }); }

  const noMappingRoot = await repository(nugetConfig.replace(/<packageSourceMapping>[\s\S]*?<\/packageSourceMapping>/u, ""));
  try {
    await assert.rejects(runNugetRestore(options(noMappingRoot), runtime()), /package source mappings/u);
  } finally { await rm(noMappingRoot, { recursive: true, force: true }); }

  const mismatchedRoot = await repository(nugetConfig.replace('key="internal"><package', 'key="undeclared"><package'));
  try {
    await assert.rejects(runNugetRestore(options(mismatchedRoot), runtime()), /declared package sources/u);
  } finally { await rm(mismatchedRoot, { recursive: true, force: true }); }
});

test("NuGet restore refuses SDK versions that cannot honor explicit audit sources", async () => {
  const root = await repository();
  try {
    const commands = runtime("", 0, "8.0.404");
    const result = await runNugetRestore(options(root), commands);
    assert.equal(result.outcome, "unsupported-sdk");
    assert.equal(result.auditStatus, "not-run");
    assert.equal(commands.calls.length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("NuGet workflow step records audit-unavailable evidence before failing", async () => {
  const root = await repository();
  try {
    const workflowContext = context();
    const action = createNugetRestoreStep(runtime("warning NU1900: audit feed is unreachable")).action!;
    await assert.rejects(async () => await invokeAction(action, options(root), workflowContext), /NuGet restore audit-unavailable/u);
    const results = workflowContext.metadata.get(NUGET_RESTORE_RESULTS) as { outcome: string; auditStatus: string }[];
    assert.equal(results[0]!.outcome, "audit-unavailable");
    assert.equal(results[0]!.auditStatus, "unavailable");
  } finally { await rm(root, { recursive: true, force: true }); }
});
test("NuGet restore can require signed packages from configured trusted signer certificates", async () => {
  const trustedConfig = nugetConfig.replace("</configuration>", `
  <config><add key="signatureValidationMode" value="require"/></config>
  <trustedSigners>
    <author name="contoso"><certificate fingerprint="${"a".repeat(64)}" hashAlgorithm="SHA256"/></author>
  </trustedSigners>
</configuration>`);
  const root = await repository(trustedConfig);
  try {
    const result = await runNugetRestore({ ...options(root), requireTrustedSigners: true }, runtime());
    assert.equal(result.passed, true);
    assert.equal(result.signaturePolicy, "enforced");
    assert.equal(result.trustedSignerCount, 1);
    assert.equal(result.auditStatus, "complete");
  } finally { await rm(root, { recursive: true, force: true }); }

  const noSignerRoot = await repository();
  try {
    const commands = runtime();
    await assert.rejects(runNugetRestore({ ...options(noSignerRoot), requireTrustedSigners: true }, commands), /trusted signer enforcement requires/u);
    assert.equal(commands.calls.length, 0);
  } finally { await rm(noSignerRoot, { recursive: true, force: true }); }

  const weakPolicyRoot = await repository(trustedConfig.replace('value="require"', 'value="accept"'));
  try {
    await assert.rejects(runNugetRestore({ ...options(weakPolicyRoot), requireTrustedSigners: true }, runtime()), /signatureValidationMode=require/u);
  } finally { await rm(weakPolicyRoot, { recursive: true, force: true }); }
});
