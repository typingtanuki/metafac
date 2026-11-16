import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { detectTestFramework, runUnitTests } from "../src/integrations/unit-tests.js";

async function project() { return mkdtemp(join(tmpdir(), "factory-tests-")); }

test("unit test framework detection recognizes Jest, node:test scripts, and JUnit", async () => {
  const root = await project();
  try {
    await writeFile(join(root, "package.json"), JSON.stringify({ devDependencies: { jest: "*" } }));
    assert.equal(await detectTestFramework(root), "jest");
    await writeFile(join(root, "package.json"), JSON.stringify({ scripts: { test: "node --import tsx --test" } }));
    assert.equal(await detectTestFramework(root), "node");
    await writeFile(join(root, "pom.xml"), "<dependency>junit-jupiter</dependency>");
    await assert.rejects(detectTestFramework(root), /Multiple test frameworks/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("unit-test step invokes framework runner with bounded arguments and normalized results", async () => {
  const root = await project();
  try {
    const result = await runUnitTests({ projectPath: root, framework: "jest" }, { run: async (file, args, cwd, timeout) => {
      assert.equal(file, "npm"); assert.deepEqual(args, ["exec", "--offline", "--", "jest", "--runInBand"]);
      assert.equal(cwd, root); assert.equal(timeout, 60_000);
      return { exitCode: 0 };
    } });
    assert.deepEqual(result, { framework: "jest", passed: true, exitCode: 0, summary: "jest tests passed" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("JUnit uses Gradle wrapper and invalid options fail before launching a process", async () => {
  const root = await project();
  try {
    await writeFile(join(root, "build.gradle"), "testImplementation 'org.junit.jupiter:junit-jupiter'");
    await writeFile(join(root, "gradlew"), "");
    await writeFile(join(root, "gradlew.bat"), "");
    assert.equal(await detectTestFramework(root), "junit");
    await runUnitTests({ projectPath: root, framework: "junit" }, { run: async (file, args) => {
      assert.equal(file, process.platform === "win32" ? "gradlew.bat" : "./gradlew"); assert.deepEqual(args, ["test"]); return { exitCode: 0 };
    } });
    await assert.rejects(runUnitTests({ projectPath: root, framework: "node", timeoutMs: 500 }), /timeout/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("JUnit Maven runner prefers the Maven Wrapper", async () => {
  const root = await project();
  try {
    await writeFile(join(root, "pom.xml"), "<project><dependency>junit-jupiter</dependency></project>");
    await writeFile(join(root, "mvnw"), "");
    await writeFile(join(root, "mvnw.cmd"), "");
    await runUnitTests({ projectPath: root, framework: "junit" }, { run: async (file, args, cwd, timeout) => {
      assert.equal(cwd, root);
      assert.equal(timeout, 60_000);
      if (process.platform === "win32") {
        assert.equal(file, process.env.ComSpec ?? "cmd.exe");
        assert.deepEqual(args, ["/d", "/s", "/c", '"mvnw.cmd --batch-mode test"']);
      } else {
        assert.equal(file, "./mvnw");
        assert.deepEqual(args, ["--batch-mode", "test"]);
      }
      return { exitCode: 0 };
    } });
  } finally { await rm(root, { recursive: true, force: true }); }
});
