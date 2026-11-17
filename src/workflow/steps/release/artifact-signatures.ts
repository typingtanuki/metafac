import { z } from "zod";
import {
  signArtifact,
  verifyArtifactSignature,
  type ArtifactSignatureRuntime,
  type ArtifactSigningAuthorizer,
  type SignArtifactOptions,
  type VerifyArtifactSignatureOptions,
} from "../../../integrations/artifact-signatures.js";
import type { Action, Step } from "../../types.js";

export const ARTIFACT_SIGNING_RESULTS = "artifactSigningResults";
export const ARTIFACT_SIGNATURE_VERIFICATION_RESULTS = "artifactSignatureVerificationResults";

const signingSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("blob"),
    repositoryPath: z.string().min(1),
    artifactPath: z.string().min(1),
    bundlePath: z.string().min(1),
    timeoutMs: z.number().int().min(1_000).max(300_000).optional(),
  }),
  z.object({
    kind: z.literal("container"),
    repositoryPath: z.string().min(1),
    imageReference: z.string().min(1),
    timeoutMs: z.number().int().min(1_000).max(300_000).optional(),
  }),
]);

const trustSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("public-key"), publicKeyPath: z.string().min(1) }),
  z.object({ kind: z.literal("keyless"), certificateIdentity: z.string().min(1), oidcIssuer: z.string().min(1) }),
]);

const verificationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("blob"),
    repositoryPath: z.string().min(1),
    artifactPath: z.string().min(1),
    bundlePath: z.string().min(1),
    trust: trustSchema,
    timeoutMs: z.number().int().min(1_000).max(300_000).optional(),
  }),
  z.object({
    kind: z.literal("container"),
    repositoryPath: z.string().min(1),
    imageReference: z.string().min(1),
    trust: trustSchema,
    timeoutMs: z.number().int().min(1_000).max(300_000).optional(),
  }),
]);

const contextSchema = z.object({}).describe("Artifact signature operations use explicit paths and signer trust.");

export function createArtifactSigningStep(
  authorizeSigning: ArtifactSigningAuthorizer,
  runtime: ArtifactSignatureRuntime = {},
): Step<SignArtifactOptions> {
  const description = "Signs a package/blob or digest-pinned container with the ambient keyless Sigstore identity after host authorization.";
  const action: Action<SignArtifactOptions, typeof signingSchema, typeof contextSchema> = {
    id: "sign-artifact",
    inputSchema: signingSchema,
    contextSchema,
    describe: () => ({
      title: "Sign an artifact",
      summary: description,
      description,
      resultSchema: { type: "null" },
      effects: ["local-execution", "local-write", "remote-write"],
      credentials: ["ambient Sigstore OIDC identity"],
      requiredTools: ["cosign"],
    }),
    async run(input, _context, actionRuntime) {
      if (!actionRuntime) throw new Error("Artifact signing requires workflow runtime context to record evidence");
      const result = await signArtifact(input, authorizeSigning, runtime);
      const metadata = actionRuntime.workflowContext.metadata;
      const previous = metadata.get(ARTIFACT_SIGNING_RESULTS);
      metadata.set(ARTIFACT_SIGNING_RESULTS, [...(Array.isArray(previous) ? previous : []), result]);
      return null;
    },
  };
  return { name: "Sign artifact", description, action };
}

export function createArtifactSignatureVerificationStep(runtime: ArtifactSignatureRuntime = {}): Step<VerifyArtifactSignatureOptions> {
  const description = "Verifies blob/package or digest-pinned container signatures using a pinned public key or exact keyless identity and OIDC issuer.";
  const action: Action<VerifyArtifactSignatureOptions, typeof verificationSchema, typeof contextSchema> = {
    id: "verify-artifact-signature",
    inputSchema: verificationSchema,
    contextSchema,
    describe: () => ({
      title: "Verify an artifact signature",
      summary: description,
      description,
      resultSchema: { type: "null" },
      effects: ["local-execution", "network-read"],
      credentials: [],
      requiredTools: ["cosign"],
    }),
    async run(input, _context, actionRuntime) {
      if (!actionRuntime) throw new Error("Artifact signature verification requires workflow runtime context to record evidence");
      const result = await verifyArtifactSignature(input, runtime);
      const metadata = actionRuntime.workflowContext.metadata;
      const previous = metadata.get(ARTIFACT_SIGNATURE_VERIFICATION_RESULTS);
      metadata.set(ARTIFACT_SIGNATURE_VERIFICATION_RESULTS, [...(Array.isArray(previous) ? previous : []), result]);
      if (!result.signatureVerified) throw new Error(`Artifact signature verification failed: ${result.summary}`);
      return null;
    },
  };
  return { name: "Verify artifact signature", description, action };
}
