import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { buildKmpAppleFrameworks, packageKmpAppleFrameworkForSwiftPm, parseKmpXcframeworkLibraries, type KmpAppleRuntime } from "../src/integrations/kmp-apple.js";
import { createKmpAppleFrameworkBuildStep } from "../src/workflow/steps/code/kmp-apple.js";

const git = promisify(execFile);

async function repository(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "metafac-kmp-apple-"));
  await writeFile(join(root, ".gitignore"), "build/\npackages/\n");
  await writeFile(join(root, "gradlew"), "");
  await writeFile(join(root, "build.gradle.kts"), "plugins { kotlin(\"multiplatform\") version \"2.0.0\" }\n");
  await git("git", ["init", "-q"], { cwd: root });
  await git("git", ["add", "."], { cwd: root });
  await git("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "initial"], { cwd: root });
  return root;
}

function mockAppleRuntime(root: string): { runtime: KmpAppleRuntime; calls: string[][] } {
  const calls: string[][] = [];
  const runtime: KmpAppleRuntime = {
    async run(file, args) {
      calls.push([file, ...args]);
      if (file === "xcodebuild" || file === "swift" && args[0] === "--version" || file === "xcrun" && args[0] === "--find") return { exitCode: 0 };
      if (file === "./gradlew") {
        const artifact = args[0] === "assembleSharedReleaseXCFramework"
          ? join(root, "build/XCFrameworks/release/Shared.xcframework")
          : join(root, "build/bin/iosSimulatorArm64/debugFramework/Shared.framework");
        const binaryName = args[0] === "assembleSharedReleaseXCFramework" ? "ios-arm64/Shared.framework/Shared" : "Shared";
        const binaryPath = join(artifact, binaryName);
        await mkdir(dirname(binaryPath), { recursive: true });
        await writeFile(binaryPath, "framework-binary");
        return { exitCode: 0, outputFile: "gradle.log" };
      }
      if (file === "plutil") {
        const outputPath = args[args.indexOf("-o") + 1]!;
        await writeFile(outputPath, JSON.stringify({ AvailableLibraries: [{ LibraryIdentifier: "ios-arm64", LibraryPath: "Shared.framework", SupportedArchitectures: ["arm64"], SupportedPlatform: "ios" }] }));
        return { exitCode: 0 };
      }
      if (file === "xcrun" && args[0] === "lipo") return { exitCode: 0, stdout: "arm64\n" };
      if (file === "ditto") {
        await writeFile(args.at(-1)!, "fake-xcframework-zip");
        return { exitCode: 0 };
      }
      if (file === "swift" && args[0] === "package" && args[1] === "compute-checksum") {
        const bytes = await readFile(args[2]!);
        return { exitCode: 0, stdout: `${createHash("sha256").update(bytes).digest("hex")}\n` };
      }
      if (file === "swift" && args.at(-1) === "dump-package") return { exitCode: 0, stdout: "{}\n" };
      throw new Error(`Unexpected Apple tool invocation: ${file} ${args.join(" ")}`);
    },
  };
  return { runtime, calls };
}

test("XCFramework slice parser reports target metadata and rejects unsafe or malformed slices", () => {
  const slices = parseKmpXcframeworkLibraries({ AvailableLibraries: [
    { LibraryIdentifier: "ios-arm64", LibraryPath: "Shared.framework", SupportedArchitectures: ["arm64"], SupportedPlatform: "ios" },
    { LibraryIdentifier: "ios-arm64-simulator", LibraryPath: "Shared.framework", SupportedArchitectures: ["arm64", "x86_64"], SupportedPlatform: "ios", SupportedPlatformVariant: "simulator" },
  ] });
  assert.deepEqual(slices.map(({ identifier, platform, variant, architectures, libraryPath }) => ({ identifier, platform, variant, architectures, libraryPath })), [
    { identifier: "ios-arm64", platform: "ios", variant: undefined, architectures: ["arm64"], libraryPath: "Shared.framework" },
    { identifier: "ios-arm64-simulator", platform: "ios", variant: "simulator", architectures: ["arm64", "x86_64"], libraryPath: "Shared.framework" },
  ]);
  assert.throws(() => parseKmpXcframeworkLibraries({ AvailableLibraries: [{ LibraryIdentifier: "ios-arm64", LibraryPath: "../outside", SupportedArchitectures: ["arm64"], SupportedPlatform: "ios" }] }), /unsafe LibraryPath/u);
  assert.throws(() => parseKmpXcframeworkLibraries({ AvailableLibraries: [{ LibraryIdentifier: "ios-arm64", LibraryPath: "Shared.framework", SupportedArchitectures: [], SupportedPlatform: "ios" }] }), /SupportedArchitectures/u);
  assert.throws(() => parseKmpXcframeworkLibraries({ AvailableLibraries: [] }), /no AvailableLibraries/u);
});

