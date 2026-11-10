import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
export type TechnologyCommand = { name: string; description: string; gradleAction?: string; create: (root: string) => Promise<{ file: string; args: string[] }> };
export type TechnologyCommandRuntime = { run?: (file: string, args: string[], cwd: string) => Promise<{ exitCode: number; stdout?: string; stderr?: string }> };
type Command = { file: string; args: string[] };

async function exists(path: string): Promise<boolean> { try { await access(path); return true; } catch { return false; } }
export async function createGradleTaskCommand(action: string, root: string): Promise<Command> {
  if (!/^[A-Za-z0-9_.:-]+$/u.test(action)) throw new Error("Gradle action must be a task name containing only letters, digits, _, ., :, or -");
  if (process.platform === "win32" && await exists(join(root, "gradlew.bat"))) return { file: "gradlew.bat", args: [action] };
  if (process.platform !== "win32" && await exists(join(root, "gradlew"))) return { file: "./gradlew", args: [action] };
  return { file: "gradle", args: [action] };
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
export async function runTechnologyCommand(file: string, args: string[], cwd: string, runtime: TechnologyCommandRuntime = {}): Promise<{ exitCode: number; stdout?: string; stderr?: string }> {
  return (runtime.run ?? run)(file, args, cwd);
}
const npmScript = (script: string) => ({ file: process.platform === "win32" ? "npm.cmd" : "npm", args: ["run", script] });
const pnpmScript = (script: string) => ({ file: process.platform === "win32" ? "pnpm.cmd" : "pnpm", args: ["run", script] });
const gradleTask = (task: string) => async (root: string) => createGradleTaskCommand(task, root);
const jestCommand = () => ({ file: process.platform === "win32" ? "npm.cmd" : "npm", args: ["exec", "--offline", "--", "jest", "--runInBand"] });

type CommandFactory = (root: string) => Promise<Command>;
type Specification = TechnologyCommand;
const specifications: Record<"java-gradle" | "pnpm" | "npm" | "jest" | "kotlin-gradle" | "kmp-gradle", Specification[]> = {
  "java-gradle": [
    { name: "Gradle build", description: "Runs the Gradle build task.", gradleAction: "build", create: gradleTask("build") },
    { name: "JUnit tests", description: "Runs the Gradle test task for JUnit tests.", gradleAction: "test", create: gradleTask("test") },
  ],
  pnpm: [
    { name: "pnpm build", description: "Runs the pnpm build script.", create: async () => pnpmScript("build") },
    { name: "pnpm tests", description: "Runs the pnpm test script.", create: async () => pnpmScript("test") },
  ],
  npm: [
    { name: "npm build", description: "Runs the npm build script.", create: async () => npmScript("build") },
    { name: "npm tests", description: "Runs the npm test script.", create: async () => npmScript("test") },
  ],
  jest: [{ name: "Jest tests", description: "Runs the explicitly selected Jest suite through npm exec.", create: async () => jestCommand() }],
  "kotlin-gradle": [
    { name: "Kotlin Gradle build", description: "Runs the Gradle build task for a Kotlin project.", gradleAction: "build", create: gradleTask("build") },
    { name: "Kotlin Gradle tests", description: "Runs the Gradle test task for a Kotlin project.", gradleAction: "test", create: gradleTask("test") },
  ],
  "kmp-gradle": [
    { name: "KMP Gradle build", description: "Runs the Gradle build task for a Kotlin Multiplatform project.", gradleAction: "build", create: gradleTask("build") },
    { name: "KMP Gradle tests", description: "Runs the Gradle allTests task across configured targets.", gradleAction: "allTests", create: gradleTask("allTests") },
  ],
};

export function technologyCommandFactories(technology: keyof typeof specifications): TechnologyCommand[] {
  return specifications[technology].map(({ name, description, gradleAction, create }) => ({ name, description, ...(gradleAction === undefined ? {} : { gradleAction }), create }));
}
