import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import type { CommandRunResult } from "../../../integrations/command-output.js";
import {
	AgentFailureError,
	type AgentFailureKind,
	fullOutputReference,
	processDiagnostics,
} from "../../../integrations/process-diagnostics.js";
import { workingTreeFingerprint } from "../../../integrations/source-snapshot.js";
import {
	createGradleTaskCommand,
	runTechnologyCommand,
	type TechnologyCommandRuntime,
} from "../../../integrations/technology-commands.js";
import type { Action, Step } from "../../types.js";
import type { FactoryOptions } from "../types.js";

export const KMP_TEST_RESULTS = "kmpTestResults";
export type KmpTestTarget = {
	target: string;
	task: string;
	prerequisites?: string[];
};
type KmpTestStatus = "executed" | "skipped" | "unavailable" | "failed";
type KmpTaskOutcome =
	| "UP-TO-DATE"
	| "FROM-CACHE"
	| "SKIPPED"
	| "NO-SOURCE"
	| "FAILED";
type KmpPrerequisiteEvidence = {
	command: string;
	available: boolean;
	exitCode: number | null;
	output?: string;
};
type KmpTargetResult = {
	target: string;
	task: string;
	taskPath: string;
	status: KmpTestStatus;
	exitCode: number | null;
	args: string[];
	prerequisites?: KmpPrerequisiteEvidence[];
	outputFile?: string;
	lineCount?: number;
	gradleOutcome?: KmpTaskOutcome;
	failure?: string;
};
export type KmpTestResult = {
	targets: KmpTargetResult[];
	outcome:
		| "passed"
		| "failed"
		| "tool-error"
		| "invalid-output"
		| "no-available-targets"
		| "source-changed";
	passed: boolean;
	sourceFingerprint: string;
	sourceStable: boolean;
	failureKind?: AgentFailureKind;
};

const inputSchema = z
	.object({
		repositoryPath: z
			.string()
			.min(1)
			.describe("Repository containing the Gradle wrapper and KMP project."),
	})
	.describe("Repository for caller-selected Kotlin Multiplatform test tasks.");
const contextSchema = z
	.object({})
	.describe("KMP target tests need no prior workflow context.");
const targetPattern = /^:?[A-Za-z0-9][A-Za-z0-9_.:-]*$/u;
const skippedGradleOutcomes: Partial<Record<KmpTaskOutcome, true>> = {
	"UP-TO-DATE": true,
	"FROM-CACHE": true,
	SKIPPED: true,
	"NO-SOURCE": true,
};

function validateTargets(targets: readonly KmpTestTarget[]): KmpTestTarget[] {
	if (!Array.isArray(targets) || targets.length === 0 || targets.length > 64)
		throw new Error(
			"KMP test targets must contain between 1 and 64 explicit target/task pairs",
		);
	const names = new Set<string>();
	const tasks = new Set<string>();
	return targets.map((entry) => {
		if (!entry || typeof entry !== "object")
			throw new Error("Each KMP test target must be a target/task pair");
		const { target, task } = entry;
		if (
			typeof target !== "string" ||
			!target.trim() ||
			target.length > 128 ||
			target.includes("\0")
		)
			throw new Error(
				"Each KMP target requires a non-empty label of at most 128 characters",
			);
		if (typeof task !== "string" || !targetPattern.test(task))
			throw new Error(
				"Each KMP test task must be a Gradle task path without command-line flags",
			);
		if (task.split(":").at(-1)?.toLowerCase() === "alltests")
			throw new Error(
				"Use explicit per-target Gradle test tasks instead of allTests",
			);
		const normalizedTask = gradleTaskPath(task);
		if (names.has(target) || tasks.has(normalizedTask))
			throw new Error(
				"KMP test target labels and Gradle task paths must be unique",
			);
		const prerequisites = entry.prerequisites ?? [];
		if (
			!Array.isArray(prerequisites) ||
			prerequisites.some(
				(command) =>
					typeof command !== "string" ||
					!/^[A-Za-z0-9_.+-]+$/u.test(command),
			) ||
			new Set(prerequisites).size !== prerequisites.length
		)
			throw new Error("KMP prerequisites must be unique executable names");
		names.add(target);
		tasks.add(normalizedTask);
		return { target, task, prerequisites: [...prerequisites] };
	});
}

function gradleTaskPath(task: string): string {
	return task.startsWith(":") ? task : `:${task}`;
}

