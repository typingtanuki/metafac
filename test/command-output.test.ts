import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test } from "node:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { runLoggedCommand } from "../src/integrations/command-output.js";
import { runGradleTests } from "../src/integrations/gradle-tests.js";
import { createRunGradleTestsAction } from "../src/workflow/actions/gradle-tests.js";

async function project(): Promise<string> { return mkdtemp(join(tmpdir(), "metafac-command-output-")); }
async function initializeRepository(root: string): Promise<void> {
  const git = promisify(execFile);
  await git("git", ["init", "-q"], { cwd: root });
  await git("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "--allow-empty", "-qm", "initialize"], { cwd: root });
}
async function captureStdout<T>(action: () => Promise<T>): Promise<{ value: T; output: string }> {
  let output = "";
  const originalWrite = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => { output += chunk.toString(); return true; }) as typeof process.stdout.write;
  try { return { value: await action(), output }; }
  finally { process.stdout.write = originalWrite; }
}

test("command output is redirected to a file and only the requested tail is reported", async () => {
  const root = await project();
  const outputFiles: string[] = [];
  try {
    const captured = await captureStdout(() => runLoggedCommand({
      file: process.execPath,
      args: ["-e", "console.log('first'); console.error('second'); console.log('third')"],
      cwd: root,
      tailLines: 2,
    }));
    const result = captured.value;
    outputFiles.push(result.outputFile);
    const fullOutput = await readFile(result.outputFile, "utf8");
    assert.equal(result.exitCode, 0);
    assert.equal(result.lineCount, 3);
    assert.equal(result.tail.length, 2);
    assert.match(fullOutput, /first/);
    assert.match(fullOutput, /second/);
    assert.match(fullOutput, /third/);
    assert.ok(result.outputFile.startsWith(tmpdir()));
    assert.match(captured.output, /second\nthird\nFull output: .* \(3 lines\)\. Exit code: 0\n/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await Promise.all(outputFiles.map((file) => rm(dirname(file), { recursive: true, force: true })));
  }
});

test("command runner defaults to the last thirty lines and preserves failing exit status", async () => {
  const root = await project();
  const outputFiles: string[] = [];
  try {
    const output = Array.from({ length: 31 }, (_, index) => `line-${index}`).join("\n");
    const captured = await captureStdout(() => runLoggedCommand({ file: process.execPath, args: ["-e", `process.stdout.write(${JSON.stringify(output)})`], cwd: root }));
    const result = captured.value;
    outputFiles.push(result.outputFile);
    assert.ok(captured.output.startsWith("line-1\n"));
    assert.match(captured.output, /Full output: .* \(31 lines\)\. Exit code: 0/);
    assert.equal(result.exitCode, 0);
    assert.equal(result.lineCount, 31);
    assert.equal(result.tail.length, 30);
    assert.equal(result.tail[0], "line-1");
    assert.equal(result.tail.at(-1), "line-30");

    const failedOutput = await captureStdout(() => runLoggedCommand({ file: process.execPath, args: ["-e", "console.error('failure marker'); process.exitCode = 7"], cwd: root, tailLines: 1 }));
    const failed = failedOutput.value;
    outputFiles.push(failed.outputFile);
    assert.match(failedOutput.output, /failure marker\nFull output: .* \(1 lines\)\. Exit code: 7/);
    assert.equal(failed.exitCode, 7);
    assert.equal(failed.lineCount, 1);
    assert.deepEqual(failed.tail, ["failure marker"]);
    assert.match(await readFile(failed.outputFile, "utf8"), /failure marker/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await Promise.all(outputFiles.map((file) => rm(dirname(file), { recursive: true, force: true })));
  }
});

test("command runner streams output larger than the execFile buffer limit into a quiet retained log", async () => {
  const root = await project();
  let outputFile: string | undefined;
  try {
    const captured = await captureStdout(() => runLoggedCommand({
      file: process.execPath,
      args: ["-e", `process.stdout.write("x".repeat(5 * 1024 * 1024))`],
      cwd: root,
      tailLines: 0,
      printTail: false,
    }));
    outputFile = captured.value.outputFile;
    assert.equal(captured.value.exitCode, 0);
    assert.equal(captured.value.lineCount, 1);
    assert.equal(captured.value.tail.length, 0);
    assert.ok((await stat(outputFile)).size > 4 * 1024 * 1024);
    assert.doesNotMatch(captured.output, /^x/);
    assert.match(captured.output, /Full output: .* \(1 lines\)\. Exit code: 0/);
  } finally {
    await rm(root, { recursive: true, force: true });
    if (outputFile) await rm(dirname(outputFile), { recursive: true, force: true });
  }
});

// Exercises actual OS child termination; fake timers cannot control a spawned process.
test("command runner force-terminates timed-out processes that ignore SIGTERM", { skip: process.platform === "win32" }, async () => {
  const root = await project();
  let outputFile: string | undefined;
  try {
    const captured = await captureStdout(() => runLoggedCommand({
      file: process.execPath,
      args: ["-e", "console.log('started'); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"],
      cwd: root,
      timeoutMs: 250,
      printTail: false,
    }));
    outputFile = captured.value.outputFile;
    assert.equal(captured.value.timedOut, true);
    assert.equal(captured.value.exitCode, 124);
    assert.match(await readFile(outputFile, "utf8"), /started/);
    assert.match(await readFile(outputFile, "utf8"), /Command timed out after 250 ms/);
    assert.match(captured.output, /Full output: .* Exit code: 124/);
  } finally {
    await rm(root, { recursive: true, force: true });
    if (outputFile) await rm(dirname(outputFile), { recursive: true, force: true });
  }
});

test("Gradle tests prefer the project wrapper and retain the requested output limit", async () => {
  const root = await project();
  try {
    await writeFile(join(root, process.platform === "win32" ? "gradlew.bat" : "gradlew"), "");
    const result = await runGradleTests({ projectPath: root, tailLines: 5 }, { run: async (options) => {
      assert.equal(options.file, process.platform === "win32" ? process.env.ComSpec ?? "cmd.exe" : "./gradlew");
      assert.deepEqual(options.args, process.platform === "win32" ? ["/d", "/s", "/c", '"gradlew.bat test"'] : ["test"]);
      assert.equal(options.cwd, root);
      assert.equal(options.tailLines, 5);
      return { exitCode: 0, outputFile: join(root, "output.log"), lineCount: 1, tail: ["passed"] };
    } });
    assert.equal(result.exitCode, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Gradle workflow action fails on nonzero exit and points to the full log", async () => {
  const root = await project();
  await initializeRepository(root);
  const action = createRunGradleTestsAction({ run: async () => ({ exitCode: 9, outputFile: join(root, "output.log"), lineCount: 12, tail: ["failed"] }) });

  try {
    await assert.rejects(Promise.resolve(action.run({ projectPath: root }, {})), /Gradle tests failed \(exit code 9\).*output\.log \(12 lines\)/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Gradle action rejects a successful test run that changes source", async () => {
  const root = await project();
  await initializeRepository(root);
  try {
    const action = createRunGradleTestsAction({ run: async () => {
      await writeFile(join(root, "modified.kt"), "changed\n");
      return { exitCode: 0, outputFile: join(root, "output.log"), lineCount: 0, tail: [] };
    } });
    await assert.rejects(Promise.resolve(action.run({ projectPath: root }, {})), /Source tree changed during execution/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test("Gradle step logs a bounded summary and fails when its wrapper exits nonzero", { skip: process.platform === "win32" }, async () => {
  const root = await project();
  await initializeRepository(root);
  const wrapper = join(root, "gradlew");
  let printed = "";
  try {
    await writeFile(wrapper, "#!/usr/bin/env node\nconsole.log('Gradle stdout');\nconsole.error('Gradle stderr');\nprocess.exitCode = 4;\n", { mode: 0o755 });
    const action = createRunGradleTestsAction();
    const captured = await captureStdout(async () => {
      await assert.rejects(Promise.resolve(action.run({ projectPath: root }, {})), /Gradle tests failed \(exit code 4\)/);
    });
    printed = captured.output;
    assert.match(printed, /Gradle stdout\nGradle stderr\nFull output: .* \(2 lines\)\. Exit code: 4/);
  } finally {
    const outputFile = printed.match(/Full output: (.+) \(2 lines\)\. Exit code: 4/)?.[1];
    if (outputFile) await rm(dirname(outputFile), { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
});
