import {
	mkdir,
	readdir,
	readFile,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { sanitizeDiagnosticText } from "../integrations/process-diagnostics.js";
import {
	BEAD_CLOSED,
	BEAD_ID,
	BEADS_ENABLED,
	COMMIT_ID,
	DEVELOPER_MODEL,
	FINDING_BEAD_IDS,
	PROJECT_VALIDATION_EVIDENCE,
	piModelKey,
	QUALITY_REVIEW_SOURCE,
	REQUEST_REVIEW_SOURCE,
	REVIEW_APPROVED,
	REVIEW_OUTCOMES,
	REVIEW_RETRIES,
	REVIEWER_MODEL,
	TASK_TRACKER_CLOSED,
	TASK_TRACKER_ID,
	TASK_TRACKER_PROVIDER,
	VALIDATED_SOURCE,
	WORKFLOW_DEFINITION_FINGERPRINT,
} from "./metadata.js";
import type {
	WorkflowContext,
	WorkflowPersistenceFailurePolicy,
	WorkflowRunStatus,
} from "./types.js";

const MAX_RUN_RECORDS = 100;
const FAILURE_KINDS = new Set([
	"test-failure",
	"tool-not-found",
	"timeout",
	"malformed-output",
	"authorization-denied",
]);

export type PersistedWorkflowRun = {
	id: string;
	workflowName: string;
	startedAt: string;
	finishedAt?: string;
	status: WorkflowRunStatus;
	error?: string;
	steps: WorkflowContext["steps"];
	metadata: Record<string, unknown>;
	workflowDefinitionFingerprint?: string;
	persistenceFailurePolicy?: WorkflowPersistenceFailurePolicy;
};

function runsDirectory(): string {
	return (
		process.env.SOFTWARE_FACTORY_RUNS_DIR ||
		join(homedir(), ".software-factory", "runs")
	);
}

const VALIDATION_TOOLS = new Set([
	"tsc",
	"javac",
	"gradle",
	"eslint",
	"biome",
	"ktlint",
	"prettier",
	"jest",
	"node",
	"junit",
	"osv-scanner",
	"docker",
	"podman",
	"lighthouse",
]);
const VALIDATION_CHECK_TYPES: Record<string, true> = {
	compile: true,
	lint: true,
	tests: true,
	security: true,
	container: true,
	lighthouse: true,
};

function safeValidationEvidence(value: unknown): unknown[] | undefined {
	if (!Array.isArray(value)) return undefined;
	return value.slice(-100).flatMap((entry) => {
		if (!entry || typeof entry !== "object") return [];
		const evidence = entry as Record<string, unknown>;
		if (
			!Number.isInteger(evidence.attempt) ||
			Number(evidence.attempt) < 1 ||
			typeof evidence.sourceStable !== "boolean" ||
			typeof evidence.sourceFingerprint !== "string" ||
			!/^(?:[a-f0-9]{40}|[a-f0-9]{64}):(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(evidence.sourceFingerprint) ||
			!Array.isArray(evidence.checks)
		)
			return [];
		const checks = evidence.checks.slice(0, 10).flatMap((check) => {
			if (!check || typeof check !== "object") return [];
			const item = check as Record<string, unknown>;
			if (
				typeof item.tool !== "string" ||
				!VALIDATION_TOOLS.has(item.tool) ||
				typeof item.passed !== "boolean" ||
				typeof item.summary !== "string"
			)
				return [];
			return [{
				tool: item.tool,
				passed: item.passed,
				summary: sanitizeDiagnosticText(item.summary, 500),
			}];
		});
		const checkEvidence = Array.isArray(evidence.checkEvidence)
			? evidence.checkEvidence.slice(0, 20).flatMap((check) => {
					if (!check || typeof check !== "object") return [];
					const item = check as Record<string, unknown>;
					if (
						typeof item.check !== "string" ||
						VALIDATION_CHECK_TYPES[item.check] !== true ||
						typeof item.status !== "string" ||
						!["passed", "failed", "not-run", "not-configured"].includes(item.status) ||
						typeof item.sourceFingerprint !== "string" ||
						item.sourceFingerprint !== evidence.sourceFingerprint ||
						typeof item.scope !== "string" ||
						item.scope.length > 200 ||
						(item.tool !== undefined && (typeof item.tool !== "string" || !VALIDATION_TOOLS.has(item.tool))) ||
						typeof item.summary !== "string"
					)
						return [];
					return [{
						check: item.check,
						status: item.status,
						sourceFingerprint: item.sourceFingerprint,
						scope: item.scope,
						...(typeof item.tool === "string" ? { tool: item.tool } : {}),
						summary: sanitizeDiagnosticText(item.summary, 500),
					}];
			  })
			: undefined;
		const checksRun = Array.isArray(evidence.checksRun)
			? evidence.checksRun.slice(0, 20).filter((check): check is string =>
					typeof check === "string" && VALIDATION_CHECK_TYPES[check] === true,
			  )
			: [];
		const outcome =
			evidence.outcome === "incomplete" || evidence.outcome === "no-checks" || evidence.outcome === "checks-run"
				? evidence.outcome
				: checksRun.length || checks.length ? "checks-run" : "no-checks";
		const policyInput =
			evidence.policy && typeof evidence.policy === "object"
				? (evidence.policy as Record<string, unknown>)
				: {};
		const requiredChecks = Array.isArray(policyInput.requiredChecks)
			? policyInput.requiredChecks.filter((check): check is string =>
					typeof check === "string" && VALIDATION_CHECK_TYPES[check] === true,
			  )
			: [];
		const policy = {
			requiredChecks: [...new Set(requiredChecks)],
			...(Number.isInteger(policyInput.minimumChecks) && Number(policyInput.minimumChecks) > 0
				? { minimumChecks: Number(policyInput.minimumChecks) }
				: {}),
		};
		return [{
			attempt: evidence.attempt,
			sourceFingerprint: evidence.sourceFingerprint,
			sourceStable: evidence.sourceStable,
			...(evidence.scope === "repository" ? { scope: "repository" } : {}),
			outcome,
			checksRun,
			policy,
			checks,
			...(checkEvidence ? { checkEvidence } : {}),
		}];
	});
}

function inferValidationCheck(tool: unknown): string | undefined {
	if (typeof tool !== "string") return undefined;
	if (["tsc", "javac", "gradle"].includes(tool)) return "compile";
	if (["eslint", "biome", "ktlint", "prettier"].includes(tool)) return "lint";
	if (["jest", "node", "junit"].includes(tool)) return "tests";
	if (tool === "osv-scanner") return "security";
	if (tool === "docker" || tool === "podman") return "container";
	if (tool === "lighthouse") return "lighthouse";
	return undefined;
}

function safeReviewOutcomes(value: unknown): unknown[] | undefined {
	if (!Array.isArray(value)) return undefined;
	return value.slice(-20).flatMap((entry) => {
		if (!entry || typeof entry !== "object") return [];
		const outcome = entry as Record<string, unknown>;
		if (
			(outcome.scope !== "quality" && outcome.scope !== "request") ||
			!Number.isInteger(outcome.attempt) ||
			Number(outcome.attempt) < 1 ||
			(outcome.decision !== "approved" &&
				outcome.decision !== "changes-required") ||
			typeof outcome.sourceStable !== "boolean" ||
			typeof outcome.sourceFingerprint !== "string" ||
			!/^(?:[a-f0-9]{40}|[a-f0-9]{64}):(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(
				outcome.sourceFingerprint,
			) ||
			typeof outcome.summary !== "string"
		)
			return [];
		return [
			{
				scope: outcome.scope,
				attempt: outcome.attempt,
				decision: outcome.decision,
				sourceFingerprint: outcome.sourceFingerprint,
				sourceStable: outcome.sourceStable,
				summary: sanitizeDiagnosticText(outcome.summary, 500),
			},
		];
	});
}

function safeMetadata(
	metadata: ReadonlyMap<string, unknown>,
): Record<string, unknown> {
	const safe: Record<string, unknown> = {};
	for (const key of [
		BEADS_ENABLED,
		BEAD_ID,
		BEAD_CLOSED,
		COMMIT_ID,
		FINDING_BEAD_IDS,
		REVIEW_APPROVED,
		REVIEW_RETRIES,
		TASK_TRACKER_CLOSED,
		TASK_TRACKER_ID,
		TASK_TRACKER_PROVIDER,
		QUALITY_REVIEW_SOURCE,
		REQUEST_REVIEW_SOURCE,
		VALIDATED_SOURCE,
	]) {
		const value = metadata.get(key);
		if (
			typeof value === "boolean" ||
			(typeof value === "string" && value.length < 500) ||
			(typeof value === "number" && Number.isFinite(value))
		) {
			safe[key] = value;
		} else if (
			key === FINDING_BEAD_IDS &&
			Array.isArray(value) &&
			value.every((item) => typeof item === "string")
		) {
			safe[key] = value;
		}
	}
	const validationEvidence = safeValidationEvidence(
		metadata.get(PROJECT_VALIDATION_EVIDENCE),
	);
	if (validationEvidence)
		safe[PROJECT_VALIDATION_EVIDENCE] = validationEvidence;
	const reviewOutcomes = safeReviewOutcomes(metadata.get(REVIEW_OUTCOMES));
	if (reviewOutcomes) safe[REVIEW_OUTCOMES] = reviewOutcomes;
	for (const role of [DEVELOPER_MODEL, REVIEWER_MODEL] as const) {
		const selection = metadata.get(piModelKey(role));
		if (selection && typeof selection === "object" && "model" in selection) {
			const model = selection.model;
			if (
				model &&
				typeof model === "object" &&
				"provider" in model &&
				"id" in model &&
				typeof model.provider === "string" &&
				typeof model.id === "string"
			) {
				safe[piModelKey(role)] = `${model.provider}/${model.id}`;
			}
		}
	}
	return safe;
}

function persistedRun(context: WorkflowContext): PersistedWorkflowRun {
	return {
		id: context.id,
		workflowName: context.workflowName,
		startedAt: context.startedAt,
		...(context.finishedAt && { finishedAt: context.finishedAt }),
		status: context.status,
		...(context.error && { error: sanitizeError(context.error) }),
		steps: context.steps.map((step) => ({
			...step,
			...(step.error && { error: sanitizeError(step.error) }),
		})),
		metadata: safeMetadata(context.metadata),
		...(typeof context.metadata.get(WORKFLOW_DEFINITION_FINGERPRINT) ===
			"string" &&
		/^[a-f0-9]{64}$/.test(
			context.metadata.get(WORKFLOW_DEFINITION_FINGERPRINT) as string,
		)
			? {
					workflowDefinitionFingerprint: context.metadata.get(
						WORKFLOW_DEFINITION_FINGERPRINT,
					) as string,
				}
			: {}),
		...(context.persistenceFailurePolicy
			? { persistenceFailurePolicy: context.persistenceFailurePolicy }
			: {}),
	};
}

export function sanitizeError(message: string): string {
	return message
		.replaceAll(homedir(), "~")
		.replace(/\bBearer\s+\S+/gi, "Bearer [REDACTED]")
		.replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, "[REDACTED]")
		.replace(
			/((?:api[_ -]?key|password|secret|token)\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi,
			"$1[REDACTED]",
		)
		.slice(0, 500);
}

async function pruneOldRuns(directory: string): Promise<void> {
	const files = (await readdir(directory)).filter((file) =>
		file.endsWith(".json"),
	);
	if (files.length <= MAX_RUN_RECORDS) return;
	const dated = await Promise.all(
		files.map(async (file) => ({
			file,
			modified: (await stat(join(directory, file))).mtimeMs,
		})),
	);
	dated.sort((a, b) => a.modified - b.modified);
	await Promise.all(
		dated
			.slice(0, files.length - MAX_RUN_RECORDS)
			.map(({ file }) => rm(join(directory, file), { force: true })),
	);
}

export async function persistWorkflowRun(
	context: WorkflowContext,
): Promise<void> {
	const directory = runsDirectory();
	await mkdir(directory, { recursive: true, mode: 0o700 });
	const destination = join(directory, `${context.id}.json`);
	const temporary = `${destination}.tmp`;
	await writeFile(
		temporary,
		`${JSON.stringify(persistedRun(context), null, 2)}\n`,
		{ mode: 0o600 },
	);
	await rename(temporary, destination);
	await pruneOldRuns(directory);
}

export async function checkpointWorkflowRun(
	context: WorkflowContext,
): Promise<void> {
	try {
		await persistWorkflowRun(context);
	} catch (error) {
		if (context.persistenceFailurePolicy === "required") {
			throw new Error(
				`Required workflow checkpoint failed for run ${context.id}: ${error instanceof Error ? error.message : String(error)}`,
				{ cause: error },
			);
		}
		console.warn(
			`[workflow] Could not checkpoint run ${context.id}; continuing: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

function validTimestamp(value: unknown): value is string {
	if (
		typeof value !== "string" ||
		!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
	)
		return false;
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function isPersistedRun(value: unknown): value is PersistedWorkflowRun {
	if (!value || typeof value !== "object") return false;
	const run = value as Partial<PersistedWorkflowRun>;
	return (
		typeof run.id === "string" &&
		typeof run.workflowName === "string" &&
		!!run.workflowName.trim() &&
		validTimestamp(run.startedAt) &&
		(run.finishedAt === undefined ||
			(validTimestamp(run.finishedAt) &&
				Date.parse(run.finishedAt) >= Date.parse(run.startedAt))) &&
		(run.error === undefined || typeof run.error === "string") &&
		["running", "succeeded", "failed", "cancelled"].includes(
			run.status ?? "",
		) &&
		Array.isArray(run.steps) &&
		run.steps.every(
			(step) =>
				step &&
				typeof step.name === "string" &&
				!!step.name.trim() &&
				Number.isInteger(step.attempt) &&
				step.attempt > 0 &&
				["running", "succeeded", "skipped", "failed", "cancelled"].includes(
					step.status,
				) &&
				validTimestamp(step.startedAt) &&
				(step.finishedAt === undefined ||
					(validTimestamp(step.finishedAt) &&
						Date.parse(step.finishedAt) >= Date.parse(step.startedAt))) &&
				(step.error === undefined || typeof step.error === "string") &&
				(step.failureKind === undefined || FAILURE_KINDS.has(step.failureKind)),
		) &&
		!!run.metadata &&
		typeof run.metadata === "object" &&
		!Array.isArray(run.metadata) &&
		(run.workflowDefinitionFingerprint === undefined ||
			(typeof run.workflowDefinitionFingerprint === "string" &&
				/^[a-f0-9]{64}$/.test(run.workflowDefinitionFingerprint))) &&
		(run.persistenceFailurePolicy === undefined ||
			run.persistenceFailurePolicy === "best-effort" ||
			run.persistenceFailurePolicy === "required")
	);
}

export type WorkflowRunLookup =
	| { status: "found"; run: PersistedWorkflowRun }
	| { status: "missing" }
	| { status: "corrupt" };

export async function lookupWorkflowRun(
	id: string,
): Promise<WorkflowRunLookup> {
	if (
		!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)
	)
		return { status: "missing" };
	const normalizedId = id.toLowerCase();
	let text: string;
	try {
		text = await readFile(
			join(runsDirectory(), `${normalizedId}.json`),
			"utf8",
		);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT")
			return { status: "missing" };
		throw error;
	}
	try {
		const value: unknown = JSON.parse(text);
		return isPersistedRun(value) && value.id === normalizedId
			? { status: "found", run: value }
			: { status: "corrupt" };
	} catch {
		return { status: "corrupt" };
	}
}

export async function recentWorkflowRuns(
	limit = 10,
): Promise<PersistedWorkflowRun[]> {
	if (!Number.isInteger(limit) || limit < 1)
		throw new Error("Run history limit must be a positive integer");
	const directory = runsDirectory();
	let files: string[];
	try {
		files = (await readdir(directory)).filter((file) => file.endsWith(".json"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw error;
	}
	const runs = await Promise.all(
		files.map(async (file) => {
			try {
				const value: unknown = JSON.parse(
					await readFile(join(directory, file), "utf8"),
				);
				return isPersistedRun(value) ? value : undefined;
			} catch {
				return undefined;
			}
		}),
	);
	return runs
		.filter((run): run is PersistedWorkflowRun => !!run)
		.sort((a, b) => b.startedAt.localeCompare(a.startedAt))
		.slice(0, limit);
}
