import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, test } from "node:test";
import {
  packDotnetProject,
  publishDotnetProject,
  pushDotnetPackage,
  type DotnetArtifactRuntime,
} from "../src/integrations/dotnet-artifacts.js";
import { createDotnetPackStep, DOTNET_ARTIFACT_RESULTS } from "../src/workflow/steps/code/dotnet-artifacts.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { invokeAction } from "./workflow-contract-helpers.js";

const execFileAsync = promisify(execFile);
const roots: string[] = [];
const nuspec = `<?xml version="1.0" encoding="utf-8"?><package><metadata><id>Example.Library</id><version>1.2.3</version><dependencies><group targetFramework="net8.0" /></dependencies></metadata></package>`;

function zip(entries: Record<string, string>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name);
    const data = Buffer.from(text);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBytes, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

async function repository() {
  const root = await mkdtemp(join(tmpdir(), "metafac-dotnet-artifacts-"));
  roots.push(root);
  await writeFile(join(root, ".gitignore"), "artifacts/\ndotnet\n");
  await writeFile(join(root, "App.csproj"), "<Project />");
  await execFileAsync("git", ["init", root]);
  await execFileAsync("git", ["-C", root, "config", "user.email", "test@example.com"]);
  await execFileAsync("git", ["-C", root, "config", "user.name", "Test"]);
  await execFileAsync("git", ["-C", root, "add", ".gitignore", "App.csproj"]);
  await execFileAsync("git", ["-C", root, "commit", "-m", "fixture"]);
  return root;
}

function context(): WorkflowContext {
  return { id: "dotnet-artifact-run", workflowName: ".NET artifacts", startedAt: new Date().toISOString(), status: "running", steps: [], metadata: new Map() };
}

function packRuntime(packageBytes = zip({ "Example.Library.nuspec": nuspec, "lib/net8.0/Example.dll": "assembly" })): DotnetArtifactRuntime {
  return {
    async run(_file, args) {
      const outputDirectory = args[args.indexOf("--output") + 1];
      assert.ok(outputDirectory);
      await writeFile(join(outputDirectory, "Example.Library.1.2.3.nupkg"), packageBytes);
      return { exitCode: 0, outputFile: "/tmp/dotnet-pack.log", lineCount: 1 };
    },
  };
}

const temporaryPath = "artifacts/package";
const packOptions = (repositoryPath: string) => ({ repositoryPath, targetPath: "App.csproj", outputPath: temporaryPath, targetFramework: "net8.0", runtimeIdentifier: "linux-x64" });

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

test("packs, inventories, and inspects NuGet package content and target frameworks", async () => {
  const root = await repository();
  const result = await packDotnetProject(packOptions(root), packRuntime());
  assert.equal(result.passed, true);
  assert.equal(result.outcome, "succeeded");
  assert.equal(result.targetFramework, "net8.0");
  assert.equal(result.runtimeIdentifier, "linux-x64");
  assert.equal(result.artifacts[0]?.kind, "nupkg");
  assert.equal(result.artifacts[0]?.inspection?.packageId, "Example.Library");
  assert.equal(result.artifacts[0]?.inspection?.version, "1.2.3");
  assert.deepEqual(result.artifacts[0]?.inspection?.targetFrameworks, ["net8.0"]);
  assert.ok(result.artifacts[0]?.inspection?.entries.includes("lib/net8.0/Example.dll"));
  assert.match(result.artifacts[0]?.sha256 ?? "", /^[a-f0-9]{64}$/);
  assert.ok(result.command?.args.includes("-p:TargetFrameworks=net8.0"));
});

test("publishes selected framework and runtime locally with digest-bound files", async () => {
  const root = await repository();
  const runtime: DotnetArtifactRuntime = {
    async run(_file, args) {
      const outputDirectory = args[args.indexOf("--output") + 1];
      assert.ok(outputDirectory);
      await writeFile(join(outputDirectory, "App.dll"), "published app");
      await writeFile(join(outputDirectory, "App.runtimeconfig.json"), "{}");
      return { exitCode: 0, outputFile: "/tmp/dotnet-publish.log", lineCount: 2 };
    },
  };
  const result = await publishDotnetProject({
    repositoryPath: root, targetPath: "App.csproj", outputPath: "artifacts/publish", targetFramework: "net8.0", runtimeIdentifier: "linux-x64", selfContained: false,
  }, runtime);
  assert.equal(result.passed, true);
  assert.equal(result.targetFramework, "net8.0");
  assert.equal(result.runtimeIdentifier, "linux-x64");
  assert.equal(result.selfContained, false);
  assert.deepEqual(result.files.map((file) => file.path), ["artifacts/publish/App.dll", "artifacts/publish/App.runtimeconfig.json"]);
  assert.ok(result.command?.args.includes("--no-self-contained"));
  assert.ok(result.files.every((file) => /^[a-f0-9]{64}$/.test(file.sha256)));
});