async function forEachOutputLine(
	result: CommandRunResult,
	visit: (line: string) => void,
): Promise<void> {
	if (result.stdout !== undefined || result.stderr !== undefined) {
		for (const line of `${result.stdout ?? ""}\n${result.stderr ?? ""}`.split(
			/\r?\n/u,
		))
			visit(line);
		return;
	}
	if (result.outputFile) {
		const lines = createInterface({
			input: createReadStream(result.outputFile),
			crlfDelay: Infinity,
		});
		for await (const line of lines) visit(line);
		return;
	}
	for (const line of result.tail ?? []) visit(line);
}

async function taskEvidence(
	result: CommandRunResult,
	taskPath: string,
	task: string,
): Promise<{ found: boolean; outcome?: KmpTaskOutcome; missing: boolean }> {
	let found = false;
	let outcome: KmpTaskOutcome | undefined;
	let missing = false;
	const taskNames = new Set([
		task,
		task.replace(/^:/u, ""),
		taskPath,
		taskPath.replace(/^:/u, ""),
	]);
	await forEachOutputLine(result, (line) => {
		const taskLine =
			/^> Task (:\S+?)(?: (UP-TO-DATE|FROM-CACHE|SKIPPED|NO-SOURCE|FAILED))?$/u.exec(
				line.trim(),
			);
		if (taskLine?.[1] === taskPath) {
			found = true;
			outcome = taskLine[2] as KmpTaskOutcome | undefined;
		}
		const missingTask = /Task ['"]([^'"]+)['"] not found/u.exec(line);
		if (missingTask && taskNames.has(missingTask[1]!)) missing = true;
	});
	return { found, ...(outcome === undefined ? {} : { outcome }), missing };
}

function resultRecord(
	target: KmpTestTarget,
	taskPath: string,
	args: string[],
	result: CommandRunResult,
	status: KmpTestStatus,
	evidence: { found: boolean; outcome?: KmpTaskOutcome; missing: boolean },
	failure?: string,
): KmpTargetResult {
	return {
		target: target.target,
		task: target.task,
		taskPath,
		status,
		exitCode: result.exitCode,
		args,
		...(result.outputFile ? { outputFile: result.outputFile } : {}),
		...(result.lineCount === undefined ? {} : { lineCount: result.lineCount }),
		...(evidence.outcome === undefined
			? {}
			: { gradleOutcome: evidence.outcome }),
		...(failure ? { failure } : {}),
	};
}

