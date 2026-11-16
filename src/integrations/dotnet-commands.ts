import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

export type DotnetOperation = "build" | "test" | "format";
export type DotnetCommand = { file: "dotnet"; args: string[] };
export type DotnetTarget = { repositoryRoot: string; targetPath: string; target: string; kind: "solution" | "project" };

const projectExtensions: Record<string, true> = { ".csproj": true, ".fsproj": true, ".vbproj": true };
const solutionExtensions: Record<string, true> = { ".sln": true, ".slnx": true };

function within(parent: string, candidate: string): boolean {
  const path = relative(parent, candidate);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

function extension(path: string): string {
  const name = path.toLowerCase();
  return name.slice(name.lastIndexOf("."));
}

function validTarget(path: string): boolean {
  return projectExtensions[extension(path)] === true || solutionExtensions[extension(path)] === true;
}

export async function resolveDotnetTarget(repositoryPath: string, targetPath: string): Promise<DotnetTarget> {
  if (!repositoryPath.trim()) throw new Error("Repository path is required for .NET validation");
  const repositoryRoot = await realpath(repositoryPath);
  if (!targetPath.trim() || isAbsolute(targetPath) || targetPath.includes("\0") || !validTarget(targetPath)) {
    throw new Error("targetPath must be a repository-relative .sln, .slnx, .csproj, .fsproj, or .vbproj file");
  }
  const candidate = resolve(repositoryRoot, targetPath);
  if (!within(repositoryRoot, candidate)) throw new Error("targetPath must stay inside the repository");
  const target = await realpath(candidate);
  if (!within(repositoryRoot, target) || !validTarget(target)) throw new Error("targetPath must resolve to a supported file inside the repository");
  return {
    repositoryRoot,
    targetPath: relative(repositoryRoot, target).split(sep).join("/"),
    target,
    kind: solutionExtensions[extension(target)] === true ? "solution" : "project",
  };
}

export function createDotnetCommand(operation: DotnetOperation, target: string, configuration: string, testFilter?: string): DotnetCommand {
  if (!(operation === "build" || operation === "test" || operation === "format")) throw new Error("Unsupported .NET operation");
  if (!target.trim() || target.startsWith("-") || target.includes("\0")) throw new Error("A .NET solution or project target is required and must not be an option");
  if (!/^[A-Za-z0-9_-]{1,64}$/u.test(configuration)) throw new Error("configuration must contain only letters, digits, _ or -");
  if (testFilter !== undefined && (!testFilter.trim() || testFilter.length > 2048 || testFilter.includes("\0"))) throw new Error("testFilter must be non-empty, at most 2048 characters, and contain no NUL characters");
  if (operation !== "test" && testFilter !== undefined) throw new Error("testFilter is only valid for the test operation");
  if (operation === "build") return { file: "dotnet", args: ["build", target, "--configuration", configuration] };
  if (operation === "test") return { file: "dotnet", args: ["test", target, "--configuration", configuration, ...(testFilter === undefined ? [] : ["--filter", testFilter])] };
  return { file: "dotnet", args: ["format", target, "--verify-no-changes", "--no-restore", "--verbosity", "quiet"] };
}

export function createDotnetSolutionListCommand(solution: string): DotnetCommand {
  if (!solution.trim() || solution.startsWith("-") || solution.includes("\0") || (!solution.toLowerCase().endsWith(".sln") && !solution.toLowerCase().endsWith(".slnx"))) {
    throw new Error("dotnet sln list requires a solution file");
  }
  return { file: "dotnet", args: ["sln", solution, "list"] };
}

export function createDotnetPropertiesCommand(project: string, configuration: string): DotnetCommand {
  if (!project.trim() || project.startsWith("-") || project.includes("\0") || projectExtensions[extension(project)] !== true) throw new Error("MSBuild property query requires a supported project file");
  if (!/^[A-Za-z0-9_-]{1,64}$/u.test(configuration)) throw new Error("configuration must contain only letters, digits, _ or -");
  return { file: "dotnet", args: ["msbuild", project, `-property:Configuration=${configuration}`, "-getProperty:TargetFramework,TargetFrameworks"] };
}
