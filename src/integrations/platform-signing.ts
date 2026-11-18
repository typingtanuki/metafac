import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";

export const PLATFORM_SIGNERS = ["apple", "windows", "jvm", "android"] as const;
export type PlatformSigner = (typeof PLATFORM_SIGNERS)[number];
export type PlatformSigningPlan = {
  platform: PlatformSigner;
  repositoryPath: string;
  artifactPath: string;
  artifactSha256: string;
  destination: string;
};
export type PlatformSigningResult = {
  outcome: "signed" | "denied" | "incomplete" | "unknown";
  plan: PlatformSigningPlan;
  signedArtifactPath?: string;
  signedArtifactSha256?: string;
  signatureEvidence?: string;
};
export type PlatformSigningRuntime = {
  authorize: (plan: PlatformSigningPlan) => Promise<boolean>;
  sign: (plan: PlatformSigningPlan) => Promise<{
    signedArtifactPath: string;
    signatureEvidence: string;
  }>;
  verify: (plan: PlatformSigningPlan, signedArtifactPath: string, signedArtifactSha256: string, signatureEvidence: string) => Promise<boolean>;
};

const planSchema = z.object({
  platform: z.enum(PLATFORM_SIGNERS),
  repositoryPath: z.string().min(1),
  artifactPath: z.string().min(1),
  destination: z.string().url(),
}).strict();
function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
async function artifactDigest(path: string): Promise<string> {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error("Signing input/output must be a regular non-symlink artifact");
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/** Plans signing against a repository-contained artifact digest without accessing credentials. */
export async function planPlatformSigning(input: z.input<typeof planSchema>): Promise<PlatformSigningPlan> {
  const options = planSchema.parse(input);
  const repositoryPath = await realpath(resolve(options.repositoryPath));
  const artifactPath = await realpath(resolve(repositoryPath, options.artifactPath));
  if (!within(repositoryPath, artifactPath)) throw new Error("Signing artifact must resolve inside the repository");
  return {
    ...options,
    repositoryPath,
    artifactPath,
    artifactSha256: await artifactDigest(artifactPath),
  };
}

/** Signs once after authorization bound to the exact input digest and destination. */
export async function signPlatformArtifact(
  plan: PlatformSigningPlan,
  runtime: PlatformSigningRuntime,
): Promise<PlatformSigningResult> {
  const validated = z.object({
    platform: z.enum(PLATFORM_SIGNERS),
    repositoryPath: z.string().min(1),
    artifactPath: z.string().min(1),
    artifactSha256: z.string().regex(/^[a-f0-9]{64}$/iu),
    destination: z.string().url(),
  }).strict().parse(plan);
  if (await artifactDigest(validated.artifactPath) !== validated.artifactSha256) throw new Error("Signing artifact changed after planning");
  if (!(await runtime.authorize(validated))) return { outcome: "denied", plan: validated };
  try {
    const signed = await runtime.sign(validated);
    if (!signed || typeof signed.signedArtifactPath !== "string" || typeof signed.signatureEvidence !== "string" || !signed.signatureEvidence.trim()) {
      return { outcome: "incomplete", plan: validated };
    }
    const signedPath = await realpath(resolve(validated.repositoryPath, signed.signedArtifactPath));
    if (!within(validated.repositoryPath, signedPath)) return { outcome: "incomplete", plan: validated };
    const signedArtifactSha256 = await artifactDigest(signedPath);
    if (!(await runtime.verify(validated, signedPath, signedArtifactSha256, signed.signatureEvidence))) {
      return { outcome: "incomplete", plan: validated };
    }
    return {
      outcome: "signed",
      plan: validated,
      signedArtifactPath: signedPath,
      signedArtifactSha256,
      signatureEvidence: signed.signatureEvidence,
    };
  } catch {
    return { outcome: "unknown", plan: validated };
  }
}