test("KMP Apple build step requires an explicit target and declares host tools", () => {
  assert.throws(() => createKmpAppleFrameworkBuildStep([]), /At least one KMP Apple framework target/u);
  const step = createKmpAppleFrameworkBuildStep([{ target: "iOS Release", task: "assembleReleaseXCFramework", artifactPath: "build/Shared.xcframework", kind: "xcframework" }]);
  const description = step.action!.describe();
  assert.ok(description.requiredTools.includes("xcodebuild"));
  assert.ok(description.requiredTools.includes("swift"));
  assert.ok(description.requiredTools.includes("plutil"));
});

test("Apple build APIs reject non-macOS hosts before invoking tool commands", { skip: process.platform === "darwin" }, async () => {
  const calls: string[] = [];
  const runtime: KmpAppleRuntime = { async run(file) { calls.push(file); return { exitCode: 0 }; } };
  await assert.rejects(buildKmpAppleFrameworks({ repositoryPath: process.cwd(), targets: [{ target: "iOS", task: "assembleFramework", artifactPath: "build/Shared.framework", kind: "framework" }] }, runtime), /require macOS/u);
  await assert.rejects(packageKmpAppleFrameworkForSwiftPm({ repositoryPath: process.cwd(), xcframeworkPath: "build/Shared.xcframework", outputDirectory: "packages/Shared", archiveName: "Shared.zip", packageName: "Shared", targetName: "Shared", archiveUrl: "https://example.test/Shared.zip" }, runtime), /require macOS/u);
  assert.deepEqual(calls, []);
});

test("KMP Apple framework build reports XCFramework slices and framework architectures", { skip: process.platform !== "darwin" }, async () => {
  const root = await repository();
  try {
    const { runtime, calls } = mockAppleRuntime(root);
    const result = await buildKmpAppleFrameworks({ repositoryPath: root, targets: [
      { target: "iOS device + simulator", task: "assembleSharedReleaseXCFramework", artifactPath: "build/XCFrameworks/release/Shared.xcframework", kind: "xcframework" },
      { target: "iOS Simulator arm64", task: "linkDebugFrameworkIosSimulatorArm64", artifactPath: "build/bin/iosSimulatorArm64/debugFramework/Shared.framework", kind: "framework" },
    ] }, runtime);
    assert.equal(result.sourceStable, true);
    assert.deepEqual(result.targets.map(({ slices }) => slices.map(({ platform, variant, architectures }) => [platform, variant, architectures])), [
      [["ios", undefined, ["arm64"]]], [["iOS Simulator arm64", undefined, ["arm64"]]],
    ]);
    assert.ok(result.targets.every(({ artifactSha256, slices }) => /^[a-f0-9]{64}$/u.test(artifactSha256) && /^[a-f0-9]{64}$/u.test(slices[0]!.sha256)));
    assert.deepEqual(calls.filter(([file]) => file === "./gradlew").map(([, task]) => task), ["assembleSharedReleaseXCFramework", "linkDebugFrameworkIosSimulatorArm64"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("SwiftPM packaging writes a checksum-bound manifest without publishing", { skip: process.platform !== "darwin" }, async () => {
  const root = await repository();
  try {
    const { runtime, calls } = mockAppleRuntime(root);
    const xcframework = join(root, "build/Shared.xcframework");
    const library = join(xcframework, "ios-arm64/Shared.framework");
    await mkdir(library, { recursive: true });
    await writeFile(join(library, "Shared"), "framework-binary");
    await writeFile(join(xcframework, "Info.plist"), "fixture");
    const output = join(root, "packages/Shared");
    await mkdir(output, { recursive: true });
    const result = await packageKmpAppleFrameworkForSwiftPm({
      repositoryPath: root, xcframeworkPath: "build/Shared.xcframework", outputDirectory: "packages/Shared",
      archiveName: "Shared.xcframework.zip", packageName: "SharedPackage", targetName: "Shared",
      archiveUrl: "https://downloads.example.test/Shared.xcframework.zip",
    }, runtime);
    assert.equal(result.swiftPmChecksum, result.archiveSha256);
    const manifest = await readFile(join(root, result.manifestPath), "utf8");
    assert.match(manifest, new RegExp(result.swiftPmChecksum));
    assert.match(manifest, /https:\/\/downloads\.example\.test\/Shared\.xcframework\.zip/u);
    assert.ok(calls.some((call) => call[0] === "swift" && call.includes("dump-package")));
    assert.ok(calls.some((call) => call[0] === "ditto"));
  } finally { await rm(root, { recursive: true, force: true }); }
});
