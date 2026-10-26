import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";

const execFileAsync = promisify(execFile);
const cli = join(process.cwd(), "src", "index.ts");
const tsx = createRequire(import.meta.url).resolve("tsx");

async function invokeCli(runsDirectory: string, ...args: string[]) {
  try {
    const result = await execFileAsync(process.execPath, ["--import", tsx, cli, ...args], {
      env: { ...process.env, SOFTWARE_FACTORY_RUNS_DIR: runsDirectory },
    });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const result = error as NodeJS.ErrnoException & { code?: number; stdout?: string; stderr?: string };
    return { code: typeof result.code === "number" ? result.code : 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  }
}

async function invokeCliAt(cwd: string, runsDirectory: string, ...args: string[]) {
  try {
    const result = await execFileAsync(process.execPath, ["--import", tsx, cli, ...args], {
      cwd,
      env: { ...process.env, SOFTWARE_FACTORY_RUNS_DIR: runsDirectory },
    });
    return { code: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const result = error as NodeJS.ErrnoException & { code?: number; stdout?: string; stderr?: string };
    return { code: typeof result.code === "number" ? result.code : 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  }
}

async function makeRunsDirectory() {
  const directory = await mkdtemp(join(tmpdir(), "factory-cli-"));
  for (let index = 1; index <= 3; index++) {
    const id = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
    await writeFile(join(directory, `${id}.json`), `${JSON.stringify({
      id,
      workflowName: `Workflow ${index}`,
      startedAt: new Date(index * 1000).toISOString(),
      finishedAt: new Date(index * 1000 + 10).toISOString(),
      status: "succeeded",
      steps: [],
      metadata: {},
    })}\n`);
  }
  return directory;
}

test("prime CLI prints workflow authoring context without changing run history", async () => {
  const directory = await mkdtemp(join(tmpdir(), "factory-cli-prime-"));
  try {
    const before = await readdir(directory);
    const result = await invokeCli(directory, "prime");
    assert.equal(result.code, 0);
    assert.match(result.stdout, /Metafac workflow authoring context/);
    assert.match(result.stdout, /pnpm workflow/);
    assert.match(result.stdout, /Check clean repository/);
    assert.match(result.stdout, /metafac\/workflow\/runner/);
    assert.match(result.stdout, /preceded on every reachable path by the selector for the role it reads/);
    assert.deepEqual(await readdir(directory), before);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("custom TypeScript workflows can be checked and run from a repository", async () => {
  const root = await mkdtemp(join(tmpdir(), "factory-cli-custom-"));
  const runsDirectory = join(root, "runs");
  try {
    await execFileAsync("git", ["init", "-q"], { cwd: root });
    const initialized = await invokeCliAt(root, runsDirectory, "init");
    assert.equal(initialized.code, 0, initialized.stderr);
    await writeFile(join(root, "custom.ts"), `import { validateWorkflow } from "metafac/workflow/runner";\nexport const workflow = { name: "CLI custom", description: "A test workflow", startStep: "Done", steps: [{ name: "Done", description: "Complete", action: { name: "Complete", description: "Complete", execute({ repositoryPath }) { if (repositoryPath !== process.cwd()) throw new Error("Wrong repository path"); } } }] };\nvalidateWorkflow(workflow);\n`);
    const beforeCheck = (await readdir(root)).sort();
    const checked = await invokeCliAt(root, runsDirectory, "check", "custom.ts");
    assert.equal(checked.code, 0, checked.stderr);
    assert.match(checked.stdout, /Workflow "CLI custom" is valid/);
    assert.deepEqual((await readdir(root)).sort(), beforeCheck);

    const run = await invokeCliAt(root, runsDirectory, "run", "custom.ts");
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stdout, /Workflow completed/);
    assert.equal((await readdir(runsDirectory)).length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("history CLI shows recent runs and honors default and explicit limits", async () => {
  const directory = await makeRunsDirectory();
  try {
    const recent = await invokeCli(directory, "history");
    assert.equal(recent.code, 0);
    assert.match(recent.stdout, /Workflow 3/);
    assert.match(recent.stdout, /Workflow 1/);

    const limited = await invokeCli(directory, "history", "2");
    assert.equal(limited.code, 0);
    assert.match(limited.stdout, /Workflow 3/);
    assert.match(limited.stdout, /Workflow 2/);
    assert.doesNotMatch(limited.stdout, /Workflow 1/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("history gives manual recovery guidance after non-Beads task closure fails", async () => {
  const directory = await mkdtemp(join(tmpdir(), "factory-cli-recovery-"));
  const id = "00000000-0000-4000-8000-000000000042";
  try {
    await writeFile(join(directory, `${id}.json`), `${JSON.stringify({
      id, workflowName: "Implement feature", startedAt: new Date(1000).toISOString(), status: "failed",
      steps: [], metadata: { taskTrackerProvider: "jira", taskTrackerId: "PROJ-42", commitId: "abc123" },
    })}\n`);
    const result = await invokeCli(directory, "history");
    assert.equal(result.code, 0);
    assert.match(result.stdout, /Jira task closure failed/);
    assert.match(result.stdout, /PROJ-42/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("CLI rejects invalid history limits, show IDs, and metrics selectors", async () => {
  const directory = await mkdtemp(join(tmpdir(), "factory-cli-invalid-"));
  try {
    for (const [args, message] of [
      [["history", "0"], /positive integer/],
      [["history", "invalid"], /positive integer/],
      [["show", "not-a-run-id"], /No workflow run found/],
      [["metrics", "not-a-limit-or-id"], /Usage:.*metrics/],
      [["metrics", "0"], /positive integer/],
    ] as const) {
      const result = await invokeCli(directory, ...args);
      assert.equal(result.code, 1, args.join(" "));
      assert.match(result.stderr, message, args.join(" "));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
