import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { AgentFailureError } from "../src/integrations/process-diagnostics.js";
import {
	createReleaseManifest,
	promoteReleaseManifest,
	type ReleaseManifestInput,
} from "../src/integrations/release-manifest.js";
import { workingTreeFingerprint } from "../src/integrations/source-snapshot.js";
import {
	createReleasePromotionStep,
	RELEASE_PROMOTION_RESULTS,
} from "../src/workflow/steps/release/release-manifest.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { invokeAction } from "./workflow-contract-helpers.js";

const git = promisify(execFile);
const sha256 = (value: string) =>
	createHash("sha256").update(value).digest("hex");
const signatureRuntime = {
	async run() {
		return {
			exitCode: 0,
			outputFile: "/tmp/cosign-verify.log",
			lineCount: 1,
			tail: ["Verified OK"],
		};
	},
};

async function fixture(): Promise<{
	root: string;
	input: ReleaseManifestInput;
}> {
	const root = await mkdtemp(join(tmpdir(), "metafac-release-manifest-"));
	await writeFile(
		join(root, ".gitignore"),
		"build.apk\nsbom.json\nsignature.bundle\npublic.pem\n",
	);
	await git("git", ["init", "-q"], { cwd: root });
	await git("git", ["add", ".gitignore"], { cwd: root });
	await git(
		"git",
		[
			"-c",
			"user.name=Test",
			"-c",
			"user.email=test@example.test",
			"commit",
			"-qm",
			"initial",
		],
		{ cwd: root },
	);
	const artifact = "uat-tested-apk-bytes";
	const sbom = '{"bomFormat":"CycloneDX","specVersion":"1.5"}\n';
	await writeFile(join(root, "build.apk"), artifact);
	await writeFile(join(root, "sbom.json"), sbom);
	await writeFile(join(root, "signature.bundle"), "signed-bundle");
	await writeFile(join(root, "public.pem"), "test public key");
	const sourceFingerprint = await workingTreeFingerprint(root);
	return {
		root,
		input: {
			repositoryPath: root,
			sourceUri: "https://github.com/example/app.git",
			sourceFingerprint,
			artifactPath: "build.apk",
			checks: [
				{
					name: "build",
					kind: "build",
					passed: true,
					sourceFingerprint,
					evidenceSha256: sha256("build evidence"),
					artifactSha256: sha256(artifact),
				},
				{
					name: "provenance",
					kind: "provenance",
					passed: true,
					sourceFingerprint,
					evidenceSha256: sha256("provenance attestation"),
					artifactSha256: sha256(artifact),
				},
				{
					name: "device-uat",
					kind: "acceptance",
					passed: true,
					sourceFingerprint,
					evidenceSha256: sha256("UAT report"),
					artifactSha256: sha256(artifact),
				},
			],
			sbom: {
				passed: true,
				outcome: "succeeded",
				scope: "deployed-artifact",
				format: "cyclonedx-json",
				sourceFingerprint,
				inputSha256: sha256(artifact),
				sbomPath: "sbom.json",
				sbomSha256: sha256(sbom),
			},
			signatureBundlePath: "signature.bundle",
			signatureTrust: {
				kind: "keyless",
				certificateIdentity:
					"https://github.com/example/app/.github/workflows/release.yml@refs/tags/v1.2.3",
				oidcIssuer: "https://token.actions.githubusercontent.com",
			},
			destinationUrl: "https://releases.example.test/app/v1.2.3",
		},
	};
}

function context(): WorkflowContext {
	return {
		id: "release-1",
		workflowName: "release",
		startedAt: new Date().toISOString(),
		status: "running",
		steps: [],
		metadata: new Map(),
	};
}

