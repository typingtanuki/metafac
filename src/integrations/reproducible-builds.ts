import { createHash } from "node:crypto";
import { open, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";

export type ReproducibleBuildAttempt = {
  sourceRevision: string;
  workspacePath: string;
  artifactPath: string;
  toolchain: Readonly<Record<string, string>>;
};
export type ReproducibleBuildResult = {
  reproducible: boolean;
  sourceRevision: string;
  artifacts: { path: string; sha256: string }[];
  toolchains: Readonly<Record<string, string>>[];
  knownNondeterminism: string[];
};
export type ReproducibleBuildRuntime = {
  build: (attempt: 1 | 2) => Promise<ReproducibleBuildAttempt>;
};

const revisionSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu);
const buildSchema = z.object({
  sourceRevision: revisionSchema,
  workspacePath: z.string().min(1),
  artifactPath: z.string().min(1),
  toolchain: z.record(z.string(), z.string().min(1)).refine((value) => Object.keys(value).length > 0),
}).strict();

async function digestArtifact(path: string): Promise<string> {
  const file = await open(path, "r");
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error("Build output must be a regular artifact file");
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let position = 0;
    while (position < info.size) {
      const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, info.size - position), position);
      if (bytesRead === 0) throw new Error("Build artifact changed or ended while hashing");
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    const after = await file.stat();
    if (info.size !== after.size || info.mtimeMs !== after.mtimeMs) throw new Error("Build artifact changed while hashing");
    return hash.digest("hex");
  } finally {
    await file.close();
  }
}

/** Compares outputs from a host-owned builder; the host must use isolated workspaces for each attempt. */
export async function verifyReproducibleBuild(
  sourceRevision: string,
  knownNondeterminism: readonly string[],
  runtime: ReproducibleBuildRuntime,
): Promise<ReproducibleBuildResult> {
  const revision = revisionSchema.parse(sourceRevision);
  if (!Array.isArray(knownNondeterminism) || knownNondeterminism.some((entry) => typeof entry !== "string" || !entry.trim())) {
    throw new Error("Known nondeterminism entries must be non-empty strings");
  }
  if (new Set(knownNondeterminism).size !== knownNondeterminism.length) throw new Error("Known nondeterminism entries must be unique");
  const attempts = await Promise.all([
    runtime.build(1).then((value) => buildSchema.parse(value)),
    runtime.build(2).then((value) => buildSchema.parse(value)),
  ]);
  for (const attempt of attempts) {
    if (attempt.sourceRevision.toLowerCase() !== revision.toLowerCase()) throw new Error("Build attempt used a different pinned source revision");
  }
  const workspaces = await Promise.all(attempts.map(async ({ workspacePath }) => realpath(resolve(workspacePath))));
  if (workspaces[0] === workspaces[1]) throw new Error("Reproducibility builds require distinct isolated workspaces");
  const artifacts = await Promise.all(attempts.map(async ({ artifactPath }) => {
    const path = await realpath(resolve(artifactPath));
    if (!(await stat(path)).isFile()) throw new Error("Build output must be a regular artifact file");
    return { path, sha256: await digestArtifact(path) };
  }));
  const toolchains = attempts.map(({ toolchain }) => toolchain);
  const sameToolchain = JSON.stringify(toolchains[0]) === JSON.stringify(toolchains[1]);
  return {
    reproducible: sameToolchain && artifacts[0]!.sha256 === artifacts[1]!.sha256,
    sourceRevision: revision,
    artifacts,
    toolchains,
    knownNondeterminism: [...knownNondeterminism],
  };
}
