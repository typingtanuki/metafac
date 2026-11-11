import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runLoggedCommand, type CommandRunResult } from "./command-output.js";
import { fullOutputReference, processDiagnostics } from "./process-diagnostics.js";
const MAX_TIMEOUT_MS = 300_000;
export type CompilerTool = "tsc" | "javac" | "gradle";
export type CompilerOptions = { projectPath: string; compiler?: CompilerTool; timeoutMs?: number };
export type CompileResult = { compiler: CompilerTool; passed: boolean; exitCode: number; summary: string; outputFile?: string; lineCount?: number };
export type CompilerRuntime = { run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<CommandRunResult> };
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
  return runLoggedCommand({ file, args, cwd, timeoutMs, tailLines: 30, printTail: false });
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
    if (result.timedOut) throw new Error(`Compilation timed out${fullOutputReference(result)}`);
    if (result.launchErrorCode === "ENOENT") throw new Error(`${file} is not installed${fullOutputReference(result)}`);
    const passed = result.exitCode === 0;
    return {
      compiler,
      passed,
      exitCode: result.exitCode,
      summary: passed
        ? `${compiler} build passed${fullOutputReference(result)}`
        : `${compiler} build failed (exit ${result.exitCode})${processDiagnostics(result)}${fullOutputReference(result)}`,
      ...(result.outputFile ? { outputFile: result.outputFile, lineCount: result.lineCount ?? 0 } : {}),
    };
  } finally { if (output) await rm(output, { recursive: true, force: true }); }
}
