import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { workingTreeFingerprint } from "./source-snapshot.js";

const nonempty = z.string().trim().min(1);
const artifactSchema = z.object({ path: nonempty, sha256: z.string().regex(/^[a-f0-9]{64}$/u) });
export const evidenceManifestSchema = z.object({
  version: z.literal(1),
  sourceFingerprint: nonempty,
  runId: nonempty,
  task: nonempty,
  tool: z.object({ name: nonempty, version: nonempty }),
  command: z.object({ file: nonempty, args: z.array(z.string()) }),
  result: z.object({ exitCode: z.number().int() }),
  artifacts: z.array(artifactSchema),
});
export type EvidenceManifest = z.infer<typeof evidenceManifestSchema>;
export type EvidenceManifestInput = Omit<EvidenceManifest, "version" | "artifacts"> & { artifactPaths: string[] };

async function digest(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/** Records caller-supplied execution details and hashes of explicitly selected artifacts. */
export async function createEvidenceManifest(repositoryPath: string, input: EvidenceManifestInput): Promise<EvidenceManifest> {
  const { artifactPaths, ...details } = input;
  z.array(nonempty).parse(artifactPaths);
  const manifest = evidenceManifestSchema.parse({ version: 1, ...details, artifacts: [] });
  const root = resolve(repositoryPath);
  if (await workingTreeFingerprint(root) !== manifest.sourceFingerprint) throw new Error("Source does not match the recorded execution fingerprint");
  for (const path of artifactPaths) {
    const absolutePath = resolve(root, path);
    manifest.artifacts.push({ path: absolutePath, sha256: await digest(absolutePath) });
  }
  if (await workingTreeFingerprint(root) !== manifest.sourceFingerprint) throw new Error("Source changed while recording artifact evidence");
  return manifest;
}

/** Checks source and artifact freshness; does not authenticate the manifest or authorize an action. */
export async function checkEvidenceManifest(repositoryPath: string, value: unknown): Promise<true | string> {
  const parsed = evidenceManifestSchema.safeParse(value);
  if (!parsed.success) return "Evidence manifest is invalid";
  const manifest = parsed.data;
  const root = resolve(repositoryPath);
  if (await workingTreeFingerprint(root) !== manifest.sourceFingerprint) return "Evidence source is stale";
  for (const artifact of manifest.artifacts) {
    try {
      if (await digest(artifact.path) !== artifact.sha256) return `Evidence artifact changed: ${artifact.path}`;
    } catch {
      return `Evidence artifact unavailable: ${artifact.path}`;
    }
  }
  return await workingTreeFingerprint(root) === manifest.sourceFingerprint ? true : "Evidence source changed during verification";
}
