import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { availableWorkflows } from "../workflow/catalog.js";
import type { RegisteredWorkflow } from "../workflow/types.js";

export const METAFAC_CONFIG_FILE = ".metafac.json";
export type MetafacConfig = { version: 1; workflow: string };

export function parseMetafacConfig(value: unknown, workflows: readonly RegisteredWorkflow[] = availableWorkflows): MetafacConfig {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Configuration must be a JSON object");
  const config = value as Record<string, unknown>;
  if (config.version !== 1) throw new Error("Unsupported metafac configuration version; expected version 1");
  if (typeof config.workflow !== "string" || !workflows.some((workflow) => workflow.name === config.workflow)) {
    throw new Error("Configuration must select a workflow registered by this metafac version");
  }
  if (Object.keys(config).some((key) => key !== "version" && key !== "workflow")) {
    throw new Error("Configuration contains unsupported fields");
  }
  return { version: 1, workflow: config.workflow };
}

export async function readMetafacConfig(repositoryPath: string, workflows: readonly RegisteredWorkflow[] = availableWorkflows): Promise<MetafacConfig> {
  let data: unknown;
  try { data = JSON.parse(await readFile(join(repositoryPath, METAFAC_CONFIG_FILE), "utf8")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`No ${METAFAC_CONFIG_FILE} found; metafac init installs agent guidance but no longer creates workflow configuration; use \"metafac run <workflow.ts>\" for a custom workflow`);
    if (error instanceof SyntaxError) throw new Error(`${METAFAC_CONFIG_FILE} contains invalid JSON`);
    throw new Error(`Could not read ${METAFAC_CONFIG_FILE}`);
  }
  return parseMetafacConfig(data, workflows);
}
