import { confirm, select } from "@inquirer/prompts";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { access, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { availableWorkflows } from "../workflow/catalog.js";
import type { RegisteredWorkflow } from "../workflow/types.js";
import { METAFAC_CONFIG_FILE, parseMetafacConfig } from "./config.js";

const execFileAsync = promisify(execFile);
type InitOptions = {
  cwd?: string;
  workflows?: readonly RegisteredWorkflow[];
  selectWorkflow?: (workflows: readonly RegisteredWorkflow[]) => Promise<string>;
  confirmOverwrite?: () => Promise<boolean>;
  repositoryRoot?: (cwd: string) => Promise<string>;
};

export async function findRepositoryRoot(cwd: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { windowsHide: true });
    return stdout.trim();
  } catch {
    throw new Error("Run `metafac init` inside a Git repository");
  }
}

async function chooseWorkflow(workflows: readonly RegisteredWorkflow[]): Promise<string> {
  return select({
    message: "Choose a workflow for this repository",
    choices: workflows.map(({ name, description }) => ({ name, value: name, description })),
  });
}

export async function initializeRepository(options: InitOptions = {}): Promise<{ configPath: string; workflow: string } | undefined> {
  const workflows = options.workflows ?? availableWorkflows;
  if (!workflows.length) throw new Error("No workflows are registered in this metafac version");
  const repositoryPath = await (options.repositoryRoot ?? findRepositoryRoot)(resolve(options.cwd ?? process.cwd()));
  const configPath = join(repositoryPath, METAFAC_CONFIG_FILE);
  let exists = false;
  try { await access(configPath); exists = true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (exists && !await (options.confirmOverwrite ?? (() => confirm({ message: `${METAFAC_CONFIG_FILE} exists. Replace it?`, default: false })))()) return undefined;

  const workflowName = await (options.selectWorkflow ?? chooseWorkflow)(workflows);
  const config = parseMetafacConfig({ version: 1, workflow: workflowName }, workflows);
  const contents = `${JSON.stringify(config, null, 2)}\n`;
  if (!exists) {
    await writeFile(configPath, contents, { encoding: "utf8", flag: "wx" });
  } else {
    const temporaryPath = join(dirname(configPath), `.${METAFAC_CONFIG_FILE}.${randomUUID()}.tmp`);
    try {
      await writeFile(temporaryPath, contents, { encoding: "utf8", flag: "wx" });
      await rename(temporaryPath, configPath);
    } finally {
      await rm(temporaryPath, { force: true });
    }
  }
  return { configPath, workflow: config.workflow };
}
