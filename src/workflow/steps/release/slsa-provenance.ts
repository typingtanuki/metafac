import { createHash } from "node:crypto";
import { realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";
import {
  createSlsaProvenance,
  verifySlsaProvenance,
  type CreateSlsaProvenanceOptions,
  type SlsaProvenanceRuntime,
  type VerifySlsaProvenanceOptions,
} from "../../../integrations/slsa-provenance.js";
import type { Action, Step } from "../../types.js";

export const SLSA_PROVENANCE_RESULTS = "slsaProvenanceResults";
export const SLSA_PROVENANCE_VERIFICATION_RESULTS = "slsaProvenanceVerificationResults";

type GenerateInput = CreateSlsaProvenanceOptions & { provenancePath: string };

const generateInputSchema = z.object({
  repositoryPath: z.string().min(1).describe("Clean Git repository containing committed source and artifact files."),
  artifactPaths: z.array(z.string().min(1)).min(1).describe("Repository-relative artifact files to bind by SHA-256."),
  provenancePath: z.string().min(1).describe("New repository-relative JSON path; an existing file is never overwritten."),
  sourceUri: z.string().min(1).describe("Canonical HTTPS or SSH source repository URI; credentials are forbidden."),
  builderId: z.string().min(1).describe("HTTPS identity of the trusted build platform."),
  buildType: z.string().min(1).describe("HTTPS URI describing the build procedure."),
  externalParameters: z.record(z.string(), z.unknown()).describe("Public, JSON-compatible build parameters; never include secrets."),
  invocationId: z.string().min(1).describe("Unique ID of the build invocation."),
  startedOn: z.string().min(1).describe("Actual build start timestamp in UTC."),
  finishedOn: z.string().min(1).describe("Actual build finish timestamp in UTC."),
}).describe("Generate an unsigned SLSA v1 provenance statement from a clean committed source tree.");

const verifyInputSchema = z.object({
  repositoryPath: z.string().min(1).describe("Clean Git repository containing the artifact and Sigstore bundle."),
  artifactPath: z.string().min(1).describe("Repository-relative artifact path bound by the signed subject."),
  bundlePath: z.string().min(1).describe("Repository-relative Cosign Sigstore bundle path."),
  sourceUri: z.string().min(1).describe("Expected canonical HTTPS or SSH source repository URI."),
  builderId: z.string().min(1).describe("Exact trusted SLSA builder ID expected in the signed statement."),
  buildType: z.string().min(1).describe("Exact build type URI expected in the signed statement."),
  externalParameters: z.record(z.string(), z.unknown()).describe("Exact public build parameters expected in the signed statement."),
  signatureTrust: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("public-key"), publicKeyPath: z.string().min(1), trustedRootPath: z.string().min(1).optional() }),
    z.object({ kind: z.literal("keyless"), certificateIdentity: z.string().min(1), oidcIssuer: z.string().min(1), trustedRootPath: z.string().min(1).optional() }),
  ]).describe("Pinned public key or exact keyless certificate identity and OIDC issuer."),
  timeoutMs: z.number().int().min(1_000).max(300_000).optional().describe("Cosign verification timeout; defaults to five minutes."),
}).describe("Verify the Sigstore signature, artifact subject, and exact expected SLSA source/build claims.");

const contextSchema = z.object({}).describe("SLSA provenance operations do not require prior workflow context.");

function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

async function writeNewProvenance(repositoryPath: string, provenancePath: string, contents: string): Promise<string> {
  if (isAbsolute(provenancePath) || provenancePath.includes("\\") || provenancePath.split("/").includes("..")) {
    throw new Error("Provenance output path must be repository-relative and cannot escape the repository");
  }
  const root = await realpath(resolve(repositoryPath));
  const destination = resolve(root, provenancePath);
  const parent = await realpath(dirname(destination));
  if (!within(root, parent) || !within(root, destination)) throw new Error("Provenance output path must remain inside the repository");
  try {
    await writeFile(destination, contents, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "EEXIST") {
      throw new Error("Provenance output already exists; refusing to overwrite it");
    }
    throw error;
  }
  return destination;
}

export function createSlsaProvenanceStep(): Step<GenerateInput> {
  const description = "Generate a SLSA v1 statement binding artifact digests, clean Git source, builder identity, and explicit build parameters; output is unsigned until a trusted builder signs it.";
  const action: Action<GenerateInput, typeof generateInputSchema, typeof contextSchema> = {
    id: "generate-slsa-provenance",
    inputSchema: generateInputSchema,
    contextSchema,
    describe: () => ({
      title: "Generate SLSA provenance",
      summary: description,
      description,
      resultSchema: { type: "null" },
      effects: ["local-execution", "local-write"],
      credentials: [],
      requiredTools: ["git"],
    }),
    async run(input, _context, actionRuntime) {
      if (!actionRuntime) throw new Error("SLSA provenance generation requires workflow runtime context to record evidence");
      const result = await createSlsaProvenance(input);
      const contents = `${JSON.stringify(result.statement, null, 2)}\n`;
      const provenancePath = await writeNewProvenance(input.repositoryPath, input.provenancePath, contents);
      const metadata = actionRuntime.workflowContext.metadata;
      const previous = metadata.get(SLSA_PROVENANCE_RESULTS);
      metadata.set(SLSA_PROVENANCE_RESULTS, [...(Array.isArray(previous) ? previous : []), {
        provenancePath,
        provenanceSha256: createHash("sha256").update(contents).digest("hex"),
        sourceCommit: result.sourceCommit,
        sourceFingerprint: result.sourceFingerprint,
        artifactDigests: result.artifactDigests,
      }]);
      return null;
    },
  };
  return { name: "Generate SLSA provenance", description, action };
}

export function createSlsaProvenanceVerificationStep(runtime: SlsaProvenanceRuntime = {}): Step<VerifySlsaProvenanceOptions> {
  const description = "Verify a Cosign-signed SLSA v1 bundle against a pinned signer, artifact digest, expected builder, source revision, build type, and exact external parameters.";
  const action: Action<VerifySlsaProvenanceOptions, typeof verifyInputSchema, typeof contextSchema> = {
    id: "verify-slsa-provenance",
    inputSchema: verifyInputSchema,
    contextSchema,
    describe: () => ({
      title: "Verify SLSA provenance",
      summary: description,
      description,
      resultSchema: { type: "null" },
      effects: ["local-execution", "network-read"],
      credentials: [],
      requiredTools: ["cosign", "git"],
    }),
    async run(input, _context, actionRuntime) {
      if (!actionRuntime) throw new Error("SLSA provenance verification requires workflow runtime context to record evidence");
      const result = await verifySlsaProvenance(input, runtime);
      const metadata = actionRuntime.workflowContext.metadata;
      const previous = metadata.get(SLSA_PROVENANCE_VERIFICATION_RESULTS);
      metadata.set(SLSA_PROVENANCE_VERIFICATION_RESULTS, [...(Array.isArray(previous) ? previous : []), result]);
      if (!result.passed) throw new Error(`SLSA provenance verification ${result.outcome}: ${result.summary}`);
      return null;
    },
  };
  return { name: "Verify SLSA provenance", description, action };
}
