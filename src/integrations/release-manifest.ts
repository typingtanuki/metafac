import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import {
	type ArtifactSignatureRuntime,
	type ArtifactSignatureTrust,
	verifyArtifactSignature,
} from "./artifact-signatures.js";
import { checkGitRepository } from "./git-repository.js";
import type { SbomResult } from "./sbom.js";
import { workingTreeFingerprint } from "./source-snapshot.js";

const execFileAsync = promisify(execFile);
const AUTHORIZATION_TIMEOUT_MS = 30_000;
const DEFAULT_PROMOTION_TIMEOUT_MS = 300_000;
const MAX_PROMOTION_TIMEOUT_MS = 300_000;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const fingerprintSchema = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u);
const nonempty = z.string().trim().min(1).max(2048);
const approvalDecisionSchema = z.discriminatedUnion("decision", [
	z
		.object({
			decision: z.literal("approved"),
			approvalId: nonempty,
			approvedBy: nonempty,
			approvedAt: nonempty,
		})
		.strict(),
	z.object({ decision: z.literal("denied") }).strict(),
]);
const promotionAcknowledgementSchema = z.discriminatedUnion("outcome", [
	z
		.object({
			outcome: z.literal("succeeded"),
			artifactSha256: sha256Schema,
			externalReference: nonempty.optional(),
		})
		.strict(),
	z
		.object({
			outcome: z.literal("failed"),
			externalReference: nonempty.optional(),
		})
		.strict(),
]);

export type ReleaseCheckEvidence = {
	name: string;
	kind: "build" | "test" | "security" | "acceptance" | "provenance";
	passed: true;
	sourceFingerprint: string;
	evidenceSha256: string;
	artifactSha256?: string;
};
export type ReleaseSbomEvidence = Pick<
	SbomResult,
	| "passed"
	| "outcome"
	| "scope"
	| "format"
	| "sourceFingerprint"
	| "inputSha256"
	| "sbomPath"
	| "sbomSha256"
>;
export type ReleaseManifestInput = {
	repositoryPath: string;
	sourceUri: string;
	sourceFingerprint: string;
	artifactPath: string;
	checks: readonly ReleaseCheckEvidence[];
	sbom: ReleaseSbomEvidence;
	signatureBundlePath: string;
	signatureTrust: ArtifactSignatureTrust;
	destinationUrl: string;
};

const checkSchema = z
	.object({
		name: nonempty,
		kind: z.enum(["build", "test", "security", "acceptance", "provenance"]),
		passed: z.literal(true),
		sourceFingerprint: nonempty,
		evidenceSha256: sha256Schema,
		artifactSha256: sha256Schema.optional(),
	})
	.strict();
const trustSchema = z.discriminatedUnion("kind", [
	z
		.object({
			kind: z.literal("public-key"),
			publicKeyPath: nonempty,
			publicKeySha256: sha256Schema,
		})
		.strict(),
	z
		.object({
			kind: z.literal("keyless"),
			certificateIdentity: nonempty,
			oidcIssuer: nonempty,
		})
		.strict(),
]);
export const releaseManifestSchema = z
	.object({
		version: z.literal(1),
		source: z
			.object({
				uri: nonempty,
				commit: fingerprintSchema,
				fingerprint: nonempty,
			})
			.strict(),
		artifact: z.object({ path: nonempty, sha256: sha256Schema }).strict(),
		checks: z.array(checkSchema).min(1).max(64),
		sbom: z
			.object({
				path: nonempty,
				sha256: sha256Schema,
				inputSha256: sha256Schema,
				format: z.enum(["cyclonedx-json", "spdx-json"]),
			})
			.strict(),
		signature: z
			.object({
				bundlePath: nonempty,
				bundleSha256: sha256Schema,
				artifactSha256: sha256Schema,
				trust: trustSchema,
			})
			.strict(),
		destinationUrl: nonempty,
		approval: z
			.object({
				approvalId: nonempty,
				approvedBy: nonempty,
				approvedAt: nonempty,
				candidateManifestSha256: sha256Schema,
			})
			.strict()
			.optional(),
	})
	.strict();
export type ReleaseManifest = z.infer<typeof releaseManifestSchema>;
export type ReleaseManifestResult = {
	manifest: ReleaseManifest;
	manifestSha256: string;
};

