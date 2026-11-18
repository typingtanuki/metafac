import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";

export const REGISTRY_PROVIDERS = ["npm", "maven-central", "crates-io", "container"] as const;
export type RegistryProvider = (typeof REGISTRY_PROVIDERS)[number];
export type RegistryPublicationPlan = {
  provider: RegistryProvider;
  packageName: string;
  version: string;
  destination: string;
  artifactPath: string;
  artifactSha256: string;
};
export type RegistryPublicationResult = {
  plan: RegistryPublicationPlan;
  outcome: "published" | "denied" | "unknown";
  remoteReference?: string;
};
export type RegistryPublicationRuntime = {
  authorize: (plan: RegistryPublicationPlan) => Promise<boolean>;
  publish: (plan: RegistryPublicationPlan) => Promise<{ remoteReference?: string }>;
};

const inputSchema = z.object({
  provider: z.enum(REGISTRY_PROVIDERS),
  packageName: z.string().trim().min(1).max(256),
  version: z.string().trim().min(1).max(128),
  destination: z.string().url().max(2048),
  repositoryPath: z.string().min(1),
  artifactPath: z.string().min(1),
}).strict();

function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
async function hash(path: string): Promise<string> {
  const details = await lstat(path);
  if (!details.isFile() || details.isSymbolicLink()) throw new Error("Publication artifact must be a regular non-symlink file");
  const hashValue = createHash("sha256");
  for await (const chunk of createReadStream(path)) hashValue.update(chunk);
  return hashValue.digest("hex");
}

/** Creates a destination/version plan without publishing or requesting credentials. */
export async function planRegistryPublication(input: z.input<typeof inputSchema>): Promise<RegistryPublicationPlan> {
  const options = inputSchema.parse(input);
  const root = await realpath(resolve(options.repositoryPath));
  const artifactPath = await realpath(resolve(root, options.artifactPath));
  if (!within(root, artifactPath)) throw new Error("Publication artifact must resolve inside the repository");
  return {
    provider: options.provider,
    packageName: options.packageName,
    version: options.version,
    destination: options.destination,
    artifactPath,
    artifactSha256: await hash(artifactPath),
  };
}

/** Publishes exactly one planned artifact after host authorization; ambiguous outcomes are never retried. */
export async function publishRegistryArtifact(
  plan: RegistryPublicationPlan,
  runtime: RegistryPublicationRuntime,
): Promise<RegistryPublicationResult> {
  const validated = z.object({
    provider: z.enum(REGISTRY_PROVIDERS),
    packageName: z.string().min(1),
    version: z.string().min(1),
    destination: z.string().url(),
    artifactPath: z.string().min(1),
    artifactSha256: z.string().regex(/^[a-f0-9]{64}$/iu),
  }).strict().parse(plan);
  if (await hash(validated.artifactPath) !== validated.artifactSha256) throw new Error("Publication artifact changed after planning");
  if (!(await runtime.authorize(validated))) return { plan: validated, outcome: "denied" };
  try {
    const result = await runtime.publish(validated);
    if (await hash(validated.artifactPath) !== validated.artifactSha256) return { plan: validated, outcome: "unknown" };
    return { plan: validated, outcome: "published", ...(result.remoteReference ? { remoteReference: result.remoteReference } : {}) };
  } catch {
    return { plan: validated, outcome: "unknown" };
  }
}
