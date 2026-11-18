import { z } from "zod";
import type { ArtifactSignatureRuntime } from "../../../integrations/artifact-signatures.js";
import { AgentFailureError } from "../../../integrations/process-diagnostics.js";
import {
	createReleaseManifest,
	promoteReleaseManifest,
	type ReleaseApprovalAuthorizer,
	type ReleaseManifestInput,
	type ReleasePromoter,
	type ReleasePromotionResult,
} from "../../../integrations/release-manifest.js";
import type { PluginEntryMetadata } from "../../../plugins/types.js";
import type { Action, Step } from "../../types.js";

export const RELEASE_PROMOTION_RESULTS = "releasePromotionResults";

const sha256 = z.string().regex(/^[a-f0-9]{64}$/u);
const trustSchema = z.discriminatedUnion("kind", [
	z.object({ kind: z.literal("public-key"), publicKeyPath: z.string().min(1) }),
	z.object({
		kind: z.literal("keyless"),
		certificateIdentity: z.string().min(1),
		oidcIssuer: z.string().min(1),
	}),
]);
const inputSchema = z
	.object({
		repositoryPath: z
			.string()
			.min(1)
			.describe(
				"Git repository containing the source, artifact, SBOM, and signature bundle.",
			),
		sourceUri: z
			.string()
			.min(1)
			.describe("Credential-free HTTPS or SSH source repository URI."),
		sourceFingerprint: z
			.string()
			.min(1)
			.describe(
				"Exact source fingerprint attached to every passing build/test/security check.",
			),
		artifactPath: z
			.string()
			.min(1)
			.describe(
				"Repository-relative artifact already tested by the acceptance check.",
			),
		checks: z
			.array(
				z.object({
					name: z.string().min(1),
					kind: z.enum(["build", "test", "security", "acceptance", "provenance"]),
					passed: z.literal(true),
					sourceFingerprint: z.string().min(1),
					evidenceSha256: sha256,
					artifactSha256: sha256.optional(),
				}),
			)
			.min(1)
			.max(64)
			.describe(
				"Passing check evidence; include an acceptance check bound to the exact artifact SHA-256.",
			),
		sbom: z
			.object({
				passed: z.literal(true),
				outcome: z.literal("succeeded"),
				scope: z.literal("deployed-artifact"),
				format: z.enum(["cyclonedx-json", "spdx-json"]),
				sourceFingerprint: z.string().min(1),
				inputSha256: sha256,
				sbomPath: z.string().min(1),
				sbomSha256: sha256,
			})
			.describe("Successful SBOM result bound to the exact artifact digest."),
		signatureBundlePath: z
			.string()
			.min(1)
			.describe(
				"Repository-relative Cosign bundle that verifies the selected artifact.",
			),
		signatureTrust: trustSchema.describe(
			"Pinned public key or exact keyless certificate identity and OIDC issuer.",
		),
		destinationUrl: z
			.string()
			.min(1)
			.describe(
				"HTTPS destination approved for this exact manifest and artifact.",
			),
		timeoutMs: z
			.number()
			.int()
			.min(1_000)
			.max(300_000)
			.optional()
			.describe("Promotion callback timeout; defaults to five minutes."),
	})
	.describe(
		"Create and approve a release manifest, then promote only its UAT-tested artifact digest.",
	);
const contextSchema = z
	.object({})
	.describe("Release promotion does not require prior workflow context.");
type StepInput = ReleaseManifestInput & { timeoutMs?: number };

export function createReleasePromotionStep(
	authorize: ReleaseApprovalAuthorizer,
	promote: ReleasePromoter,
	runtime: ArtifactSignatureRuntime = {},
): Step<StepInput> {
	const description =
		"Records source, checks, artifact, SBOM, signature, destination, and host approval; promotes the original digest without rebuilding.";
	const action: Action<StepInput, typeof inputSchema, typeof contextSchema> = {
		id: "promote-verified-release-artifact",
		inputSchema,
		contextSchema,
		describe(): PluginEntryMetadata {
			return {
				title: "Promote verified release artifact",
				summary: description,
				description:
					"Requires clean source, passing checks including artifact-bound UAT, a deployed-artifact SBOM, verified signature, exact-destination approval, and a matching destination digest acknowledgement. Promotion is never retried automatically.",
				resultSchema: { type: "null" },
				effects: ["local-execution", "operation-dependent"],
				credentials: [],
				requiredTools: ["cosign"],
			};
		},
		async run(input, _context, actionRuntime) {
			if (!actionRuntime)
				throw new Error(
					"Release promotion requires workflow runtime context to record its manifest and outcome",
				);
			const { timeoutMs, ...manifestInput } = input;
			const { manifest } = await createReleaseManifest(manifestInput, runtime);
			const result: ReleasePromotionResult = await promoteReleaseManifest(
				input.repositoryPath,
				manifest,
				authorize,
				promote,
				{ timeoutMs },
				runtime,
			);
			const metadata = actionRuntime.workflowContext.metadata;
			const previous = metadata.get(RELEASE_PROMOTION_RESULTS);
			metadata.set(RELEASE_PROMOTION_RESULTS, [
				...(Array.isArray(previous) ? previous : []),
				result,
			]);
			if (result.outcome !== "succeeded") {
				const message = `Release promotion ${result.outcome}: ${result.summary}`;
				throw result.outcome === "denied"
					? new AgentFailureError("authorization-denied", message)
					: new Error(message);
			}
			return null;
		},
	};
	return { name: "Promote verified release artifact", description, action };
}
