import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { Action, Step } from "../workflow/types.js";
import { processDiagnostics } from "./process-diagnostics.js";

const execFileAsync = promisify(execFile);
const MAX_TIMEOUT_MS = 300_000;
export const COMPILER_RESULT = "compilerResult";
export type CompilerTool = "tsc" | "javac" | "gradle";
export type CompilerOptions = { projectPath: string; compiler?: CompilerTool; timeoutMs?: number };
export type CompileResult = { compiler: CompilerTool; passed: boolean; exitCode: number; summary: string };
export type CompilerRuntime = { run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<{ exitCode: number; stdout?: string; stderr?: string }> };
async function exists(path: string): Promise<boolean> { try { await stat(path); return true; } catch { return false; } }
export async function detectCompiler(projectPath: string): Promise<CompilerTool> {
  const root = resolve(projectPath);
  const gradle = await exists(join(root, "build.gradle")) || await exists(join(root, "build.gradle.kts"));
  if (gradle) return "gradle";
  if (await exists(join(root, "tsconfig.json"))) return "tsc";
  if (await javaFiles(root).then((files) => files.length > 0)) return "javac";
  throw new Error("No supported build configuration detected; configure Gradle, tsconfig.json, or Java sources, or pass compiler explicitly");
}
async function javaFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  const ignored = new Set([".git", "node_modules", "build", "target", ".gradle", ".idea"]);
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || (entry.isDirectory() && ignored.has(entry.name))) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile() && entry.name.endsWith(".java")) files.push(path);
    }
  }
  await walk(root);
  return files.sort();
}
async function run(file: string, args: string[], cwd: string, timeoutMs: number) {
  try {
    const result = await execFileAsync(file, args, { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const details = error as NodeJS.ErrnoException & { code?: number | string; killed?: boolean; stdout?: string; stderr?: string };
    if (details.killed) throw new Error("Compilation timed out");
    if (details.code === "ENOENT") throw new Error(`${file} is not installed`);
    return { exitCode: typeof details.code === "number" ? details.code : 1, stdout: details.stdout ?? "", stderr: details.stderr ?? "" };
  }
}
function validate(options: CompilerOptions) {
  if (!options.projectPath?.trim()) throw new Error("Project path is required");
  const timeout = options.timeoutMs ?? 60_000;
  if (!Number.isInteger(timeout) || timeout < 1000 || timeout > MAX_TIMEOUT_MS) throw new Error(`Compiler timeout must be between 1000 and ${MAX_TIMEOUT_MS} milliseconds`);
  return { root: resolve(options.projectPath), timeout };
}
export async function runCompiler(options: CompilerOptions, runtime: CompilerRuntime = {}): Promise<CompileResult> {
  const { root, timeout } = validate(options);
  const compiler = options.compiler ?? await detectCompiler(root);
  let file: string; let args: string[]; let output: string | undefined;
  if (compiler === "tsc") { file = "tsc"; args = ["--noEmit", "--project", join(root, "tsconfig.json")]; }
  else if (compiler === "gradle") {
    const wrapperJar = join(root, "gradle", "wrapper", "gradle-wrapper.jar");
    if (await exists(wrapperJar)) { file = "java"; args = ["-classpath", wrapperJar, "org.gradle.wrapper.GradleWrapperMain", "build"]; }
    else { file = "gradle"; args = ["build"]; }
  } else {
    // shortcut: bare javac handles only sources without external dependencies; use Gradle when a build configuration exists.
    const sources = await javaFiles(root);
    if (!sources.length) throw new Error("No Java sources found");
    output = await mkdtemp(join(tmpdir(), "software-factory-javac-"));
    file = "javac"; args = ["-d", output, ...sources];
  }
  try {
    const result = await (runtime.run ?? run)(file, args, root, timeout);
    return { compiler, passed: result.exitCode === 0, exitCode: result.exitCode, summary: result.exitCode === 0 ? `${compiler} build passed` : `${compiler} build failed (exit ${result.exitCode})${processDiagnostics(result)}` };
  } finally { if (output) await rm(output, { recursive: true, force: true }); }
}
export const compileProjectAction: Action<CompilerOptions> = { name: "Compile project", description: "Detects the project's compiler or an explicitly selected tool and runs a bounded build.", async execute(options) { options.context.metadata.set(COMPILER_RESULT, await runCompiler({ ...options, projectPath: options.projectPath ?? "" })); } };
export const compileProjectStep: Step<CompilerOptions> = { name: "Compile project", description: "Builds the project with the compiler selected from its configuration.", action: compileProjectAction };
