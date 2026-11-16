import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { inspectGradleEnvironment, type GradleEnvironmentRunner } from "../src/integrations/gradle-environment.js";

async function withProject(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "metafac-gradle-environment-"));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const hostRunner: GradleEnvironmentRunner = async (program, args) => {
  if (program === "java" && args[0] === "--version") return { stdout: 'openjdk 21.0.4 2024-07-16\n' };
  if ((program === "gradle" || program === (process.env.ComSpec ?? "cmd.exe")) && args.at(-1) === "gradle --version") {
    return { stdout: "Gradle 8.12.1\nBuild time: 2025-01-10\n" };
  }
  throw new Error(`Unexpected command ${program} ${args.join(" ")}`);
};

test("reports wrapper configuration, local tool versions, and statically declared toolchain gaps without running wrappers", async () => {
  await withProject(async (root) => {
    const wrapper = join(root, "gradle", "wrapper");
    const module = join(root, "mobile");
    await mkdir(wrapper, { recursive: true });
    await mkdir(module, { recursive: true });
    await writeFile(join(wrapper, "gradle-wrapper.properties"), [
      "distributionUrl=https\\://services.gradle.org/distributions/gradle-8.12.1-bin.zip?token=do-not-report",
      `distributionSha256Sum=${"a".repeat(64)}`,
    ].join("\n"));
    const wrapperJar = "local unverified wrapper bytes";
    await writeFile(join(wrapper, "gradle-wrapper.jar"), wrapperJar);
    await writeFile(join(root, "gradlew"), "not executed");
    await writeFile(join(root, "gradlew.bat"), "not executed");
    await writeFile(join(root, "settings.gradle.kts"), 'plugins { id("org.gradle.toolchains.foojay-resolver-convention") version "1.0.0" }');
    await writeFile(join(module, "build.gradle.kts"), [
      "kotlin { jvmToolchain(17) }",
      "java { toolchain { languageVersion = JavaLanguageVersion.of(21) } }",
    ].join("\n"));
    const calls: { program: string; args: string[] }[] = [];
    const report = await inspectGradleEnvironment(root, {
      platform: "win32",
      run: async (program, args, options) => {
        calls.push({ program, args });
        assert.equal(options.cwd, root);
        assert.equal(options.timeout, 5_000);
        return hostRunner(program, args, options);
      },
    });

    assert.deepEqual(report.wrapper, {
      distributionUrlStatus: "configured",
      propertiesPresent: true,
      distributionUrl: "https://services.gradle.org/distributions/gradle-8.12.1-bin.zip",
      distributionVersion: "8.12.1",
      distributionSha256Sum: "a".repeat(64),
      distributionChecksumStatus: "configured",
      wrapperJarPresent: true,
      wrapperJarSha256: createHash("sha256").update(wrapperJar).digest("hex"),
      scripts: { unix: true, windows: true },
      trust: "unverified",
    });
    assert.deepEqual(report.host, {
      gradle: { status: "available", version: "8.12.1" },
      java: { status: "available", version: "21" },
    });
    assert.deepEqual(report.toolchains.declarations, [
      { file: "mobile/build.gradle.kts", line: 1, javaVersion: 17 },
      { file: "mobile/build.gradle.kts", line: 2, javaVersion: 21 },
    ]);
    assert.deepEqual(report.toolchains.requestedJavaVersions, [17, 21]);
    assert.deepEqual(report.toolchains.versionsNotReportedByPathJava, [17]);
    assert.equal(report.toolchains.scanComplete, true);
    assert.equal(report.toolchains.resolverPluginSeen, true);
    assert.equal(report.toolchains.provisioningAssessment, "resolver-visible");
    assert.equal(report.toolchains.autoDownloadSetting, "unspecified");
    assert.deepEqual(calls, [
      { program: "java", args: ["--version"] },
      { program: process.env.ComSpec ?? "cmd.exe", args: ["/d", "/s", "/c", "gradle --version"] },
    ]);
    assert.ok(calls.every(({ program }) => !/gradlew|wrapper/i.test(program)));
  });
});

test("reports malformed wrapper checksum and missing host tools without executing project code", async () => {
  await withProject(async (root) => {
    const wrapper = join(root, "gradle", "wrapper");
    await mkdir(wrapper, { recursive: true });
    await writeFile(join(wrapper, "gradle-wrapper.properties"), [
      "distributionUrl=ftp\\://example.invalid/gradle-7.6-bin.zip",
      "distributionSha256Sum=not-a-sha256",
    ].join("\n"));
    await writeFile(join(root, "gradle.properties"), "org.gradle.java.installations.auto-download=false\n");
    const report = await inspectGradleEnvironment(root, {
      run: async () => { throw Object.assign(new Error("missing"), { code: "ENOENT" }); },
    });

    assert.equal(report.wrapper.distributionUrlStatus, "invalid");
    assert.equal(report.wrapper.distributionUrl, undefined);
    assert.equal(report.wrapper.distributionChecksumStatus, "invalid");
    assert.equal(report.wrapper.trust, "unverified");
    assert.equal(report.host.gradle.status, "not-installed");
    assert.equal(report.host.java.status, "not-installed");
    assert.equal(report.toolchains.autoDownloadSetting, "disabled");
    assert.equal(report.toolchains.provisioningAssessment, "not-indicated");
    assert.equal(report.toolchains.scanComplete, true);
  });
});

test("rejects an empty project path", async () => {
  await assert.rejects(inspectGradleEnvironment("  "), /project path is required/u);
});

test("queries only system Java and Gradle when no project wrapper is present", async () => {
  await withProject(async (root) => {
    const calls: { program: string; args: string[] }[] = [];
    const report = await inspectGradleEnvironment(root, {
      platform: "linux",
      run: async (program, args) => {
        calls.push({ program, args });
        if (program === "java") return { stdout: "openjdk 17.0.12 2024-07-16\\n" };
        if (program === "gradle" && args.join(" ") === "--version") return { stdout: "Gradle 8.10.2\\n" };
        throw new Error("Unexpected command");
      },
    });
    assert.equal(report.wrapper.propertiesPresent, false);
    assert.equal(report.wrapper.trust, "unverified");
    assert.deepEqual(report.host, {
      gradle: { status: "available", version: "8.10.2" },
      java: { status: "available", version: "17" },
    });
    assert.deepEqual(calls, [
      { program: "java", args: ["--version"] },
      { program: "gradle", args: ["--version"] },
    ]);
  });
});