export type ReleaseApprovalRequest = Readonly<{
	candidateManifestSha256: string;
	sourceCommit: string;
	artifactPath: string;
	artifactSha256: string;
	destinationUrl: string;
	manifest: ReleaseManifest;
}>;
export type ReleaseApprovalDecision =
	| {
			decision: "approved";
			approvalId: string;
			approvedBy: string;
			approvedAt: string;
	  }
	| { decision: "denied" };
export type ReleaseApprovalAuthorizer = (
	request: ReleaseApprovalRequest,
) => Promise<ReleaseApprovalDecision>;
export type ReleasePromotionRequest = Readonly<{
	artifactPath: string;
	artifactSha256: string;
	destinationUrl: string;
	manifest: ReleaseManifest;
	manifestSha256: string;
	timeoutMs: number;
}>;
export type ReleasePromotionAcknowledgement =
	| { outcome: "succeeded"; artifactSha256: string; externalReference?: string }
	| { outcome: "failed"; externalReference?: string };
export type ReleasePromoter = (
	request: ReleasePromotionRequest,
	signal: AbortSignal,
) => Promise<ReleasePromotionAcknowledgement>;
export type ReleasePromotionResult = ReleaseManifestResult & {
	outcome: "succeeded" | "denied" | "failed" | "unknown";
	artifactSha256: string;
	externalReference?: string;
	summary: string;
};

