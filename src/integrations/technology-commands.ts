import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import type { Action, Step } from "../workflow/types.js";
import type { FactoryOptions } from "../workflow/steps/types.js";
import { VALIDATED_SOURCE } from "../workflow/metadata.js";
import { workingTreeFingerprint } from "./source-snapshot.js";
import { processDiagnostics } from "./process-diagnostics.js";

const execFileAsync = promisify(execFile);
type Command = { file: string; args: string[] };
type CommandRuntime = { run?: (file: string, args: string[], cwd: string) => Promise<{ exitCode: number; stdout?: string; stderr?: string }> };
async function exists(path: string): Promise<boolean> { try { await access(path); return true; } catch { return false; } }
async function gradle(task: string, root: string): Promise<Command> {
  if (process.platform === "win32" && await exists(join(root, "gradlew.bat"))) return { file: "gradlew.bat", args: [task] };
  if (process.platform !== "win32" && await exists(join(root, "gradlew"))) return { file: "./gradlew", args: [task] };
  return { file: "gradle", args: [task] };
}
async function run(file: string, args: string[], cwd: string) {
  try {
    const windowsScript = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(file);
    const executable = windowsScript ? (process.env.ComSpec ?? "cmd.exe") : file;
    const commandArgs = windowsScript ? ["/d", "/s", "/c", `"${file} ${args.join(" ")}"`] : args;
    const result = await execFileAsync(executable, commandArgs, { cwd, timeout: 300_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const details = error as NodeJS.ErrnoException & { code?: number | string; killed?: boolean; stdout?: string; stderr?: string };
    if (details.killed) throw new Error(`${file} ${args.join(" ")} timed out`);
    if (details.code === "ENOENT") throw new Error(`${file} is not installed`);
    return { exitCode: typeof details.code === "number" ? details.code : 1, stdout: details.stdout ?? "", stderr: details.stderr ?? "" };
  }
}
function commandStep(name: string, description: string, command: (root: string) => Promise<Command>, runtime: CommandRuntime = {}): Step<FactoryOptions> {
  const action: Action<FactoryOptions> = {
    name, description,
    async execute(options) {
      if (!options.repositoryPath?.trim()) throw new Error("Repository path is required");
      const root = resolve(options.repositoryPath);
      const { file, args } = await command(root);
      const result = await (runtime.run ?? run)(file, args, root);
      if (result.exitCode !== 0) throw new Error(`${name} failed (exit ${result.exitCode})${processDiagnostics(result)}`);
      options.context.metadata.set(VALIDATED_SOURCE, await workingTreeFingerprint(root));
      console.log(`${name} passed`);
    },
  };
  return { name, description, action };
}
const npmScript = (script: string) => async (): Promise<Command> => ({ file: process.platform === "win32" ? "npm.cmd" : "npm", args: ["run", script] });
const pnpmScript = (script: string) => async (): Promise<Command> => ({ file: process.platform === "win32" ? "pnpm.cmd" : "pnpm", args: ["run", script] });
const gradleTask = (task: string) => (root: string) => gradle(task, root);
const jestCommand = async (): Promise<Command> => ({ file: process.platform === "win32" ? "npm.cmd" : "npm", args: ["exec", "--offline", "--", "jest", "--runInBand"] });

export const gradleBuildStep = commandStep("Gradle build", "Runs the Gradle build task.", gradleTask("build"));
export const junitTestsStep = commandStep("JUnit tests", "Runs the Gradle test task for JUnit tests.", gradleTask("test"));
export const kotlinGradleBuildStep = commandStep("Kotlin Gradle build", "Runs the Gradle build task for a Kotlin project.", gradleTask("build"));
export const kotlinGradleTestsStep = commandStep("Kotlin Gradle tests", "Runs the Gradle test task for a Kotlin project.", gradleTask("test"));
export const kmpGradleBuildStep = commandStep("KMP Gradle build", "Runs the Gradle build task for a Kotlin Multiplatform project.", gradleTask("build"));
export const kmpGradleTestsStep = commandStep("KMP Gradle tests", "Runs the Gradle allTests task across configured targets.", gradleTask("allTests"));
export const jestTestsStep = commandStep("Jest tests", "Runs the explicitly selected Jest suite through npm exec.", jestCommand);
export const npmBuildStep = commandStep("npm build", "Runs the npm build script.", npmScript("build"));
export const npmTestsStep = commandStep("npm tests", "Runs the npm test script.", npmScript("test"));
export const pnpmBuildStep = commandStep("pnpm build", "Runs the pnpm build script.", pnpmScript("build"));
export const pnpmTestsStep = commandStep("pnpm tests", "Runs the pnpm test script.", pnpmScript("test"));

export function createTechnologySteps(technology: "java-gradle" | "pnpm" | "npm" | "jest" | "kotlin-gradle" | "kmp-gradle", runtime: CommandRuntime = {}): Step<FactoryOptions>[] {
  switch (technology) {
    case "java-gradle": return [commandStep("Gradle build", "Runs the Gradle build task.", gradleTask("build"), runtime), commandStep("JUnit tests", "Runs the Gradle test task for JUnit tests.", gradleTask("test"), runtime)];
    case "pnpm": return [commandStep("pnpm build", "Runs the pnpm build script.", pnpmScript("build"), runtime), commandStep("pnpm tests", "Runs the pnpm test script.", pnpmScript("test"), runtime)];
    case "npm": return [commandStep("npm build", "Runs the npm build script.", npmScript("build"), runtime), commandStep("npm tests", "Runs the npm test script.", npmScript("test"), runtime)];
    case "jest": return [commandStep("Jest tests", "Runs the explicitly selected Jest suite through npm exec.", jestCommand, runtime)];
    case "kotlin-gradle": return [commandStep("Kotlin Gradle build", "Runs the Gradle build task for a Kotlin project.", gradleTask("build"), runtime), commandStep("Kotlin Gradle tests", "Runs the Gradle test task for a Kotlin project.", gradleTask("test"), runtime)];
    case "kmp-gradle": return [commandStep("KMP Gradle build", "Runs the Gradle build task for a Kotlin Multiplatform project.", gradleTask("build"), runtime), commandStep("KMP Gradle tests", "Runs the Gradle allTests task across configured targets.", gradleTask("allTests"), runtime)];
  }
}
