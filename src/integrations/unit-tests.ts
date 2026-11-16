import { access, readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createMavenCommand } from "./maven-commands.js";
import { runLoggedCommand, type CommandRunResult } from "./command-output.js";
import { fullOutputReference, processDiagnostics } from "./process-diagnostics.js";
const MAX_TIMEOUT_MS = 300_000;
export type TestFramework = "jest" | "node" | "junit" | "vitest" | "playwright";
export type TestScope = "unit" | "browser" | "end-to-end";
export type UnitTestOptions = { projectPath: string; framework?: TestFramework; scope?: TestScope; projects?: string[]; timeoutMs?: number };
export type UnitTestResult = { framework: TestFramework; scope: TestScope; passed: boolean; exitCode: number; summary: string; outputFile?: string; lineCount?: number };
export type UnitTestRuntime = { run?: (file: string, args: string[], cwd: string, timeoutMs: number) => Promise<CommandRunResult> };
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
  if (!found.length) throw new Error("No supported test framework detected; configure Jest, node:test, or JUnit, or explicitly select Vitest or Playwright and its test scope");
  if (found.length > 1) throw new Error(`Multiple unit test frameworks detected (${found.join(", ")}); select one explicitly`);
  return found[0];
}
async function run(file: string, args: string[], cwd: string, timeoutMs: number) {
  return runLoggedCommand({ file, args, cwd, timeoutMs, tailLines: 30, printTail: false });
}
function validate(options: UnitTestOptions) {
  if (!options.projectPath?.trim()) throw new Error("Project path is required");
  const timeout = options.timeoutMs ?? 60_000;
  if (!Number.isInteger(timeout) || timeout < 1000 || timeout > MAX_TIMEOUT_MS) throw new Error(`Test timeout must be between 1000 and ${MAX_TIMEOUT_MS} milliseconds`);
  return { root: resolve(options.projectPath), timeout };
}
function validateScope(framework: TestFramework, scope: TestScope, projects: string[] | undefined): string[] {
  if (!(["unit", "browser", "end-to-end"] as const).includes(scope)) throw new Error("Test scope must be unit, browser, or end-to-end");
  const selectedProjects = projects ?? [];
  if (!Array.isArray(selectedProjects) || selectedProjects.length > 32 || selectedProjects.some((project) => typeof project !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(project))) {
    throw new Error("projects must contain at most 32 valid test project names");
  }
  if (new Set(selectedProjects).size !== selectedProjects.length) throw new Error("projects must not contain duplicates");
  if (scope === "unit" && framework === "playwright") throw new Error("Playwright requires browser or end-to-end scope");
  if (scope === "browser" && framework !== "vitest" && framework !== "playwright") throw new Error("Browser scope requires Vitest browser mode or Playwright");
  if (scope === "browser" && selectedProjects.length === 0) throw new Error("Browser scope requires explicit configured project names");
  if (scope === "end-to-end" && framework !== "playwright") throw new Error("End-to-end scope requires Playwright");
  if (selectedProjects.length > 0 && framework !== "vitest" && framework !== "playwright") throw new Error("Configured projects are supported only by Vitest and Playwright");
  return selectedProjects;
}
export async function runUnitTests(options: UnitTestOptions, runtime: UnitTestRuntime = {}): Promise<UnitTestResult> {
  const supportedFrameworks: readonly TestFramework[] = ["jest", "node", "junit", "vitest", "playwright"];
  if (options.framework !== undefined && !supportedFrameworks.includes(options.framework)) throw new Error("Unsupported test framework");
  const { root, timeout } = validate(options);
  const framework = options.framework ?? await detectTestFramework(root);
  const scope = options.scope ?? "unit";
  const projects = validateScope(framework, scope, options.projects);
  let file: string;
  let args: string[];
  if (framework === "jest") { file = "npm"; args = ["exec", "--offline", "--", "jest", "--runInBand"]; }
  else if (framework === "node") {
    const pkg = await readJson(join(root, "package.json"));
    if (typeof pkg.scripts?.test === "string") { file = "npm"; args = ["test"]; }
    else { file = "node"; args = ["--test"]; }
  }
  else if (framework === "vitest") {
    file = "npm";
    args = ["exec", "--offline", "--", "vitest", "run", ...projects.map((project) => `--project=${project}`)];
  }
  else if (framework === "playwright") {
    file = "npm";
    args = ["exec", "--offline", "--", "playwright", "test", ...projects.map((project) => `--project=${project}`)];
  }
  else if (await exists(join(root, "gradlew")) || await exists(join(root, "gradlew.bat"))) { file = process.platform === "win32" ? "gradlew.bat" : "./gradlew"; args = ["test"]; }
  else if (await exists(join(root, "pom.xml"))) {
    const command = await createMavenCommand("test", root);
    file = command.file;
    args = command.args;
  }
  else throw new Error("JUnit tests require a Gradle wrapper or Maven project");
  const result = await (runtime.run ?? run)(file, args, root, timeout);
  if (result.timedOut) throw new Error(`${framework} ${scope} tests timed out${fullOutputReference(result)}`);
  if (result.launchErrorCode === "ENOENT") throw new Error(`${file} is not installed${fullOutputReference(result)}`);
  const passed = result.exitCode === 0;
  const label = scope === "end-to-end" ? "end-to-end" : scope;
  return {
    framework,
    scope,
    passed,
    exitCode: result.exitCode,
    summary: passed
      ? `${framework} ${label} tests passed${fullOutputReference(result)}`
      : `${framework} ${label} tests failed (exit ${result.exitCode})${processDiagnostics(result)}${fullOutputReference(result)}`,
    ...(result.outputFile ? { outputFile: result.outputFile, lineCount: result.lineCount ?? 0 } : {}),
  };
}
