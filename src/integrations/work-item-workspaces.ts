import { execFile } from "node:child_process";
import { mkdir, lstat, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { runContainerCheck, type ContainerProvider, type ContainerRuntime } from "./container-check.js";

const execFileAsync = promisify(execFile);
const MAX_GIT_OUTPUT_BYTES = 1024 * 1024;
const GIT_TIMEOUT_MS = 60_000;
const ownerSchema = z.object({
  version: z.literal(1),
  workItemId: z.uuid(),
  repositoryPath: z.string().min(1),
  workspaceRoot: z.string().min(1),
  workspacePath: z.string().min(1),
  baseCommit: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i),
}).strict();
export type WorkItemWorkspace = z.infer<typeof ownerSchema>;
export type CreateWorkItemWorkspaceOptions = {
  repositoryPath: string;
  workItemId: string;
  baseRef?: string;
  workspaceRoot?: string;
};
export type WorkspaceCommandOptions = {
  image: string;
  command: string[];
  provider?: ContainerProvider;
  timeoutMs?: number;
  network?: "none" | "bridge";
  memoryMb?: number;
  cpuCount?: number;
  pidsLimit?: number;
  environmentCredentials?: string[];
};
export type WorkspaceRemovalRequest = Readonly<{
  workItemId: string;
  repositoryPath: string;
  workspacePath: string;
}>;
export type WorkspaceRemovalAuthorizer = (request: WorkspaceRemovalRequest) => Promise<boolean>;
export type WorkItemWorkspaceRuntime = { container?: ContainerRuntime };

async function git(repositoryPath: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd: repositoryPath,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: MAX_GIT_OUTPUT_BYTES,
      windowsHide: true,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null" },
    });
    return stdout.trim();
  } catch (error) {
    throw new Error(`Git workspace operation failed (${args[0]}); inspect the repository and workspace before retrying`, { cause: error });
  }
}

async function privateDirectory(path: string): Promise<string> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const canonical = await realpath(path);
  const details = await stat(canonical);
  if (!details.isDirectory()) throw new Error("Workspace root must be a directory");
  if (process.platform !== "win32" && (details.mode & 0o077) !== 0) {
    throw new Error("Workspace root must not be accessible to group or other users");
  }
  if (canonical.includes(",")) throw new Error("Workspace root cannot contain commas");
  return canonical;
}

function ownerPath(root: string, workItemId: string): string {
  return join(root, ".owners", `${workItemId}.json`);
}

async function verifyWorkspace(value: WorkItemWorkspace): Promise<WorkItemWorkspace> {
  const workspace = ownerSchema.parse(value);
  const root = await realpath(workspace.workspaceRoot);
  const workspacePath = join(root, workspace.workItemId);
  if (workspace.workspaceRoot !== root || workspace.workspacePath !== workspacePath) {
    throw new Error("Workspace handle does not match its per-item workspace location");
  }
  const rootStat = await stat(root);
  if (process.platform !== "win32" && (rootStat.mode & 0o077) !== 0) {
    throw new Error("Workspace root permissions are no longer private");
  }
  const pathStat = await lstat(workspacePath);
  if (!pathStat.isDirectory() || pathStat.isSymbolicLink() || await realpath(workspacePath) !== workspacePath) {
    throw new Error("Work-item workspace is missing or is not a real directory");
  }
  const stored = ownerSchema.parse(JSON.parse(await readFile(ownerPath(root, workspace.workItemId), "utf8")));
  if (JSON.stringify(stored) !== JSON.stringify(workspace)) throw new Error("Workspace ownership record does not match the requested work item");
  return workspace;
}

