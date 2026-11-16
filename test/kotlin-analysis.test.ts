import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { runKotlinAnalysis } from "../src/integrations/kotlin-analysis.js";
import type { CommandRunResult } from "../src/integrations/command-output.js";

async function withProject(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "metafac-kotlin-analysis-"));
  try {
    await mkdir(join(root, "gradle", "wrapper"), { recursive: true });
    await writeFile(join(root, process.platform === "win32" ? "gradlew.bat" : "gradlew"), "untrusted wrapper stub");
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const output = (exitCode: number): CommandRunResult => ({ exitCode, outputFile: "/tmp/kotlin-analysis.log", lineCount: 1 });
const sarifFinding = JSON.stringify({
  version: "2.1.0",
  runs: [{
    tool: { driver: { name: "detekt", rules: [{ id: "complexity" }] } },
    results: [{
      ruleIndex: 0,
      level: "warning",
      message: { text: "Function has too many branches" },
      locations: [{ physicalLocation: { artifactLocation: { uri: "src/Main.kt" }, region: { startLine: 8, startColumn: 3 } } }],
    }],
  }],
});

function fakeRun(root: string, reportPath: string, contents: string, exitCode: number, assertCommand?: (file: string, args: string[], cwd: string, timeout: number) => void) {
  return async (file: string, args: string[], cwd: string, timeout: number): Promise<CommandRunResult> => {
    assertCommand?.(file, args, cwd, timeout);
    const path = join(root, reportPath);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, contents);
    return output(exitCode);
  };
}

test("Detekt tasks parse SARIF into analysis findings and use the project Gradle wrapper", async () => {
  await withProject(async (root) => {
    const reportPath = "build/reports/detekt/detekt.sarif";
    const result = await runKotlinAnalysis({
      projectPath: root,
      tool: "detekt",
      task: "detektAll",
      reportPath,
      reportFormat: "sarif",
    }, {
      run: fakeRun(root, reportPath, sarifFinding, 1, (file, args, cwd, timeout) => {
        assert.equal(file, process.platform === "win32" ? "gradlew.bat" : "./gradlew");
        assert.deepEqual(args, ["detektAll"]);
        assert.equal(cwd, root);
        assert.equal(timeout, 120_000);
      }),
    });

    assert.equal(result.passed, false);
    assert.equal(result.failure?.category, "analysis");
    assert.equal(result.failure?.code, "findings");
    assert.equal(result.exitCode, 1);
    assert.equal(result.task, "detektAll");
    assert.equal(result.findingCount, 1);
    assert.deepEqual(result.findings, [{
      ruleId: "complexity",
      severity: "warning",
      file: "src/Main.kt",
      line: 8,
      column: 3,
      message: "Function has too many branches",
    }]);
    assert.equal(result.reportPath, reportPath);
    assert.equal(result.outputFile, output(1).outputFile);
  });
});

test("ktlint defaults to the non-formatting ktlintCheck task and classifies Checkstyle findings as style failures", async () => {
  await withProject(async (root) => {
    const reportPath = "build/reports/ktlint/ktlintCheck.xml";
    const checkstyle = '<checkstyle><file name="src/Example.kt"><error line="12" column="4" severity="error" message="Unexpected indentation" source="standard:indent" /></file></checkstyle>';
    const result = await runKotlinAnalysis({
      projectPath: root,
      tool: "ktlint",
      reportPath,
      reportFormat: "checkstyle-xml",
    }, {
      run: fakeRun(root, reportPath, checkstyle, 0, (file, args) => {
        assert.equal(file, process.platform === "win32" ? "gradlew.bat" : "./gradlew");
        assert.deepEqual(args, ["ktlintCheck"]);
      }),
    });

    assert.equal(result.passed, false);
    assert.equal(result.failure?.category, "style");
    assert.equal(result.findingCount, 1);
    assert.deepEqual(result.findings, [{
      ruleId: "standard:indent",
      severity: "error",
      file: "src/Example.kt",
      line: 12,
      column: 4,
      message: "Unexpected indentation",
    }]);
  });
});

test("explicit Gradle tasks can produce successful reports or an execution failure", async () => {
  await withProject(async (root) => {
    const reportPath = "build/reports/custom/analysis.sarif";
    const cleanReport = JSON.stringify({ runs: [{ results: [] }] });
    const result = await runKotlinAnalysis({
      projectPath: root,
      tool: "gradle-task",
      task: ":shared:qualityCheck",
      category: "analysis",
      reportPath,
      reportFormat: "sarif",
    }, { run: fakeRun(root, reportPath, cleanReport, 0, (_file, args) => assert.deepEqual(args, [":shared:qualityCheck"])) });

    assert.equal(result.passed, true);
    assert.equal(result.failure, null);
    assert.equal(result.findingCount, 0);

    const failed = await runKotlinAnalysis({
      projectPath: root,
      tool: "gradle-task",
      task: "qualityCheck",
      category: "analysis",
      reportPath: "build/reports/custom/missing.sarif",
      reportFormat: "sarif",
    }, { run: async () => output(2) });
    assert.equal(failed.failure?.category, "execution");
    assert.equal(failed.failure?.code, "report-missing");
  });
});

test("Kotlin analysis returns execution failures for launch, timeout, stale, and malformed reports", async () => {
  await withProject(async (root) => {
    const reportPath = "build/reports/detekt.sarif";
    const options = { projectPath: root, tool: "detekt" as const, reportPath, reportFormat: "sarif" as const };
    const missingTool = await runKotlinAnalysis(options, { run: async () => ({ ...output(127), launchErrorCode: "ENOENT" }) });
    assert.equal(missingTool.failure?.category, "execution");
    assert.equal(missingTool.failure?.code, "tool-not-found");

    const timedOut = await runKotlinAnalysis(options, { run: async () => ({ ...output(1), timedOut: true }) });
    assert.equal(timedOut.failure?.category, "execution");
    assert.equal(timedOut.failure?.code, "timeout");

    await mkdir(join(root, "build", "reports"), { recursive: true });
    await writeFile(join(root, reportPath), sarifFinding);
    const stale = await runKotlinAnalysis(options, { run: async () => output(1) });
    assert.equal(stale.failure?.category, "execution");
    assert.equal(stale.failure?.code, "report-not-updated");
    assert.deepEqual(stale.findings, []);

    const malformed = await runKotlinAnalysis(options, {
      run: async () => { await writeFile(join(root, reportPath), "<!DOCTYPE report><checkstyle/>"); return output(0); },
    });
    assert.equal(malformed.failure?.category, "execution");
    assert.equal(malformed.failure?.code, "report-invalid");
  });
});

test("invalid report paths and task/category selections are rejected before execution", async () => {
  await withProject(async (root) => {
    let calls = 0;
    const run = async () => { calls++; return output(0); };
    await assert.rejects(runKotlinAnalysis({
      projectPath: root,
      tool: "gradle-task",
      category: "style",
      task: "format",
      reportPath: "../outside.sarif",
      reportFormat: "sarif",
    }, { run }), /inside the project/u);
    await assert.rejects(runKotlinAnalysis({
      projectPath: root,
      tool: "gradle-task",
      task: "qualityCheck;rm",
      category: "analysis",
      reportPath: "build/report.sarif",
      reportFormat: "sarif",
    }, { run }), /Gradle task path/u);
    await assert.rejects(runKotlinAnalysis({
      projectPath: root,
      tool: "ktlint",
      category: "analysis",
      reportPath: "build/report.sarif",
      reportFormat: "sarif",
    }, { run }), /ktlint results must use the style category/u);
    assert.equal(calls, 0);
  });
});
