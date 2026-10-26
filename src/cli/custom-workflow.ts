import { realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { tsImport } from "tsx/esm/api";
import type { RegisteredWorkflow } from "../workflow/types.js";
import { validateWorkflow } from "../workflow/runner.js";
import { findRepositoryRoot } from "./init.js";

function isWithin(root: string, target: string): boolean {
  const path = relative(root, target);
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

export async function loadRepositoryWorkflow(file: string, cwd = process.cwd()): Promise<{ workflow: RegisteredWorkflow; repositoryPath: string }> {
  const repositoryPath = await realpath(await findRepositoryRoot(cwd));
  if (extname(file) !== ".ts") throw new Error("Custom workflows must be TypeScript files with a .ts extension");
  const requestedPath = resolve(repositoryPath, file);
  if (!isWithin(repositoryPath, requestedPath)) throw new Error("Custom workflow must be inside the current Git repository");

  let workflowPath: string;
  try { workflowPath = await realpath(requestedPath); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`Custom workflow file not found: ${file}`);
    throw new Error(`Could not access custom workflow file: ${file}`);
  }
  if (!isWithin(repositoryPath, workflowPath)) throw new Error("Custom workflow symlinks must resolve inside the current Git repository");
  if (!(await stat(workflowPath)).isFile()) throw new Error(`Custom workflow is not a file: ${file}`);

  let module: Record<string, unknown>;
  try { module = await tsImport(pathToFileURL(workflowPath).href, import.meta.url) as Record<string, unknown>; }
  catch (error) { throw new Error(`Could not load custom workflow ${file}: ${error instanceof Error ? error.message : String(error)}`); }
  const workflow = module.workflow;
  if (!workflow || typeof workflow !== "object" || Array.isArray(workflow)) throw new Error(`Custom workflow ${file} must export a named "workflow" object`);
  try { validateWorkflow(workflow as RegisteredWorkflow); }
  catch (error) { throw new Error(`Invalid custom workflow ${file}: ${error instanceof Error ? error.message : String(error)}`); }
  return { workflow: workflow as RegisteredWorkflow, repositoryPath };
}
