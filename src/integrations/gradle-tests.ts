import { access } from "node:fs/promises";
import { join, resolve } from "node:path";
import { runLoggedCommand, type CommandOutput, type CommandOutputOptions } from "./command-output.js";

export type GradleTestOptions = { projectPath: string; tailLines?: number };
export type GradleTestRuntime = { run?: (options: CommandOutputOptions) => Promise<CommandOutput> };

async function exists(path: string): Promise<boolean> {
  try { await access(path); return true; }
  catch { return false; }
}

export async function runGradleTests(options: GradleTestOptions, runtime: GradleTestRuntime = {}): Promise<CommandOutput> {
  if (!options.projectPath?.trim()) throw new Error("Gradle project path is required");
  const projectPath = resolve(options.projectPath);
  const wrapper = process.platform === "win32" ? "gradlew.bat" : "gradlew";
  const useWrapper = await exists(join(projectPath, wrapper));
  let file: string;
  let args: string[];
  if (process.platform === "win32") {
    file = process.env.ComSpec ?? "cmd.exe";
    const script = useWrapper ? "gradlew.bat" : "gradle.bat";
    args = ["/d", "/s", "/c", `"${script} test"`];
  } else {
    file = useWrapper ? "./gradlew" : "gradle";
    args = ["test"];
  }
  return (runtime.run ?? runLoggedCommand)({
    file,
    args,
    cwd: projectPath,
    tailLines: options.tailLines,
  });
}
