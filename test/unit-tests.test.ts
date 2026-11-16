import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { detectTestFramework, runUnitTests } from "../src/integrations/unit-tests.js";
import { runUnitTestsAction } from "../src/workflow/actions/unit-tests.js";

async function project() { return mkdtemp(join(tmpdir(), "factory-tests-")); }

test("unit test detection recognizes Jest, node:test, and JUnit but requires explicit browser-capable runners", async () => {
  const root = await project();
  try {
    await writeFile(join(root, "package.json"), JSON.stringify({ devDependencies: { jest: "*" } }));
    assert.equal(await detectTestFramework(root), "jest");
    await writeFile(join(root, "package.json"), JSON.stringify({ devDependencies: { vitest: "*" } }));
    await assert.rejects(detectTestFramework(root), /explicitly select Vitest/);
    await writeFile(join(root, "package.json"), JSON.stringify({ scripts: { test: "node --import tsx --test" } }));
    assert.equal(await detectTestFramework(root), "node");
    await writeFile(join(root, "pom.xml"), "<dependency>junit-jupiter</dependency>");
    await assert.rejects(detectTestFramework(root), /Multiple unit test frameworks/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("unit-test step invokes the selected runner with bounded arguments and normalized scope", async () => {
  const root = await project();
  try {
    const result = await runUnitTests({ projectPath: root, framework: "jest" }, { run: async (file, args, cwd, timeout) => {
      assert.equal(file, "npm"); assert.deepEqual(args, ["exec", "--offline", "--", "jest", "--runInBand"]);
      assert.equal(cwd, root); assert.equal(timeout, 60_000);
      return { exitCode: 0 };
    } });
    assert.deepEqual(result, { framework: "jest", scope: "unit", passed: true, exitCode: 0, summary: "jest unit tests passed" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Vitest unit and browser runs are bounded and preserve the explicit scope", async () => {
  const root = await project();
  try {
    const unit = await runUnitTests({ projectPath: root, framework: "vitest" }, { run: async (file, args, cwd, timeout) => {
      assert.equal(file, "npm");
      assert.deepEqual(args, ["exec", "--offline", "--", "vitest", "run"]);
      assert.equal(cwd, root);
      assert.equal(timeout, 60_000);
      return { exitCode: 0, outputFile: "/tmp/vitest.log", lineCount: 8 };
    } });
    assert.deepEqual(unit, { framework: "vitest", scope: "unit", passed: true, exitCode: 0, summary: "vitest unit tests passed\nFull output: /tmp/vitest.log (8 lines)", outputFile: "/tmp/vitest.log", lineCount: 8 });

    const browser = await runUnitTests({ projectPath: root, framework: "vitest", scope: "browser", projects: ["chromium", "webkit"] }, { run: async (_file, args) => {
      assert.deepEqual(args, ["exec", "--offline", "--", "vitest", "run", "--project=chromium", "--project=webkit"]);
      return { exitCode: 0 };
    } });
    assert.equal(browser.scope, "browser");
    assert.equal(browser.summary, "vitest browser tests passed");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Playwright browser and end-to-end suites require explicit, validated scope", async () => {
  const root = await project();
  let commandCount = 0;
  const runtime = { run: async (file: string, args: string[], cwd: string) => {
    const invocation = commandCount++;
    assert.equal(file, "npm");
    assert.equal(cwd, root);
    if (invocation === 0) assert.deepEqual(args, ["exec", "--offline", "--", "playwright", "test", "--project=chromium"]);
    else assert.deepEqual(args, ["exec", "--offline", "--", "playwright", "test"]);
    return { exitCode: invocation === 0 ? 7 : 0, ...(invocation === 0 ? { outputFile: "/tmp/playwright.log", lineCount: 3 } : {}) };
  } };
  assert.equal(runUnitTestsAction.inputSchema.safeParse({ projectPath: root, framework: "playwright", scope: "browser", projects: ["chromium"] }).success, true);
  assert.equal(runUnitTestsAction.inputSchema.safeParse({ projectPath: root, framework: "playwright", scope: "unknown" }).success, false);
  try {
    await assert.rejects(runUnitTests({ projectPath: root, framework: "playwright" }, runtime), /requires browser or end-to-end scope/);
    await assert.rejects(runUnitTests({ projectPath: root, framework: "playwright", scope: "browser" }, runtime), /requires explicit configured project names/);
    await assert.rejects(runUnitTests({ projectPath: root, framework: "jest", scope: "end-to-end" }, runtime), /requires Playwright/);
    assert.equal(commandCount, 0);

    const browser = await runUnitTests({ projectPath: root, framework: "playwright", scope: "browser", projects: ["chromium"] }, runtime);
    assert.equal(browser.scope, "browser");
    assert.equal(browser.passed, false);
    assert.equal(browser.exitCode, 7);
    assert.match(browser.summary, /playwright browser tests failed/);
    assert.match(browser.summary, /playwright\.log/);
    assert.equal(commandCount, 1);

    const endToEnd = await runUnitTests({ projectPath: root, framework: "playwright", scope: "end-to-end" }, runtime);
    assert.equal(endToEnd.scope, "end-to-end");
    assert.equal(endToEnd.passed, true);
    assert.equal(endToEnd.summary, "playwright end-to-end tests passed");
    assert.equal(commandCount, 2);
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