function createKmpTestStep(
	targets: KmpTestTarget[],
	runtime: TechnologyCommandRuntime,
): Step<FactoryOptions> {
	const description =
		"Runs only the caller-selected KMP target test tasks and reports each target's execution status.";
	const action: Action<
		FactoryOptions,
		typeof inputSchema,
		typeof contextSchema
	> = {
		id: "run-kmp-target-tests",
		inputSchema,
		contextSchema,
		describe: () => ({
			title: "Run KMP target tests",
			summary: description,
			description,
			resultSchema: { type: "null" },
			effects: ["local-execution", "local-write"],
			credentials: [],
			requiredTools: [],
		}),
		async run(input, _context, actionRuntime) {
			if (!actionRuntime)
				throw new Error("KMP target tests require workflow runtime context");
			const repositoryPath = resolve(input.repositoryPath);
			const sourceFingerprint = await workingTreeFingerprint(repositoryPath);
			const targetResults: KmpTargetResult[] = [];
			let outcome: KmpTestResult["outcome"] = "passed";
			let failure: string | undefined;
			let failureKind: AgentFailureKind | undefined;

			for (const target of targets) {
				const taskPath = gradleTaskPath(target.task);
				const prerequisiteResults: KmpPrerequisiteEvidence[] = [];
				let missingPrerequisite: string | undefined;
				let prerequisiteError = false;
				for (const prerequisite of target.prerequisites ?? []) {
					try {
						const check = await runTechnologyCommand(
							prerequisite,
							["--version"],
							repositoryPath,
							runtime,
						);
						const output = `${check.stdout ?? ""}${check.stderr ?? ""}`.trim();
						prerequisiteResults.push({
							command: prerequisite,
							available: check.exitCode === 0,
							exitCode: check.exitCode,
							...(output ? { output: output.slice(0, 512) } : {}),
						});
						if (check.exitCode !== 0) {
							missingPrerequisite = prerequisite;
							break;
						}
					} catch (error) {
						const message = error instanceof Error ? error.message : String(error);
						const isUnavailable = error instanceof AgentFailureError && error.failureKind === "tool-not-found";
						prerequisiteResults.push({
							command: prerequisite,
							available: false,
							exitCode: null,
							output: message.slice(0, 512),
						});
						if (isUnavailable) {
							missingPrerequisite = prerequisite;
							break;
						}
						failure = message;
						failureKind = error instanceof AgentFailureError ? error.failureKind : undefined;
						prerequisiteError = true;
						outcome = "tool-error";
						break;
					}
				}
				if (prerequisiteError) continue;
				if (missingPrerequisite) {
					targetResults.push({
						target: target.target,
						task: target.task,
						taskPath,
						status: "unavailable",
						exitCode: null,
						args: [],
						prerequisites: prerequisiteResults,
						failure: `Required KMP toolchain command '${missingPrerequisite}' is unavailable.`,
					});
					continue;
				}
				const command = await createGradleTaskCommand(
					target.task,
					repositoryPath,
				);
				const args = [...command.args, "--console=plain"];
				let result: CommandRunResult;
				try {
					result = await runTechnologyCommand(
						command.file,
						args,
						repositoryPath,
						runtime,
					);
				} catch (error) {
					failure = error instanceof Error ? error.message : String(error);
					failureKind =
						error instanceof AgentFailureError ? error.failureKind : undefined;
					targetResults.push({
						target: target.target,
						task: target.task,
						taskPath,
						status: "failed",
						exitCode: null,
						args,
						failure,
					});
					outcome = "tool-error";
					break;
				}
				let evidence: {
					found: boolean;
					outcome?: KmpTaskOutcome;
					missing: boolean;
				};
				try {
					evidence = await taskEvidence(result, taskPath, target.task);
				} catch (error) {
					failure = error instanceof Error ? error.message : String(error);
					failureKind = "malformed-output";
					targetResults.push(
						resultRecord(
							target,
							taskPath,
							args,
							result,
							"failed",
							{ found: false, missing: false },
							failure,
						),
					);
					outcome = "invalid-output";
					break;
				}
				if (evidence.missing && result.exitCode !== 0) {
					targetResults.push(
						resultRecord(
							target,
							taskPath,
							args,
							result,
							"unavailable",
							evidence,
							"The selected test task is not registered in this Gradle project.",
						),
					);
					continue;
				}
				if (result.exitCode !== 0 || evidence.outcome === "FAILED") {
					const message = `Gradle test task ${target.task} failed (exit ${result.exitCode})${processDiagnostics(result)}${fullOutputReference(result)}`;
					targetResults.push(
						resultRecord(
							target,
							taskPath,
							args,
							result,
							"failed",
							evidence,
							message,
						),
					);
					outcome = "failed";
					failureKind = "test-failure";
					failure = failure ? `${failure}; ${message}` : message;
					continue;
				}
				if (!evidence.found) {
					failure = `Gradle did not report an outcome for selected task ${target.task}${fullOutputReference(result)}`;
					failureKind = "malformed-output";
					targetResults.push(
						resultRecord(
							target,
							taskPath,
							args,
							result,
							"failed",
							evidence,
							failure,
						),
					);
					outcome = "invalid-output";
					break;
				}
				const status =
					evidence.outcome !== undefined &&
					skippedGradleOutcomes[evidence.outcome] === true
						? "skipped"
						: "executed";
				targetResults.push(
					resultRecord(target, taskPath, args, result, status, evidence),
				);
			}

			if (
				outcome === "passed" &&
				targetResults.every((result) => result.status === "unavailable")
			) {
				outcome = "no-available-targets";
				failure =
					"None of the caller-selected KMP test tasks is registered in this Gradle project.";
			}
			const sourceStable =
				sourceFingerprint === (await workingTreeFingerprint(repositoryPath));
			if (!sourceStable) {
				failureKind = undefined;
				outcome = "source-changed";
				failure = `KMP target tests changed the source tree${failure ? `; ${failure}` : ""}`;
			}
			const result: KmpTestResult = {
				targets: targetResults,
				outcome,
				passed: outcome === "passed",
				sourceFingerprint,
				sourceStable,
				...(failure ? { failure } : {}),
				...(failureKind ? { failureKind } : {}),
			};
			const metadata = actionRuntime.workflowContext.metadata;
			const previous = metadata.get(KMP_TEST_RESULTS);
			metadata.set(KMP_TEST_RESULTS, [
				...(Array.isArray(previous) ? previous : []),
				result,
			]);
			if (outcome !== "passed") {
				const message = `KMP target tests ${outcome}: ${failure ?? "validation failed"}`;
				throw failureKind
					? new AgentFailureError(failureKind, message)
					: new Error(message);
			}
			return null;
		},
	};
	return { name: "Run KMP target tests", description, action };
}

export function createKmpTestSteps(
	targets: readonly KmpTestTarget[],
	runtime: TechnologyCommandRuntime = {},
): Step<FactoryOptions>[] {
	return [createKmpTestStep(validateTargets(targets), runtime)];
}
