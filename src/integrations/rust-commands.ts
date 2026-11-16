import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export type RustOperation = "check" | "test" | "fmt" | "clippy";
export type RustCommandOptions = {
  workspacePath?: string;
  packages?: string[];
  target?: string;
  allTargets?: boolean;
};
export type RustCommand = {
  file: "cargo";
  args: string[];
  scope: { workspacePath: string; packages: string[] | null; target: string | null; allTargets: boolean | null };
};

const packageNamePattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/u;
const targetPattern = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/u;

function isWithin(parent: string, candidate: string): boolean {
  const path = relative(parent, candidate);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

export async function createRustCommand(
  operation: RustOperation,
  repositoryPath: string,
  options: RustCommandOptions = {},
): Promise<RustCommand> {
  if (!(operation === "check" || operation === "test" || operation === "fmt" || operation === "clippy")) {
    throw new Error("Unsupported Cargo operation; expected check, test, fmt, or clippy");
  }
  if (!repositoryPath.trim()) throw new Error("Repository path is required for Cargo commands");
  const root = await realpath(repositoryPath);
  const workspacePath = options.workspacePath ?? ".";
  if (!workspacePath.trim() || isAbsolute(workspacePath)) throw new Error("workspacePath must be a non-empty repository-relative directory");
  const requestedWorkspace = resolve(root, workspacePath);
  if (!isWithin(root, requestedWorkspace)) throw new Error("workspacePath must stay inside the repository");
  const workspace = await realpath(requestedWorkspace);
  if (!isWithin(root, workspace)) throw new Error("workspacePath must not resolve outside the repository");

  const packages = options.packages;
  if (packages && (packages.length === 0 || packages.some((name) => !packageNamePattern.test(name)))) {
    throw new Error("packages must contain Cargo package names with no command-line flags");
  }
  if (packages && new Set(packages).size !== packages.length) throw new Error("packages must not contain duplicates");
  const target = options.target;
  if (target !== undefined && !targetPattern.test(target)) throw new Error("target must be a Rust target triple without command-line flags");
  const allTargets = options.allTargets ?? true;
  const manifest = join(workspace, "Cargo.toml");
  const args = [operation === "fmt" ? "fmt" : operation, "--manifest-path", manifest];

  if (operation === "fmt") {
    args.push("--check");
    if (packages) for (const name of packages) args.push("--package", name);
    else args.push("--all");
  } else {
    if (packages) for (const name of packages) args.push("--package", name);
    else args.push("--workspace");
    if (target) args.push("--target", target);
    if (allTargets) args.push("--all-targets");
  }

  return {
    file: "cargo",
    args,
    scope: {
      workspacePath,
      packages: packages ?? null,
      target: operation === "fmt" ? null : target ?? null,
      allTargets: operation === "fmt" ? null : allTargets,
    },
  };
}
