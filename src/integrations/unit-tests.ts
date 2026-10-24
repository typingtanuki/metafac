import { execFile } from "node:child_process";
import { access, readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { Action, Step } from "../workflow/types.js";
import { processDiagnostics } from "./process-diagnostics.js";

const execFileAsync = promisify(execFile);
const MAX_TIMEOUT_MS = 300_000;
export const UNIT_TEST_RESULT = "unitTestResult";
export type TestFramework = "jest" | "node" | "junit";
export type UnitTestOptions = { projectPath: string; framework?: TestFramework; timeoutMs?: number };
export type UnitTestResult = { framework: TestFramework; passed: boolean; exitCode: number; summary: string };
export type UnitTestRuntime = { run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<{ exitCode: number; stdout?: string; stderr?: string }> };
async function exists(path: string) { try { await access(path); return true; } catch { return false; } }
async function readJson(path: string) {
  try { return JSON.parse(await readFile(path, "utf8")) as Record<string, any>; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw new Error(`Could not parse ${path}`); }
}
async function hasNodeTestImport(path: string): Promise<boolean> {
  try { return /from\s*["']node:test["']|require\(["']node:test["']\)/.test(await readFile(path, "utf8")); }
  catch { return false; }
}
export async function detectTestFramework(projectPath: string): Promise<TestFramework> {
  const root = resolve(projectPath);
  const pkg = await readJson(join(root, "package.json"));
  const files = await readdir(root);
  const gradle = await readFile(join(root, files.includes("build.gradle.kts") ? "build.gradle.kts" : "build.gradle"), "utf8").catch(() => "");
  const pom = await readFile(join(root, "pom.xml"), "utf8").catch(() => "");
  const found: TestFramework[] = [];
  if (pkg.devDependencies?.jest || pkg.dependencies?.jest || pkg.jest || files.some((file) => /^jest\.config\./.test(file))) found.push("jest");
  let nodeTest = /node\s+(?:--import\s+\S+\s+)?--test/.test(pkg.scripts?.test ?? "");
  if (!nodeTest) {
    const dirs = ["test", "tests", "src"];
    for (const dir of dirs) {
      try {
        const entries = await readdir(join(root, dir), { withFileTypes: true });
        for (const entry of entries) if (entry.isFile() && /\.(?:[cm]?[jt]s)$/.test(entry.name) && await hasNodeTestImport(join(root, dir, entry.name))) nodeTest = true;
      } catch { /* optional test directory */ }
    }
  }
  if (nodeTest) found.push("node");
  if (/junit/i.test(gradle) || /junit/i.test(pom)) found.push("junit");
  if (!found.length) throw new Error("No supported test framework detected; configure Jest, node:test, or JUnit, or pass framework explicitly");
  if (found.length > 1) throw new Error(`Multiple test frameworks detected (${found.join(", ")}); select one explicitly`);
  return found[0];
}
async function run(file: string, args: string[], cwd: string, timeoutMs: number) {
  try {
    const result = await execFileAsync(file, args, { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const details = error as NodeJS.ErrnoException & { code?: number | string; killed?: boolean; stdout?: string; stderr?: string };
    if (details.killed) throw new Error("Unit tests timed out");
    if (details.code === "ENOENT") throw new Error(`${file} is not installed`);
    return { exitCode: typeof details.code === "number" ? details.code : 1, stdout: details.stdout ?? "", stderr: details.stderr ?? "" };
  }
}
function validate(options: UnitTestOptions) {
  if (!options.projectPath?.trim()) throw new Error("Project path is required");
  const timeout = options.timeoutMs ?? 60_000;
  if (!Number.isInteger(timeout) || timeout < 1000 || timeout > MAX_TIMEOUT_MS) throw new Error(`Test timeout must be between 1000 and ${MAX_TIMEOUT_MS} milliseconds`);
  return { root: resolve(options.projectPath), timeout };
}
export async function runUnitTests(options: UnitTestOptions, runtime: UnitTestRuntime = {}): Promise<UnitTestResult> {
  const { root, timeout } = validate(options);
  const framework = options.framework ?? await detectTestFramework(root);
  let file: string; let args: string[];
  if (framework === "jest") { file = "npm"; args = ["exec", "--offline", "--", "jest", "--runInBand"]; }
  else if (framework === "node") {
    const pkg = await readJson(join(root, "package.json"));
    if (typeof pkg.scripts?.test === "string") { file = "npm"; args = ["test"]; }
    else { file = "node"; args = ["--test"]; }
  }
  else if (await exists(join(root, "gradlew")) || await exists(join(root, "gradlew.bat"))) { file = process.platform === "win32" ? "gradlew.bat" : "./gradlew"; args = ["test"]; }
  else if (await exists(join(root, "pom.xml"))) { file = "mvn"; args = ["-B", "test"]; }
  else throw new Error("JUnit tests require a Gradle wrapper or Maven project");
  const result = await (runtime.run ?? run)(file, args, root, timeout);
  return { framework, passed: result.exitCode === 0, exitCode: result.exitCode, summary: result.exitCode === 0 ? `${framework} tests passed` : `${framework} tests failed (exit ${result.exitCode})${processDiagnostics(result)}` };
}
export const runUnitTestsAction: Action<UnitTestOptions> = { name: "Run unit tests", description: "Detects the configured test framework and runs tests without embedding framework commands in the workflow.", async execute(options) { options.context.metadata.set(UNIT_TEST_RESULT, await runUnitTests({ ...options, projectPath: options.projectPath ?? "" })); } };
export const runUnitTestsStep: Step<UnitTestOptions> = { name: "Run unit tests", description: "Runs the detected project's unit-test suite.", action: runUnitTestsAction };