test("release manifest binds clean source, passing UAT, SBOM, signature, and destination", async () => {
	const { root, input } = await fixture();
	try {
		const result = await createReleaseManifest(input, signatureRuntime);
		assert.equal(
			result.manifest.artifact.sha256,
			sha256("uat-tested-apk-bytes"),
		);
		assert.equal(
			result.manifest.checks.find((check) => check.kind === "acceptance")
				?.artifactSha256,
			result.manifest.artifact.sha256,
		);
		assert.equal(
			result.manifest.sbom.inputSha256,
			result.manifest.artifact.sha256,
		);
		assert.equal(
			result.manifest.signature.artifactSha256,
			result.manifest.artifact.sha256,
		);
		assert.match(result.manifestSha256, /^[a-f0-9]{64}$/u);
		assert.equal(
			result.manifest.checks.find((check) => check.kind === "provenance")
				?.artifactSha256,
			result.manifest.artifact.sha256,
		);
		await assert.rejects(
			createReleaseManifest(
				{
					...input,
					checks: input.checks.filter((check) => check.kind !== "provenance"),
				},
				signatureRuntime,
			),
			/provenance evidence bound to the exact promoted artifact/u,
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("release gate approves and promotes the exact artifact bytes without rebuilding", async () => {
	const { root, input } = await fixture();
	try {
		const { manifest } = await createReleaseManifest(input, signatureRuntime);
		let approvals = 0;
		let promotions = 0;
		const result = await promoteReleaseManifest(
			root,
			manifest,
			async (request) => {
				approvals++;
				assert.equal(request.artifactSha256, manifest.artifact.sha256);
				assert.equal(request.destinationUrl, input.destinationUrl);
				assert.equal(request.manifest.artifact.sha256, request.artifactSha256);
				return {
					decision: "approved",
					approvalId: "approval-42",
					approvedBy: "release-manager",
					approvedAt: "2026-11-17T12:00:00.000Z",
				};
			},
			async (request) => {
				promotions++;
				assert.equal(
					await readFile(request.artifactPath, "utf8"),
					"uat-tested-apk-bytes",
				);
				return {
					outcome: "succeeded",
					artifactSha256: sha256(await readFile(request.artifactPath, "utf8")),
					externalReference: "release:42",
				};
			},
			{},
			signatureRuntime,
		);
		assert.equal(result.outcome, "succeeded");
		assert.equal(result.manifest.approval?.approvalId, "approval-42");
		assert.equal(result.artifactSha256, manifest.artifact.sha256);
		assert.equal(result.externalReference, "release:42");
		assert.equal(approvals, 1);
		assert.equal(promotions, 1);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("release gate rejects failed or mismatched evidence and does not promote after denial or mutation", async () => {
	const { root, input } = await fixture();
	try {
		const mismatchedChecks = input.checks.map((check) =>
			check.kind === "acceptance"
				? { ...check, artifactSha256: sha256("other artifact") }
				: check,
		);
		await assert.rejects(
			createReleaseManifest(
				{ ...input, checks: mismatchedChecks },
				signatureRuntime,
			),
			/exact promoted artifact/u,
		);

		const { manifest } = await createReleaseManifest(input, signatureRuntime);
		let promotions = 0;
		const denied = await promoteReleaseManifest(
			root,
			manifest,
			async () => ({ decision: "denied" }),
			async () => {
				promotions++;
				return {
					outcome: "succeeded",
					artifactSha256: manifest.artifact.sha256,
				};
			},
			{},
			signatureRuntime,
		);
		assert.equal(denied.outcome, "denied");
		assert.equal(promotions, 0);

		const changed = await promoteReleaseManifest(
			root,
			manifest,
			async () => {
				await writeFile(join(root, "build.apk"), "modified after approval");
				return {
					decision: "approved",
					approvalId: "approval-43",
					approvedBy: "release-manager",
					approvedAt: "2026-11-17T12:00:00.000Z",
				};
			},
			async () => {
				promotions++;
				return {
					outcome: "succeeded",
					artifactSha256: manifest.artifact.sha256,
				};
			},
			{},
			signatureRuntime,
		);
		assert.equal(changed.outcome, "unknown");
		assert.equal(promotions, 0);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("release promotion step records a digest-mismatch outcome and fails closed", async () => {
	const { root, input } = await fixture();
	try {
		const step = createReleasePromotionStep(
			async () => ({
				decision: "approved",
				approvalId: "approval-44",
				approvedBy: "release-manager",
				approvedAt: "2026-11-17T12:00:00.000Z",
			}),
			async () => ({
				outcome: "succeeded",
				artifactSha256: sha256("different bytes"),
			}),
			signatureRuntime,
		);
		const workflowContext = context();
		const action = step.action;
		assert.ok(action);
		assert.equal(
			action.inputSchema.safeParse({ ...input, timeoutMs: 10_000 }).success,
			true,
		);
		await assert.rejects(
			Promise.resolve(invokeAction(action, input, workflowContext)),
			/Release promotion unknown/u,
		);
		const results = workflowContext.metadata.get(RELEASE_PROMOTION_RESULTS) as {
			outcome: string;
		}[];
		assert.equal(results[0]?.outcome, "unknown");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("release approval denial carries a typed authorization failure", async () => {
	const { root, input } = await fixture();
	try {
		let promotions = 0;
		const step = createReleasePromotionStep(
			async () => ({ decision: "denied" }),
			async () => {
				promotions++;
				return { outcome: "failed" };
			},
			signatureRuntime,
		);
		const workflowContext = context();
		const action = step.action;
		assert.ok(action);
		await assert.rejects(
			Promise.resolve(invokeAction(action, input, workflowContext)),
			(error) =>
				error instanceof AgentFailureError &&
				error.failureKind === "authorization-denied",
		);
		assert.equal(promotions, 0);
		const results = workflowContext.metadata.get(RELEASE_PROMOTION_RESULTS) as {
			outcome: string;
		}[];
		assert.equal(results[0]?.outcome, "denied");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("release manifest rejects stale source, misbound SBOM, and failed signature verification", async () => {
	const { root, input } = await fixture();
	try {
		await assert.rejects(
			createReleaseManifest(
				{ ...input, sourceFingerprint: "0".repeat(40) },
				signatureRuntime,
			),
			/does not match the checks/u,
		);
		await assert.rejects(
			createReleaseManifest(
				{
					...input,
					sbom: { ...input.sbom, inputSha256: sha256("different artifact") },
				},
				signatureRuntime,
			),
			/exact source and artifact digest/u,
		);
		const failedSignatureRuntime = {
			async run() {
				return {
					exitCode: 1,
					outputFile: "/tmp/cosign-verify.log",
					lineCount: 1,
					tail: ["Verification failed"],
				};
			},
		};
		await assert.rejects(
			createReleaseManifest(input, failedSignatureRuntime),
			/signature was not verified/u,
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("release gate treats malformed approval or publisher responses as unknown", async () => {
	const { root, input } = await fixture();
	try {
		const { manifest } = await createReleaseManifest(input, signatureRuntime);
		let promotions = 0;
		const invalidApproval = await promoteReleaseManifest(
			root,
			manifest,
			async () => null as never,
			async () => {
				promotions++;
				return {
					outcome: "succeeded",
					artifactSha256: manifest.artifact.sha256,
				};
			},
			{},
			signatureRuntime,
		);
		assert.equal(invalidApproval.outcome, "unknown");
		assert.equal(promotions, 0);

		const invalidReceipt = await promoteReleaseManifest(
			root,
			manifest,
			async () => ({
				decision: "approved",
				approvalId: "approval-45",
				approvedBy: "release-manager",
				approvedAt: "2026-11-17T12:00:00.000Z",
			}),
			async () => {
				promotions++;
				return null as never;
			},
			{},
			signatureRuntime,
		);
		assert.equal(invalidReceipt.outcome, "unknown");
		assert.equal(promotions, 1);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("release gate detects a changed pinned public key before requesting approval", async () => {
	const { root, input } = await fixture();
	try {
		const keyInput = {
			...input,
			signatureTrust: {
				kind: "public-key" as const,
				publicKeyPath: "public.pem",
			},
		};
		const { manifest } = await createReleaseManifest(
			keyInput,
			signatureRuntime,
		);
		await writeFile(join(root, "public.pem"), "different public key");
		let approvals = 0;
		await assert.rejects(
			promoteReleaseManifest(
				root,
				manifest,
				async () => {
					approvals++;
					return {
						decision: "approved",
						approvalId: "approval-46",
						approvedBy: "release-manager",
						approvedAt: "2026-11-17T12:00:00.000Z",
					};
				},
				async () => ({
					outcome: "succeeded",
					artifactSha256: manifest.artifact.sha256,
				}),
				{},
				signatureRuntime,
			),
			/public key changed/u,
		);
		assert.equal(approvals, 0);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
