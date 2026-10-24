import { execFile } from "node:child_process";
import { access, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { Action, Step } from "../workflow/types.js";
import { processDiagnostics } from "./process-diagnostics.js";

const execFileAsync = promisify(execFile);
const MAX_TIMEOUT_MS = 300_000;
export const LINTER_RESULT = "linterResult";
export type LinterTool = "eslint" | "biome" | "ktlint" | "prettier";
export type LinterOptions = { projectPath: string; tool?: LinterTool; timeoutMs?: number };
export type LintResult = { tool: LinterTool; passed: boolean; exitCode: number; summary: string };
export type LinterRuntime = { run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<{ exitCode: number; stdout?: string; stderr?: string }> };

async function exists(path: string): Promise<boolean> { try { await access(path); return true; } catch { return false; } }
async function packageJson(root: string): Promise<Record<string, any>> {
  try { return JSON.parse(await readFile(join(root, "package.json"), "utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw new Error("Could not parse project package.json"); }
}
export async function detectLinters(projectPath: string): Promise<LinterTool[]> {
  const root = resolve(projectPath);
  const pkg = await packageJson(root);
  const files = await readdir(root);
  const found: LinterTool[] = [];
  if (files.some((file) => /^eslint\.config\./.test(file) || /^\.eslintrc/.test(file)) || pkg.devDependencies?.eslint || pkg.dependencies?.eslint) found.push("eslint");
  if (files.some((file) => /^biome\.jsonc?$/.test(file)) || pkg.devDependencies?.["@biomejs/biome"] || pkg.dependencies?.["@biomejs/biome"]) found.push("biome");
  if (files.some((file) => /^\.prettierrc/.test(file) || /^prettier\.config\./.test(file)) || pkg.devDependencies?.prettier || pkg.dependencies?.prettier) found.push("prettier");
  const gradlePath = await exists(join(root, "build.gradle.kts")) ? join(root, "build.gradle.kts") : join(root, "build.gradle");
  const gradleConfig = await readFile(gradlePath, "utf8").catch(() => "");
  if (files.some((file) => /^\.ktlint/.test(file)) || /ktlint/i.test(gradleConfig)) found.push("ktlint");
  return found;
}
export async function detectLinter(projectPath: string): Promise<LinterTool> {
  const found = await detectLinters(projectPath);
  if (found.length === 0) throw new Error("No supported linter detected; configure a linter or pass tool explicitly");
  if (found.length > 1) throw new Error(`Multiple linters detected (${found.join(", ")}); select one explicitly`);
  return found[0];
}

async function run(file: string, args: string[], cwd: string, timeoutMs: number) {
  try {
    const result = await execFileAsync(file, args, { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const details = error as NodeJS.ErrnoException & { code?: number | string; killed?: boolean; stdout?: string; stderr?: string };
    if (details.killed) throw new Error("Linter timed out");
    if (details.code === "ENOENT") throw new Error(`${file} is not installed`);
    return { exitCode: typeof details.code === "number" ? details.code : 1, stdout: details.stdout ?? "", stderr: details.stderr ?? "" };
  }
}
const TOOL_ARGS: Record<LinterTool, string[]> = {
  eslint: ["exec", "--offline", "--", "eslint", "."],
  biome: ["exec", "--offline", "--", "biome", "lint", "."],
  ktlint: [".", "--reporter=plain"],
  prettier: ["exec", "--offline", "--", "prettier", "--check", "."],
};
function validate(options: LinterOptions): { root: string; timeout: number } {
  if (!options.projectPath?.trim()) throw new Error("Project path is required");
  const timeout = options.timeoutMs ?? 30_000;
  if (!Number.isInteger(timeout) || timeout < 1000 || timeout > MAX_TIMEOUT_MS) throw new Error(`Linter timeout must be between 1000 and ${MAX_TIMEOUT_MS} milliseconds`);
  return { root: resolve(options.projectPath), timeout };
}
export async function runLinter(options: LinterOptions, runtime: LinterRuntime = {}): Promise<LintResult> {
  const { root, timeout } = validate(options);
  const tool = options.tool ?? await detectLinter(root);
  const binary = tool === "ktlint" ? "ktlint" : "npm";
  const args = tool === "ktlint" ? TOOL_ARGS.ktlint : TOOL_ARGS[tool];
  const result = await (runtime.run ?? run)(binary, args, root, timeout);
  return { tool, passed: result.exitCode === 0, exitCode: result.exitCode, summary: result.exitCode === 0 ? `${tool} passed` : `${tool} reported issues (exit ${result.exitCode})${processDiagnostics(result)}` };
}
export const lintProjectAction: Action<LinterOptions> = { name: "Lint project", description: "Selects the project's configured linter or an explicitly selected tool and checks without modifying files.", async execute(options) { options.context.metadata.set(LINTER_RESULT, await runLinter({ ...options, projectPath: options.projectPath ?? "" })); } };
export const lintProjectStep: Step<LinterOptions> = { name: "Lint project", description: "Runs a non-mutating lint check using the detected project tool.", action: lintProjectAction };