/** Creates a private, independent local Git clone for one work item. */
export async function createWorkItemWorkspace(options: CreateWorkItemWorkspaceOptions): Promise<WorkItemWorkspace> {
  const workItemId = z.uuid().parse(options.workItemId);
  if (!options.repositoryPath?.trim()) throw new Error("Repository path is required");
  const repositoryPath = await realpath(resolve(options.repositoryPath));
  const repositoryRoot = await git(repositoryPath, ["rev-parse", "--show-toplevel"]);
  const canonicalRepository = await realpath(repositoryRoot);
  if (canonicalRepository !== repositoryPath) throw new Error("repositoryPath must be the Git repository root");
  const baseRef = options.baseRef ?? "HEAD";
  if (typeof baseRef !== "string" || !baseRef.trim() || baseRef.includes("\0")) throw new Error("baseRef must identify a Git commit");
  const baseCommit = await git(repositoryPath, ["rev-parse", "--verify", "--end-of-options", `${baseRef}^{commit}`]);
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(baseCommit)) throw new Error("Git returned an invalid workspace commit");
  const configuredRoot = options.workspaceRoot ?? process.env.SOFTWARE_FACTORY_WORKSPACES_DIR ?? join(homedir(), ".software-factory", "workspaces");
  if (!configuredRoot.trim()) throw new Error("workspaceRoot must be a non-empty path");
  const workspaceRoot = await privateDirectory(resolve(configuredRoot));
  const workspacePath = join(workspaceRoot, workItemId);
  const owners = await privateDirectory(join(workspaceRoot, ".owners"));
  const ownerFile = join(owners, `${workItemId}.json`);
  const workspace: WorkItemWorkspace = ownerSchema.parse({
    version: 1,
    workItemId,
    repositoryPath,
    workspaceRoot,
    workspacePath,
    baseCommit,
  });
  await writeFile(ownerFile, `${JSON.stringify(workspace)}\n`, { mode: 0o600, flag: "wx" }).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`Workspace already exists for work item ${workItemId}`);
    throw error;
  });
  try {
    await git(repositoryPath, ["clone", "--no-hardlinks", "--", repositoryPath, workspacePath]);
    await git(workspacePath, ["checkout", "--force", "--detach", baseCommit]);
    if (await git(workspacePath, ["rev-parse", "HEAD"]) !== baseCommit) {
      throw new Error("Workspace checkout does not match the selected base commit");
    }
    return workspace;
  } catch (error) {
    await rm(workspacePath, { recursive: true, force: true });
    await rm(ownerFile, { force: true });
    throw error;
  }
}

/** Runs a command in only this work item's writable container mount; isolation is always enabled. */
export async function runWorkItemWorkspaceCommand(
  workspaceValue: WorkItemWorkspace,
  options: WorkspaceCommandOptions,
  runtime: WorkItemWorkspaceRuntime = {},
) {
  const workspace = await verifyWorkspace(workspaceValue);
  const result = await runContainerCheck({
    repositoryPath: workspace.workspacePath,
    image: options.image,
    command: options.command,
    ...(options.provider ? { provider: options.provider } : {}),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    isolation: {
      network: options.network ?? "none",
      memoryMb: options.memoryMb ?? 2048,
      cpuCount: options.cpuCount ?? 2,
      pidsLimit: options.pidsLimit ?? 256,
      workspaceWritable: true,
      environmentCredentials: options.environmentCredentials ?? [],
    },
  }, runtime.container);
  await verifyWorkspace(workspace);
  return result;
}

/** Removes only an owned workspace after host authorization; uncommitted changes are discarded. */
export async function removeWorkItemWorkspace(
  workspaceValue: WorkItemWorkspace,
  authorize: WorkspaceRemovalAuthorizer,
): Promise<void> {
  const workspace = await verifyWorkspace(workspaceValue);
  const allowed = await authorize({
    workItemId: workspace.workItemId,
    repositoryPath: workspace.repositoryPath,
    workspacePath: workspace.workspacePath,
  });
  if (allowed !== true) throw new Error("Workspace removal was not authorized");
  await verifyWorkspace(workspace);
  await rm(workspace.workspacePath, { recursive: true, force: false });
  await rm(ownerPath(workspace.workspaceRoot, workspace.workItemId), { force: false });
}
