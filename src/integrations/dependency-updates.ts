import { createHash } from "node:crypto";
import { realpath, readFile, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";

export type DependencyUpdateCheck = { name: string; passed: boolean; evidence: string };
export type DependencyUpdatePlan = {
  manifestPaths: string[];
  lockfileDigests: { path: string; previousSha256: string; sha256: string; changed: boolean }[];
  checks: DependencyUpdateCheck[];
  exceptions: { rule: string; reason: string; approvedBy: string | null }[];
  readyForReview: boolean;
  pullRequest: { title: string; body: string };
};
export type DependencyUpdateOptions = {
  repositoryPath: string;
  manifests: readonly string[];
  lockfiles: readonly { path: string; previousSha256: string }[];
  checks: readonly DependencyUpdateCheck[];
  exceptions?: readonly { rule: string; reason: string; approvedBy?: string }[];
};

const checkSchema = z.object({ name: z.string().min(1), passed: z.boolean(), evidence: z.string().min(1) }).strict();
const exceptionSchema = z.object({ rule: z.string().min(1), reason: z.string().min(1), approvedBy: z.string().min(1).optional() }).strict();
function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

async function digest(root: string, path: string): Promise<{ path: string; sha256: string }> {
  if (!path.trim() || isAbsolute(path) || path.includes("\0")) throw new Error("Dependency manifest paths must be repository-relative");
  const canonical = await realpath(resolve(root, path));
  if (!within(root, canonical) || !(await stat(canonical)).isFile()) throw new Error("Dependency manifest must resolve to a repository-contained file");
  return { path: relative(root, canonical).split(sep).join("/"), sha256: createHash("sha256").update(await readFile(canonical)).digest("hex") };
}

/** Produces review evidence for a caller-run dependency update; never creates or merges a PR. */
export async function planDependencyUpdate(options: DependencyUpdateOptions): Promise<DependencyUpdatePlan> {
  if (!options.repositoryPath?.trim()) throw new Error("Repository path is required");
  if (!Array.isArray(options.manifests) || options.manifests.length === 0 || !Array.isArray(options.lockfiles) || options.lockfiles.length === 0) throw new Error("Select explicit dependency manifests and lockfiles");
  const root = await realpath(resolve(options.repositoryPath));
  const manifests = await Promise.all(options.manifests.map((path) => digest(root, path)));
  const lockfiles = await Promise.all(options.lockfiles.map(async ({ path, previousSha256 }) => {
    if (!/^[a-f0-9]{64}$/iu.test(previousSha256)) throw new Error("Each lockfile requires its baseline SHA-256");
    const current = await digest(root, path);
    return { ...current, previousSha256: previousSha256.toLowerCase(), changed: current.sha256 !== previousSha256.toLowerCase() };
  }));
  if (new Set(manifests.map(({ path }) => path)).size !== manifests.length || new Set(lockfiles.map(({ path }) => path)).size !== lockfiles.length) throw new Error("Dependency paths must be unique");
  const checks = z.array(checkSchema).min(1).parse(options.checks);
  if (new Set(checks.map(({ name }) => name)).size !== checks.length) throw new Error("Dependency evidence checks must have unique names");
  const requiredChecks = ["integrity", "license", "vulnerability", "tests"];
  if (requiredChecks.some((name) => !checks.some((check) => check.name === name))) throw new Error("Dependency evidence requires integrity, license, vulnerability, and tests checks");
  const exceptions = z.array(exceptionSchema).parse(options.exceptions ?? []);
  if (new Set(exceptions.map(({ rule }) => rule)).size !== exceptions.length) throw new Error("Dependency policy exceptions must have unique rules");
  const readyForReview = lockfiles.every(({ changed }) => changed) && checks.every(({ passed }) => passed) && exceptions.every(({ approvedBy }) => Boolean(approvedBy));
  const digestText = lockfiles.map(({ path, previousSha256, sha256, changed }) => `- ${path}: ${previousSha256} → ${sha256} (${changed ? "updated" : "unchanged"})`).join("\n");
  const checkText = checks.map(({ name, passed, evidence }) => `- ${name}: ${passed ? "passed" : "failed"} — ${evidence}`).join("\n");
  const exceptionText = exceptions.length === 0 ? "None" : exceptions.map(({ rule, reason, approvedBy }) => `- ${rule}: ${reason} (approval: ${approvedBy ?? "required"})`).join("\n");
  return {
    manifestPaths: manifests.map(({ path }) => path),
    lockfileDigests: lockfiles,
    checks,
    exceptions: exceptions.map(({ rule, reason, approvedBy }) => ({ rule, reason, approvedBy: approvedBy ?? null })),
    readyForReview,
    pullRequest: {
      title: "Update dependencies",
      body: `## Dependency update evidence\n\n### Lockfiles\n${digestText}\n\n### Integrity, license, vulnerability, and test checks\n${checkText}\n\n### Policy exceptions\n${exceptionText}\n\n${readyForReview ? "Ready for maintainer review." : "Not ready: failed checks or unapproved policy exceptions remain."}`,
    },
  };
}
