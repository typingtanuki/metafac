import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

export type GoOperation = "build" | "test" | "vet" | "list";
export type GoCommand = { file: "go"; args: string[] };

const packagePatternCharacters = /^[A-Za-z0-9_./-]+$/u;
const buildTagPattern = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/u;
const goListFilesTemplate = "{{range .GoFiles}}{{$.Dir}}/{{.}}{{\"\\n\"}}{{end}}{{range .CgoFiles}}{{$.Dir}}/{{.}}{{\"\\n\"}}{{end}}{{range .TestGoFiles}}{{$.Dir}}/{{.}}{{\"\\n\"}}{{end}}{{range .XTestGoFiles}}{{$.Dir}}/{{.}}{{\"\\n\"}}{{end}}";

function isWithin(parent: string, candidate: string): boolean {
  const path = relative(parent, candidate);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

function validPackagePattern(pattern: string): boolean {
  if (!pattern || pattern.startsWith("-") || !packagePatternCharacters.test(pattern)) return false;
  if (pattern === "all" || pattern === "std" || isAbsolute(pattern)) return false;
  return !pattern.split("/").some((part) => part === "..");
}

export async function resolveGoWorkspace(repositoryPath: string, workspacePath = "."): Promise<{ repositoryRoot: string; workspaceRoot: string }> {
  if (!repositoryPath.trim()) throw new Error("Repository path is required for Go commands");
  const repositoryRoot = await realpath(repositoryPath);
  if (!workspacePath.trim() || isAbsolute(workspacePath)) throw new Error("workspacePath must be a non-empty repository-relative directory");
  const candidate = resolve(repositoryRoot, workspacePath);
  if (!isWithin(repositoryRoot, candidate)) throw new Error("workspacePath must stay inside the repository");
  const workspaceRoot = await realpath(candidate);
  if (!isWithin(repositoryRoot, workspaceRoot)) throw new Error("workspacePath must not resolve outside the repository");
  return { repositoryRoot, workspaceRoot };
}

export function createGoCommand(operation: GoOperation, packagePatterns: string[], buildTags: string[] = []): GoCommand {
  if (!(operation === "build" || operation === "test" || operation === "vet" || operation === "list")) {
    throw new Error("Unsupported Go operation; expected build, test, vet, or list");
  }
  if (!Array.isArray(packagePatterns) || packagePatterns.length === 0 || packagePatterns.length > 256 || packagePatterns.some((pattern) => !validPackagePattern(pattern))) {
    throw new Error("packagePatterns must contain valid, scoped Go package patterns without command-line flags");
  }
  if (new Set(packagePatterns).size !== packagePatterns.length) throw new Error("packagePatterns must not contain duplicates");
  if (!Array.isArray(buildTags) || buildTags.length > 64 || buildTags.some((tag) => !buildTagPattern.test(tag))) {
    throw new Error("buildTags must contain valid Go build-tag identifiers");
  }
  if (new Set(buildTags).size !== buildTags.length) throw new Error("buildTags must not contain duplicates");
  const args: string[] = [operation];
  if (operation === "test") args.push("-json");
  if (operation === "list") args.push("-f", goListFilesTemplate);
  if (buildTags.length) args.push(`-tags=${buildTags.join(",")}`);
  args.push(...packagePatterns);
  return { file: "go", args };
}

export function createGofmtCheckCommand(files: readonly string[]): { file: "gofmt"; args: string[] } {
  if (!files.length) throw new Error("gofmt requires at least one selected Go source file");
  if (files.some((file) => !file || file.includes("\0"))) throw new Error("gofmt file paths must be non-empty and contain no NUL characters");
  return { file: "gofmt", args: ["-l", ...files] };
}
