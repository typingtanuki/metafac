import { resolve } from "node:path";
import { runLoggedCommand, type CommandOutput, type CommandOutputOptions } from "./command-output.js";

export const NODE_PACKAGE_MANAGERS = ["npm", "pnpm", "yarn", "bun"] as const;
export type NodePackageManager = (typeof NODE_PACKAGE_MANAGERS)[number];
export type NodePackageScript = "test" | "build" | "lint";
export type NodePackageManagerOptions = { projectPath: string; tailLines?: number };
export type NodePackageManagerRuntime = { run?: (options: CommandOutputOptions) => Promise<CommandOutput> };

function commandFor(packageManager: NodePackageManager, script: NodePackageScript): Pick<CommandOutputOptions, "file" | "args"> {
  if (process.platform === "win32") {
    const executable = packageManager === "bun" ? "bun" : `${packageManager}.cmd`;
    return {
      file: process.env.ComSpec ?? "cmd.exe",
      args: ["/d", "/s", "/c", `"${executable} run ${script}"`],
    };
  }
  return { file: packageManager, args: ["run", script] };
}

export async function runNodePackageScript(
  packageManager: NodePackageManager,
  script: NodePackageScript,
  options: NodePackageManagerOptions,
  runtime: NodePackageManagerRuntime = {},
): Promise<CommandOutput> {
  if (!(NODE_PACKAGE_MANAGERS as readonly string[]).includes(packageManager)) {
    throw new Error(`Unsupported Node package manager: ${String(packageManager)}`);
  }
  if (!( ["test", "build", "lint"] as const).includes(script)) {
    throw new Error(`Unsupported package script: ${String(script)}`);
  }
  if (!options.projectPath?.trim()) throw new Error("Project path is required");

  return (runtime.run ?? runLoggedCommand)({
    ...commandFor(packageManager, script),
    cwd: resolve(options.projectPath),
    tailLines: options.tailLines,
  });
}
