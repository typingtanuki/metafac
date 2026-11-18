import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

const MAX_CONTEXT_FILE_BYTES = 2 * 1024 * 1024;
export type AgentContextInput = Readonly<{ path: string; required?: boolean }>;
export type AgentContextManifest = Readonly<{
  version: 1;
  inputs: readonly Readonly<{ path: string; required: boolean; status: "available" | "missing"; sha256?: string }>[];
}>;
export type AgentContextFreshness = Readonly<{
  status: "current" | "stale" | "incomplete";
  inputs: readonly Readonly<{ path: string; status: "current" | "changed" | "missing" }>[];
}>;

function inside(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === "" || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
}

async function inputDigest(root: string, selectedPath: string): Promise<string | undefined> {
  const absolutePath = resolve(root, selectedPath);
  if (!inside(root, absolutePath)) throw new Error(`Agent context path escapes repository: ${selectedPath}`);
  try {
    const actualPath = await realpath(absolutePath);
    if (!inside(root, actualPath)) throw new Error(`Agent context path escapes repository: ${selectedPath}`);
    const info = await lstat(actualPath);
    if (!info.isFile() || info.size > MAX_CONTEXT_FILE_BYTES) throw new Error(`Agent context file is not a bounded regular file: ${selectedPath}`);
    const bytes = await readFile(actualPath);
    return createHash("sha256").update(bytes).digest("hex");
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

/** Snapshots declared repository context by path and digest; file contents are never returned or persisted. */
export async function createAgentContextManifest(repositoryPath: string, inputs: readonly AgentContextInput[]): Promise<AgentContextManifest> {
  if (typeof repositoryPath !== "string" || !repositoryPath.trim()) throw new Error("Agent context repository path is required");
  const root = await realpath(resolve(repositoryPath));
  const seen = new Set<string>();
  const manifestInputs = [];
  for (const input of inputs) {
    if (!input.path?.trim() || isAbsolute(input.path) || input.path.split(/[\\/]/).includes("..") || seen.has(input.path)) throw new Error("Agent context paths must be unique repository-relative paths");
    seen.add(input.path);
    const sha256 = await inputDigest(root, input.path);
    manifestInputs.push(Object.freeze({ path: input.path, required: input.required ?? true, status: sha256 ? "available" as const : "missing" as const, ...(sha256 ? { sha256 } : {}) }));
  }
  return Object.freeze({ version: 1, inputs: Object.freeze(manifestInputs) });
}

/** Rechecks declared inputs and surfaces missing or changed context instead of claiming full context. */
export async function checkAgentContextFreshness(repositoryPath: string, manifest: AgentContextManifest): Promise<AgentContextFreshness> {
  if (manifest.version !== 1 || !Array.isArray(manifest.inputs)) throw new Error("Unsupported or malformed agent context manifest");
  if (typeof repositoryPath !== "string" || !repositoryPath.trim()) throw new Error("Agent context repository path is required");
  const root = await realpath(resolve(repositoryPath));
  const inputs: AgentContextFreshness["inputs"][number][] = [];
  for (const input of manifest.inputs) {
    const current = await inputDigest(root, input.path);
    const status = !current ? "missing" as const : input.status === "available" && current === input.sha256 ? "current" as const : "changed" as const;
    inputs.push(Object.freeze({ path: input.path, status }));
  }
  const incomplete = manifest.inputs.some((input, index) => input.required && (input.status === "missing" || inputs[index]?.status !== "current"));
  const stale = inputs.some((input) => input.status === "changed");
  return Object.freeze({ status: stale ? "stale" : incomplete ? "incomplete" : "current", inputs: Object.freeze(inputs) });
}