function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value && typeof value === "object") {
		const object = value as Record<string, unknown>;
		return `{${Object.keys(object)
			.sort()
			.map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
			.join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}
function deepFreeze<T>(value: T): T {
	if (value && typeof value === "object" && !Object.isFrozen(value)) {
		for (const child of Object.values(value)) deepFreeze(child);
		Object.freeze(value);
	}
	return value;
}

function digestText(value: string): string {
	return createHash("sha256").update(value).digest("hex");
}

function canonicalUri(
	value: string,
	label: string,
	protocols: readonly string[],
): string {
	if (typeof value !== "string" || !value.trim() || /[\0\r\n]/u.test(value))
		throw new Error(`${label} is required`);
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new Error(`${label} must be an absolute URI`);
	}
	if (
		!protocols.includes(url.protocol) ||
		url.username ||
		url.password ||
		url.search ||
		url.hash
	) {
		throw new Error(
			`${label} must use a supported scheme and contain no credentials, query, or fragment`,
		);
	}
	return url.toString().replace(/\/$/u, "");
}

function within(root: string, path: string): boolean {
	const rel = relative(root, path);
	return (
		rel === "" ||
		(rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
	);
}

async function containedFile(
	root: string,
	selectedPath: string,
	label: string,
): Promise<{ path: string; relativePath: string }> {
	if (
		!selectedPath?.trim() ||
		isAbsolute(selectedPath) ||
		selectedPath.includes("\\") ||
		selectedPath.split("/").includes("..") ||
		selectedPath.includes("\0")
	) {
		throw new Error(
			`${label} path must be repository-relative and stay inside the repository`,
		);
	}
	const candidate = resolve(root, selectedPath);
	if (!within(root, candidate))
		throw new Error(`${label} path must stay inside the repository`);
	const details = await lstat(candidate);
	if (!details.isFile() || details.isSymbolicLink())
		throw new Error(`${label} must be a regular file inside the repository`);
	const path = await realpath(candidate);
	if (!within(root, path))
		throw new Error(`${label} must resolve inside the repository`);
	return { path, relativePath: relative(root, path).split(sep).join("/") };
}

async function stableSha256(path: string): Promise<string> {
	const before = await lstat(path, { bigint: true });
	if (!before.isFile() || before.isSymbolicLink())
		throw new Error("Release evidence must be a regular file");
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(path)) hash.update(chunk);
	const after = await lstat(path, { bigint: true });
	if (
		before.dev !== after.dev ||
		before.ino !== after.ino ||
		before.size !== after.size ||
		before.mtimeNs !== after.mtimeNs ||
		before.ctimeNs !== after.ctimeNs
	) {
		throw new Error("Release evidence changed while its digest was calculated");
	}
	return hash.digest("hex");
}

async function repositoryRoot(repositoryPath: string): Promise<string> {
	if (!repositoryPath?.trim() || repositoryPath.includes("\0"))
		throw new Error("Repository path is required");
	const root = await realpath(resolve(repositoryPath));
	const clean = await checkGitRepository(root, true);
	if (clean !== true) throw new Error(clean);
	return root;
}

async function currentCommit(root: string): Promise<string> {
	const { stdout } = await execFileAsync(
		"git",
		["-C", root, "rev-parse", "--verify", "HEAD"],
		{ timeout: 30_000, maxBuffer: 1024 * 1024, windowsHide: true },
	);
	const commit = stdout.trim().toLowerCase();
	if (!fingerprintSchema.safeParse(commit).success)
		throw new Error("Repository HEAD is not a valid Git commit ID");
	return commit;
}

function validateChecks(
	checks: readonly ReleaseCheckEvidence[],
	sourceFingerprint: string,
	artifactSha256: string,
): ReleaseCheckEvidence[] {
	if (!Array.isArray(checks) || checks.length === 0 || checks.length > 64)
		throw new Error(
			"Release requires between 1 and 64 successful check records",
		);
	const parsed = z.array(checkSchema).parse(checks);
	if (new Set(parsed.map(({ name }) => name)).size !== parsed.length)
		throw new Error("Release check names must be unique");
	if (parsed.some((check) => check.sourceFingerprint !== sourceFingerprint))
		throw new Error(
			"Every release check must use the exact release source fingerprint",
		);
	const requiredArtifactEvidence = ["build", "provenance"] as const;
	for (const kind of requiredArtifactEvidence) {
		if (!parsed.some((check) => check.kind === kind && check.artifactSha256 === artifactSha256)) {
			throw new Error(`Release requires ${kind} evidence bound to the exact promoted artifact`);
		}
	}
	if (
		!parsed.some(
			(check) =>
				check.kind === "acceptance" && check.artifactSha256 === artifactSha256,
		)
	) {
		throw new Error(
			"A passing acceptance check bound to the exact promoted artifact is required",
		);
	}
	return parsed;
}

function manifestDigest(manifest: ReleaseManifest): string {
	const serialized = canonicalJson(manifest);
	if (Buffer.byteLength(serialized) > MAX_MANIFEST_BYTES)
		throw new Error("Release manifest exceeds the 1 MiB size limit");
	return digestText(serialized);
}

async function verifySignature(
	root: string,
	manifest: ReleaseManifest,
	runtime: ArtifactSignatureRuntime,
): Promise<void> {
	const artifact = await containedFile(
		root,
		manifest.artifact.path,
		"Release artifact",
	);
	const bundle = await containedFile(
		root,
		manifest.signature.bundlePath,
		"Signature bundle",
	);
	if (
		(await stableSha256(artifact.path)) !== manifest.artifact.sha256 ||
		(await stableSha256(bundle.path)) !== manifest.signature.bundleSha256
	) {
		throw new Error(
			"Release artifact or signature bundle changed after manifest creation",
		);
	}
	if (manifest.signature.trust.kind === "public-key") {
		const key = await containedFile(
			root,
			manifest.signature.trust.publicKeyPath,
			"Signature public key",
		);
		if (
			(await stableSha256(key.path)) !==
			manifest.signature.trust.publicKeySha256
		)
			throw new Error(
				"Release signature public key changed after manifest creation",
			);
	}
	const result = await verifyArtifactSignature(
		{
			kind: "blob",
			repositoryPath: root,
			artifactPath: artifact.relativePath,
			bundlePath: bundle.relativePath,
			trust:
				manifest.signature.trust.kind === "public-key"
					? {
							kind: "public-key",
							publicKeyPath: manifest.signature.trust.publicKeyPath,
						}
					: {
							kind: "keyless",
							certificateIdentity: manifest.signature.trust.certificateIdentity,
							oidcIssuer: manifest.signature.trust.oidcIssuer,
						},
		},
		runtime,
	);
	if (
		!result.signatureVerified ||
		result.artifactSha256 !== manifest.artifact.sha256
	)
		throw new Error(
			"Release artifact signature verification failed against the recorded trust policy",
		);
	if (manifest.signature.trust.kind === "public-key") {
		const key = await containedFile(
			root,
			manifest.signature.trust.publicKeyPath,
			"Signature public key",
		);
		if (
			(await stableSha256(key.path)) !==
			manifest.signature.trust.publicKeySha256
		)
			throw new Error(
				"Release signature public key changed during verification",
			);
	}
}

async function validateFreshManifest(
	root: string,
	manifest: ReleaseManifest,
	runtime: ArtifactSignatureRuntime,
): Promise<void> {
	if (
		canonicalUri(manifest.source.uri, "Source URI", ["https:", "ssh:"]) !==
			manifest.source.uri ||
		canonicalUri(manifest.destinationUrl, "Release destination", ["https:"]) !==
			manifest.destinationUrl
	) {
		throw new Error("Release source or destination URI is not canonical");
	}
	if (
		(await workingTreeFingerprint(root)) !== manifest.source.fingerprint ||
		(await currentCommit(root)) !== manifest.source.commit
	) {
		throw new Error("Release source changed after manifest creation");
	}
	const artifact = await containedFile(
		root,
		manifest.artifact.path,
		"Release artifact",
	);
	const sbom = await containedFile(root, manifest.sbom.path, "Release SBOM");
	if ((await stableSha256(artifact.path)) !== manifest.artifact.sha256)
		throw new Error("Release artifact digest changed after manifest creation");
	validateChecks(
		manifest.checks,
		manifest.source.fingerprint,
		manifest.artifact.sha256,
	);
	if ((await stableSha256(sbom.path)) !== manifest.sbom.sha256)
		throw new Error("Release SBOM changed after manifest creation");
	if (manifest.sbom.inputSha256 !== manifest.artifact.sha256)
		throw new Error("Release SBOM does not describe the promoted artifact");
	await verifySignature(root, manifest, runtime);
	if (
		(await workingTreeFingerprint(root)) !== manifest.source.fingerprint ||
		(await currentCommit(root)) !== manifest.source.commit
	) {
		throw new Error("Release source changed during manifest verification");
	}
}

/** Binds clean source, passing checks, deployed-artifact SBOM, and verified signature to one artifact digest and destination. */
export async function createReleaseManifest(
	options: ReleaseManifestInput,
	runtime: ArtifactSignatureRuntime = {},
): Promise<ReleaseManifestResult> {
	const root = await repositoryRoot(options.repositoryPath);
	const sourceUri = canonicalUri(options.sourceUri, "Source URI", [
		"https:",
		"ssh:",
	]);
	const destinationUrl = canonicalUri(
		options.destinationUrl,
		"Release destination",
		["https:"],
	);
	const sourceFingerprint = await workingTreeFingerprint(root);
	if (sourceFingerprint !== options.sourceFingerprint)
		throw new Error(
			"Release source does not match the checks' recorded fingerprint",
		);
	const commit = await currentCommit(root);
	const artifact = await containedFile(
		root,
		options.artifactPath,
		"Release artifact",
	);
	const artifactSha256 = await stableSha256(artifact.path);
	const checks = validateChecks(
		options.checks,
		sourceFingerprint,
		artifactSha256,
	);

	const sbom = options.sbom;
	if (
		!sbom?.passed ||
		sbom.outcome !== "succeeded" ||
		sbom.scope !== "deployed-artifact" ||
		sbom.sourceFingerprint !== sourceFingerprint ||
		sbom.inputSha256 !== artifactSha256 ||
		!sbom.sbomSha256
	) {
		throw new Error(
			"Release requires a successful deployed-artifact SBOM for the exact source and artifact digest",
		);
	}
	const sbomFile = await containedFile(root, sbom.sbomPath, "Release SBOM");
	const sbomSha256 = await stableSha256(sbomFile.path);
	if (sbomSha256 !== sbom.sbomSha256)
		throw new Error(
			"Release SBOM digest does not match its successful generation evidence",
		);

	const signatureBundle = await containedFile(
		root,
		options.signatureBundlePath,
		"Signature bundle",
	);
	const signatureBundleSha256 = await stableSha256(signatureBundle.path);
	let trust: ReleaseManifest["signature"]["trust"];
	let publicKeyPath: string | undefined;
	if (options.signatureTrust.kind === "public-key") {
		const key = await containedFile(
			root,
			options.signatureTrust.publicKeyPath,
			"Signature public key",
		);
		publicKeyPath = key.path;
		trust = {
			kind: "public-key",
			publicKeyPath: key.relativePath,
			publicKeySha256: await stableSha256(key.path),
		};
	} else {
		trust = {
			kind: "keyless",
			certificateIdentity: options.signatureTrust.certificateIdentity,
			oidcIssuer: options.signatureTrust.oidcIssuer,
		};
	}
	const verification = await verifyArtifactSignature(
		{
			kind: "blob",
			repositoryPath: root,
			artifactPath: artifact.relativePath,
			bundlePath: signatureBundle.relativePath,
			trust: options.signatureTrust,
		},
		runtime,
	);
	if (
		!verification.signatureVerified ||
		verification.artifactSha256 !== artifactSha256 ||
		(await stableSha256(artifact.path)) !== artifactSha256 ||
		(await stableSha256(signatureBundle.path)) !== signatureBundleSha256 ||
		(publicKeyPath &&
			trust.kind === "public-key" &&
			(await stableSha256(publicKeyPath)) !== trust.publicKeySha256)
	) {
		throw new Error(
			"Release artifact signature was not verified for the exact artifact digest and recorded trust policy",
		);
	}
	const manifest = releaseManifestSchema.parse({
		version: 1,
		source: { uri: sourceUri, commit, fingerprint: sourceFingerprint },
		artifact: { path: artifact.relativePath, sha256: artifactSha256 },
		checks,
		sbom: {
			path: sbomFile.relativePath,
			sha256: sbomSha256,
			inputSha256: sbom.inputSha256,
			format: sbom.format,
		},
		signature: {
			bundlePath: signatureBundle.relativePath,
			bundleSha256: signatureBundleSha256,
			artifactSha256,
			trust,
		},
		destinationUrl,
	});
	if (
		(await workingTreeFingerprint(root)) !== sourceFingerprint ||
		(await currentCommit(root)) !== commit
	)
		throw new Error("Release source changed while creating the manifest");
	return { manifest, manifestSha256: manifestDigest(manifest) };
}

async function boundedApproval(
	promise: Promise<ReleaseApprovalDecision>,
): Promise<ReleaseApprovalDecision> {
	let timer: NodeJS.Timeout | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() => reject(new Error("Release approval timed out")),
					AUTHORIZATION_TIMEOUT_MS,
				);
			}),
		]);
	} finally {
		clearTimeout(timer);
	}
}

/** Requires fresh source/artifact evidence, explicit host approval, and a matching digest acknowledgement; never retries promotion. */
export async function promoteReleaseManifest(
	repositoryPath: string,
	candidate: ReleaseManifest,
	authorize: ReleaseApprovalAuthorizer,
	promote: ReleasePromoter,
	options: { timeoutMs?: number } = {},
	runtime: ArtifactSignatureRuntime = {},
): Promise<ReleasePromotionResult> {
	const timeoutMs = options.timeoutMs ?? DEFAULT_PROMOTION_TIMEOUT_MS;
	if (
		!Number.isInteger(timeoutMs) ||
		timeoutMs < 1_000 ||
		timeoutMs > MAX_PROMOTION_TIMEOUT_MS
	)
		throw new Error(
			`Release promotion timeout must be between 1000 and ${MAX_PROMOTION_TIMEOUT_MS} milliseconds`,
		);
	const root = await repositoryRoot(repositoryPath);
	const parsed = releaseManifestSchema.parse(candidate);
	const { approval: _previousApproval, ...candidateBody } = parsed;
	const unsignedCandidate = releaseManifestSchema.parse(candidateBody);
	const baseDigest = manifestDigest(unsignedCandidate);
	await validateFreshManifest(root, unsignedCandidate, runtime);
	const request: ReleaseApprovalRequest = Object.freeze({
		candidateManifestSha256: baseDigest,
		sourceCommit: unsignedCandidate.source.commit,
		artifactPath: unsignedCandidate.artifact.path,
		artifactSha256: unsignedCandidate.artifact.sha256,
		destinationUrl: unsignedCandidate.destinationUrl,
		manifest: deepFreeze(unsignedCandidate),
	});
	let rawDecision: unknown;
	try {
		rawDecision = await boundedApproval(
			Promise.resolve().then(() => authorize(request)),
		);
	} catch {
		return {
			manifest: unsignedCandidate,
			manifestSha256: baseDigest,
			outcome: "unknown",
			artifactSha256: unsignedCandidate.artifact.sha256,
			summary:
				"Release approval failed or timed out; no promotion was attempted",
		};
	}
	const parsedDecision = approvalDecisionSchema.safeParse(rawDecision);
	if (!parsedDecision.success) {
		return {
			manifest: unsignedCandidate,
			manifestSha256: baseDigest,
			outcome: "unknown",
			artifactSha256: unsignedCandidate.artifact.sha256,
			summary:
				"Release approval returned an invalid decision; no promotion was attempted",
		};
	}
	const decision = parsedDecision.data;
	if (decision.decision === "denied") {
		return {
			manifest: unsignedCandidate,
			manifestSha256: baseDigest,
			outcome: "denied",
			artifactSha256: unsignedCandidate.artifact.sha256,
			summary: "Release promotion was not approved",
		};
	}
	const { approvedBy, approvalId, approvedAt } = decision;
	if (!Number.isFinite(Date.parse(approvedAt))) {
		return {
			manifest: unsignedCandidate,
			manifestSha256: baseDigest,
			outcome: "unknown",
			artifactSha256: unsignedCandidate.artifact.sha256,
			summary:
				"Release approval timestamp was invalid; no promotion was attempted",
		};
	}
	const manifest = releaseManifestSchema.parse({
		...unsignedCandidate,
		approval: {
			approvalId,
			approvedBy,
			approvedAt,
			candidateManifestSha256: baseDigest,
		},
	});
	const approvedManifestSha256 = manifestDigest(manifest);
	try {
		await validateFreshManifest(root, manifest, runtime);
	} catch {
		return {
			manifest,
			manifestSha256: approvedManifestSha256,
			outcome: "unknown",
			artifactSha256: manifest.artifact.sha256,
			summary:
				"Release evidence changed after approval; no publisher call was made",
		};
	}
	const artifact = await containedFile(
		root,
		manifest.artifact.path,
		"Release artifact",
	);
	const promotionRequest: ReleasePromotionRequest = Object.freeze({
		artifactPath: artifact.path,
		artifactSha256: manifest.artifact.sha256,
		destinationUrl: manifest.destinationUrl,
		manifest: deepFreeze(manifest),
		manifestSha256: approvedManifestSha256,
		timeoutMs,
	});
	const controller = new AbortController();
	let timer: NodeJS.Timeout | undefined;
	let acknowledgement: unknown;
	let timedOut = false;
	try {
		acknowledgement = await Promise.race([
			promote(promotionRequest, controller.signal),
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					timedOut = true;
					controller.abort();
					reject(new Error("Release promotion timed out"));
				}, timeoutMs);
			}),
		]);
	} catch {
		return {
			manifest,
			manifestSha256: approvedManifestSha256,
			outcome: "unknown",
			artifactSha256: manifest.artifact.sha256,
			summary: timedOut
				? "Release promotion timed out; inspect destination before retrying"
				: "Release promotion failed without a definitive remote result; inspect destination before retrying",
		};
	} finally {
		clearTimeout(timer);
	}

	let sourceStable = false;
	let artifactStable = false;
	try {
		sourceStable =
			(await workingTreeFingerprint(root)) === manifest.source.fingerprint &&
			(await currentCommit(root)) === manifest.source.commit;
		artifactStable =
			(await stableSha256(artifact.path)) === manifest.artifact.sha256;
	} catch {
		sourceStable = false;
		artifactStable = false;
	}
	const parsedReceipt =
		promotionAcknowledgementSchema.safeParse(acknowledgement);
	const receipt = parsedReceipt.success ? parsedReceipt.data : undefined;
	const receiptReference = receipt?.externalReference;
	if (!sourceStable || !artifactStable) {
		return {
			manifest,
			manifestSha256: approvedManifestSha256,
			outcome: "unknown",
			artifactSha256: manifest.artifact.sha256,
			...(receiptReference ? { externalReference: receiptReference } : {}),
			summary:
				"Source or artifact changed during promotion; inspect destination before retrying",
		};
	}
	if (!receipt) {
		return {
			manifest,
			manifestSha256: approvedManifestSha256,
			outcome: "unknown",
			artifactSha256: manifest.artifact.sha256,
			summary:
				"Promotion adapter returned an invalid acknowledgement; inspect destination before retrying",
		};
	}
	if (receipt.outcome === "failed") {
		return {
			manifest,
			manifestSha256: approvedManifestSha256,
			outcome: "failed",
			artifactSha256: manifest.artifact.sha256,
			...(receiptReference ? { externalReference: receiptReference } : {}),
			summary: "Promotion adapter reported a definitive failure",
		};
	}
	if (receipt.artifactSha256 !== manifest.artifact.sha256) {
		return {
			manifest,
			manifestSha256: approvedManifestSha256,
			outcome: "unknown",
			artifactSha256: manifest.artifact.sha256,
			...(receiptReference ? { externalReference: receiptReference } : {}),
			summary:
				"Destination did not acknowledge the exact UAT-tested artifact digest; inspect destination",
		};
	}
	return {
		manifest,
		manifestSha256: approvedManifestSha256,
		outcome: "succeeded",
		artifactSha256: manifest.artifact.sha256,
		...(receiptReference ? { externalReference: receiptReference } : {}),
		summary: "Promoted the exact artifact digest recorded in release evidence",
	};
}