test("refuses to mix artifacts in a pre-existing output directory", async () => {
  const root = await repository();
  await mkdir(join(root, temporaryPath), { recursive: true });
  await writeFile(join(root, temporaryPath, "stale.nupkg"), "stale");
  let invoked = false;
  await assert.rejects(packDotnetProject(packOptions(root), { run: async () => { invoked = true; return { exitCode: 0 }; } }), /must be empty/);
  assert.equal(invoked, false);
});

test("fails closed on malformed NuGet package output and changed source", async () => {
  const root = await repository();
  const malformed = await packDotnetProject(packOptions(root), packRuntime(Buffer.from("not a zip")));
  assert.equal(malformed.passed, false);
  assert.equal(malformed.outcome, "invalid-output");
  const changedRoot = await repository();
  const changed = await packDotnetProject(packOptions(changedRoot), {
    async run(_file, args) {
      const outputDirectory = args[args.indexOf("--output") + 1]!;
      await writeFile(join(outputDirectory, "Example.Library.1.2.3.nupkg"), zip({ "Example.Library.nuspec": nuspec }));
      await writeFile(join(changedRoot, "App.csproj"), "<Project><PropertyGroup /></Project>");
      return { exitCode: 0 };
    },
  });
  assert.equal(changed.outcome, "source-changed");
  assert.equal(changed.passed, false);
});

test("workflow pack step stores inspection results in metadata", async () => {
  const root = await repository();
  const workflowContext = context();
  const step = createDotnetPackStep(packRuntime());
  await invokeAction(step.action!, packOptions(root), workflowContext);
  const results = workflowContext.metadata.get(DOTNET_ARTIFACT_RESULTS) as { operation: string; passed: boolean }[];
  assert.equal(results[0]?.operation, "pack");
  assert.equal(results[0]?.passed, true);
});

test("destination denial happens before NuGet secret access", async () => {
  const root = await repository();
  const packageResult = await packDotnetProject(packOptions(root), packRuntime());
  const artifact = packageResult.artifacts[0]!;
  let secretRequests = 0;
  await assert.rejects(pushDotnetPackage({
    repositoryPath: root,
    packagePath: artifact.path,
    expectedPackageSha256: artifact.sha256,
    sourceFingerprint: packageResult.sourceFingerprint,
    destinationUrl: "https://api.nuget.org/v3/index.json",
    apiKeySecretName: "nuget-publish-key",
  }, async () => false, { getAuthorizedSecret: async () => { secretRequests++; return "never"; } }), /not authorized/);
  assert.equal(secretRequests, 0);
});

test("authorized NuGet push keeps API key in the child environment and reports package digest", { skip: process.platform === "win32" }, async () => {
  const root = await repository();
  const packageResult = await packDotnetProject(packOptions(root), packRuntime());
  const artifact = packageResult.artifacts[0]!;
  await writeFile(join(root, "dotnet"), "#!/bin/sh\n[ \"$NUGET_API_KEY\" = \"private-api-key\" ] || exit 41\nfor arg in \"$@\"; do [ \"$arg\" = \"$NUGET_API_KEY\" ] && exit 42; done\nprintf '%s' \"$NUGET_API_KEY\" >&2\nexit 0\n");
  await chmod(join(root, "dotnet"), 0o755);
  const originalPath = process.env.PATH;
  process.env.PATH = `${root}${delimiter}${originalPath ?? ""}`;
  try {
    let request: unknown;
    const result = await pushDotnetPackage({
      repositoryPath: root,
      packagePath: artifact.path,
      expectedPackageSha256: artifact.sha256,
      sourceFingerprint: packageResult.sourceFingerprint,
      destinationUrl: "https://api.nuget.org/v3/index.json",
      apiKeySecretName: "nuget-publish-key",
    }, async (authorization) => { request = authorization; return true; }, {
      getAuthorizedSecret: async (secretRequest) => {
        assert.equal(secretRequest.environmentVariable, "NUGET_API_KEY");
        assert.ok(!secretRequest.command.args.includes("private-api-key"));
        return "private-api-key";
      },
    });
    assert.equal(result.outcome, "succeeded");
    assert.equal(result.packageSha256, artifact.sha256);
    assert.equal(result.packageId, "Example.Library");
    assert.equal(result.packageVersion, "1.2.3");
    assert.equal((request as { destinationUrl: string }).destinationUrl, "https://api.nuget.org/v3/index.json");
    assert.equal("stdout" in result, false);
    assert.equal("stderr" in result, false);
  } finally {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
  }
});
