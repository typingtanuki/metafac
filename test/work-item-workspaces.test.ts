import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { after, test } from "node:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  createWorkItemWorkspace,
  removeWorkItemWorkspace,
  runWorkItemWorkspaceCommand,
} from "../src/integrations/work-item-workspaces.js";

const execFileAsync = promisify(execFile);
const testRoot = await mkdtemp(join(tmpdir(), "metafac-workspaces-test-"));
const repositoryPath = join(testRoot, "source");
const workspaceRoot = join(testRoot, "isolated");
await mkdir(repositoryPath);
await execFileAsync("git", ["init", repositoryPath]);
await execFileAsync("git", ["config", "user.name", "Metafac Test"], { cwd: repositoryPath });
await execFileAsync("git", ["config", "user.email", "metafac@example.test"], { cwd: repositoryPath });
await writeFile(join(repositoryPath, "source.txt"), "source version\n");
await execFileAsync("git", ["add", "source.txt"], { cwd: repositoryPath });
await execFileAsync("git", ["commit", "-m", "initial"], { cwd: repositoryPath });
after(async () => rm(testRoot, { recursive: true, force: true }));

const firstId = "123e4567-e89b-42d3-a456-426614174000";
const secondId = "123e4567-e89b-42d3-a456-426614174001";

async function create(id: string) {
  return createWorkItemWorkspace({ repositoryPath, workItemId: id, workspaceRoot });
}

test("each work item gets an independent Git workspace", async () => {
  const first = await create(firstId);
  const second = await create(secondId);
  assert.notEqual(first.workspacePath, second.workspacePath);
  assert.equal(first.baseCommit, second.baseCommit);
  await writeFile(join(first.workspacePath, "source.txt"), "first item changed this\n");
  assert.equal(await readFile(join(second.workspacePath, "source.txt"), "utf8"), "source version\n");
  assert.equal(await readFile(join(repositoryPath, "source.txt"), "utf8"), "source version\n");
  await assert.rejects(create(firstId), /Workspace already exists/);
  await assert.rejects(runWorkItemWorkspaceCommand({
    ...first,
    workspacePath: second.workspacePath,
  }, { image: "node:22", command: ["npm", "test"], provider: "docker" }, {
    container: { run: async () => { throw new Error("must not execute a forged workspace handle"); } },
  }), /does not match its per-item workspace location/);
});

test("workspace commands apply resource, network, mount, and credential limits", async () => {
  const workspace = await create("123e4567-e89b-42d3-a456-426614174003");
  const tokenName = "METAFAC_WORKSPACE_TEST_TOKEN";
  const tokenValue = "must-not-appear-in-container-arguments";
  const previousToken = process.env[tokenName];
  process.env[tokenName] = tokenValue;
  try {
    let args: string[] = [];
    const result = await runWorkItemWorkspaceCommand(workspace, {
      image: "node:22",
      command: ["npm", "test", "--", "target"],
      provider: "docker",
      memoryMb: 512,
      cpuCount: 1,
      pidsLimit: 64,
      environmentCredentials: [tokenName],
    }, { container: { run: async (_file, actualArgs) => {
      args = actualArgs;
      return { exitCode: 0 };
    } } });
    assert.equal(result.passed, true);
    assert.ok(args.includes("--network") && args[args.indexOf("--network") + 1] === "none");
    assert.ok(args.includes("--memory") && args[args.indexOf("--memory") + 1] === "512m");
    assert.ok(args.includes("--cpus") && args[args.indexOf("--cpus") + 1] === "1");
    assert.ok(args.includes("--pids-limit") && args[args.indexOf("--pids-limit") + 1] === "64");
    assert.ok(args.includes(`type=bind,source=${workspace.workspacePath.replaceAll("\\", "/")},target=/workspace`));
    assert.ok(args.includes("--read-only"));
    assert.ok(args.some((argument, index) => argument === "--env" && args[index + 1] === tokenName));
    assert.equal(args.includes(tokenValue), false);
  } finally {
    if (previousToken === undefined) delete process.env[tokenName];
    else process.env[tokenName] = previousToken;
  }
});

test("workspace deletion requires host authorization", async () => {
  const workspace = await create("123e4567-e89b-42d3-a456-426614174004");
  await assert.rejects(removeWorkItemWorkspace(workspace, async () => false), /not authorized/);
  assert.equal(await readFile(join(workspace.workspacePath, "source.txt"), "utf8"), "source version\n");
  await removeWorkItemWorkspace(workspace, async (request) => request.workItemId === workspace.workItemId);
  await assert.rejects(readFile(workspace.workspacePath), { code: "ENOENT" });
});
