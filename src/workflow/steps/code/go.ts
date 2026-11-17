import { createReadStream } from "node:fs";
import { realpath } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { z } from "zod";
import type { CommandRunResult } from "../../../integrations/command-output.js";
import {
	createGoCommand,
	createGofmtCheckCommand,
	type GoOperation,
	resolveGoWorkspace,
} from "../../../integrations/go-commands.js";
import {
	AgentFailureError,
	type AgentFailureKind,
	fullOutputReference,
	processDiagnostics,
} from "../../../integrations/process-diagnostics.js";
import { workingTreeFingerprint } from "../../../integrations/source-snapshot.js";
import {
	runTechnologyCommand,
	type TechnologyCommandRuntime,
} from "../../../integrations/technology-commands.js";
import type { Action, Step } from "../../types.js";
import type { FactoryOptions } from "../types.js";

export const GO_COMMAND_RESULTS = "goCommandResults";
export type GoOptions = FactoryOptions & {
	workspacePath?: string;
	packagePatterns?: string[];
	buildTags?: string[];
};
type GoOperationName = GoOperation | "format";
type GoOutcome =
	| "passed"
	| "test-failure"
	| "format-failure"
	| "command-failure"
	| "tool-error"
	| "source-changed";
type GoCommandRecord = {
	file: string;
	args: string[];
	exitCode: number | null;
	outputFile?: string;
	lineCount?: number;
	failure?: string;
};
export type GoValidationResult = {
	operation: GoOperationName;
	scope: {
		workspacePath: string;
		packagePatterns: string[];
		buildTags: string[];
	};
	commands: GoCommandRecord[];
	outcome: GoOutcome;
	passed: boolean;
	sourceFingerprint: string;
	sourceStable: boolean;
	selectedFileCount?: number;
	unformattedFileCount?: number;
	unformattedFiles?: string[];
	executedTestCount?: number;
	failedTestCount?: number;
	failedTests?: string[];
	failureKind?: AgentFailureKind;
};

const inputSchema = z
	.object({
		repositoryPath: z
			.string()
			.min(1)
			.describe(
				"Git repository containing the selected Go module or workspace.",
			),
		workspacePath: z
			.string()
			.min(1)
			.optional()
			.describe(
				"Module or Go workspace directory relative to repositoryPath; defaults to the repository root.",
			),
		packagePatterns: z
			.array(z.string().min(1))
			.min(1)
			.max(256)
			.optional()
			.describe(
				"Go package patterns; defaults to ./... within the selected module/workspace.",
			),
		buildTags: z
			.array(z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/u))
			.max(64)
			.optional()
			.describe(
				"Explicit Go build tags applied consistently to build, test, vet, and format file selection.",
			),
	})
	.describe(
		"Explicit Go module/workspace, package-pattern, and build-tag scope.",
	);
const contextSchema = z
	.object({})
	.describe("Go validation steps do not require prior workflow context.");
const operationDefinitions: readonly {
	operation: GoOperationName;
	command: GoOperation;
	name: string;
	description: string;
}[] = [
	{
		operation: "build",
		command: "build",
		name: "Go build",
		description: "Build selected Go packages.",
	},
	{
		operation: "test",
		command: "test",
		name: "Go tests",
		description:
			"Run selected Go package tests and retain structured test events.",
	},
	{
		operation: "format",
		command: "list",
		name: "Go format check",
		description:
			"Check gofmt formatting for source files selected by the package patterns and build tags.",
	},
	{
		operation: "vet",
		command: "vet",
		name: "Go vet",
		description: "Run go vet for selected Go packages.",
	},
];
const MAX_ARGUMENT_BYTES = 32 * 1024;
const MAX_REPORTED_PATHS = 100;

class GoExecutionError extends Error {
	constructor(
		readonly outcome: Exclude<GoOutcome, "passed" | "source-changed">,
		message: string,
		readonly failureKind?: AgentFailureKind,
	) {
		super(message);
	}
}

function within(parent: string, candidate: string): boolean {
	const path = relative(parent, candidate);
	return path === "" || (path !== ".." && !path.startsWith(`..${sep}`));
}

async function forEachOutputLine(
	result: CommandRunResult,
	visit: (line: string) => void | Promise<void>,
): Promise<void> {
	if (result.stdout !== undefined) {
		for (const line of result.stdout.split(/\r?\n/u))
			if (line) await visit(line);
		return;
	}
	if (result.outputFile) {
		const lines = createInterface({
			input: createReadStream(result.outputFile, { encoding: "utf8" }),
			crlfDelay: Infinity,
		});
		for await (const line of lines) if (line) await visit(line);
		return;
	}
	for (const line of result.tail ?? []) if (line) await visit(line);
}

async function selectedGoFiles(
	result: CommandRunResult,
	repositoryRoot: string,
): Promise<string[]> {
	const files = new Set<string>();
	await forEachOutputLine(result, async (line) => {
		const candidate = resolve(line);
		if (!candidate.endsWith(".go") || !within(repositoryRoot, candidate))
			return;
		const canonical = await realpath(candidate);
		if (!within(repositoryRoot, canonical))
			throw new GoExecutionError(
				"command-failure",
				`go list selected a Go source file outside the repository: ${line}`,
			);
		files.add(canonical);
	});
	return [...files].sort();
}

function formatBatches(files: readonly string[]): string[][] {
	const batches: string[][] = [];
	let current: string[] = [];
	let bytes = 0;
	for (const file of files) {
		const fileBytes = Buffer.byteLength(file) + 1;
		if (current.length && bytes + fileBytes > MAX_ARGUMENT_BYTES) {
			batches.push(current);
			current = [];
			bytes = 0;
		}
		current.push(file);
		bytes += fileBytes;
	}
	if (current.length) batches.push(current);
	return batches;
}

async function testFailures(
	result: CommandRunResult,
): Promise<{ executed: Set<string>; failed: Set<string> }> {
	const executed = new Set<string>();
	const failed = new Set<string>();
	await forEachOutputLine(result, (line) => {
		let event: unknown;
		try {
			event = JSON.parse(line);
		} catch {
			return;
		}
		if (!event || typeof event !== "object") return;
		const entry = event as Record<string, unknown>;
		if (typeof entry.Test !== "string" || typeof entry.Package !== "string")
			return;
		const name = `${entry.Package}:${entry.Test}`;
		if (
			entry.Action === "pass" ||
			entry.Action === "fail" ||
			entry.Action === "skip"
		)
			executed.add(name);
		if (entry.Action === "fail") failed.add(name);
	});
	return { executed, failed };
}

function commandRecord(
	file: string,
	args: string[],
	result: CommandRunResult,
): GoCommandRecord {
	return {
		file,
		args,
		exitCode: result.exitCode,
		...(result.outputFile ? { outputFile: result.outputFile } : {}),
		...(result.lineCount === undefined ? {} : { lineCount: result.lineCount }),
		...(result.launchErrorCode
			? { failure: `${file} failed to launch (${result.launchErrorCode})` }
			: {}),
	};
}

function createGoStep(
	definition: (typeof operationDefinitions)[number],
	runtime: TechnologyCommandRuntime,
): Step<GoOptions> {
	const action: Action<GoOptions, typeof inputSchema, typeof contextSchema> = {
		id: `run-${definition.operation === "format" ? "gofmt-check" : `go-${definition.operation}`}`,
		inputSchema,
		contextSchema,
		describe: () => ({
			title: definition.name,
			summary: definition.description,
			description: definition.description,
			resultSchema: { type: "null" },
			effects: ["local-execution", "local-write"],
			credentials: [],
			requiredTools: [],
		}),
		async run(input, _context, actionRuntime) {
			if (!actionRuntime)
				throw new Error("Go validation requires workflow runtime context");
			const { repositoryRoot, workspaceRoot } = await resolveGoWorkspace(
				input.repositoryPath,
				input.workspacePath,
			);
			const packagePatterns = input.packagePatterns ?? ["./..."];
			const buildTags = input.buildTags ?? [];
			const scope = {
				workspacePath: input.workspacePath ?? ".",
				packagePatterns,
				buildTags,
			};
			const sourceFingerprint = await workingTreeFingerprint(repositoryRoot);
			const commands: GoCommandRecord[] = [];
			let outcome: GoOutcome = "passed";
			let failure: string | undefined;
			let failureKind: AgentFailureKind | undefined;
			let selectedFileCount: number | undefined;
			let unformattedFileCount: number | undefined;
			let unformattedFiles: string[] | undefined;
			let executedTestCount: number | undefined;
			let failedTestCount: number | undefined;
			let failedTests: string[] | undefined;

			const execute = async (
				file: string,
				args: string[],
			): Promise<CommandRunResult> => {
				let result: CommandRunResult;
				try {
					result = await runTechnologyCommand(
						file,
						args,
						workspaceRoot,
						runtime,
					);
				} catch (error) {
					const message =
						error instanceof Error ? error.message : String(error);
					const kind =
						error instanceof AgentFailureError ? error.failureKind : undefined;
					commands.push({ file, args, exitCode: null, failure: message });
					throw new GoExecutionError("tool-error", message, kind);
				}
				commands.push(commandRecord(file, args, result));
				if (result.launchErrorCode === "ENOENT")
					throw new GoExecutionError(
						"tool-error",
						`${file} could not be launched (${result.launchErrorCode})${fullOutputReference(result)}`,
						"tool-not-found",
					);
				const commandOutput = [
					result.stderr,
					result.stdout,
					...(result.tail ?? []),
				]
					.filter(Boolean)
					.join("\n");
				if (
					/go:\s+no such tool\b|fork\/exec .*?(?:not found|no such file)/iu.test(
						commandOutput,
					)
				) {
					throw new GoExecutionError(
						"tool-error",
						`${file} reported a missing Go toolchain component${processDiagnostics(result)}${fullOutputReference(result)}`,
						"tool-not-found",
					);
				}
				return result;
			};

			try {
				if (definition.operation === "format") {
					const listCommand = createGoCommand(
						"list",
						packagePatterns,
						buildTags,
					);
					const listResult = await execute(listCommand.file, listCommand.args);
					if (listResult.exitCode !== 0)
						throw new GoExecutionError(
							"command-failure",
							`go list failed while selecting files (exit ${listResult.exitCode})${processDiagnostics(listResult)}${fullOutputReference(listResult)}`,
						);
					const files = await selectedGoFiles(listResult, repositoryRoot);
					selectedFileCount = files.length;
					if (!files.length)
						throw new GoExecutionError(
							"format-failure",
							"No Go source files were selected for formatting",
						);
					const unformatted = new Set<string>();
					for (const batch of formatBatches(files)) {
						const command = createGofmtCheckCommand(batch);
						const result = await execute(command.file, command.args);
						if (result.exitCode !== 0)
							throw new GoExecutionError(
								"command-failure",
								`gofmt could not check selected files (exit ${result.exitCode})${processDiagnostics(result)}${fullOutputReference(result)}`,
							);
						await forEachOutputLine(result, (line) => {
							if (line.trim()) unformatted.add(line.trim());
						});
					}
					unformattedFileCount = unformatted.size;
					unformattedFiles = [...unformatted].slice(0, MAX_REPORTED_PATHS);
					if (unformatted.size)
						throw new GoExecutionError(
							"format-failure",
							`${unformatted.size} selected Go source file(s) need gofmt formatting`,
						);
				} else {
					const command = createGoCommand(
						definition.command,
						packagePatterns,
						buildTags,
					);
					const result = await execute(command.file, command.args);
					if (definition.operation === "test") {
						const failures = await testFailures(result);
						executedTestCount = failures.executed.size;
						failedTestCount = failures.failed.size;
						failedTests = [...failures.failed].slice(0, MAX_REPORTED_PATHS);
						if (result.exitCode !== 0) {
							const testFailure = failures.failed.size > 0;
							throw new GoExecutionError(
								testFailure ? "test-failure" : "command-failure",
								`go test ${testFailure ? "reported failing tests" : "failed before a test failure was reported"} (exit ${result.exitCode})${processDiagnostics(result)}${fullOutputReference(result)}`,
								testFailure ? "test-failure" : undefined,
							);
						}
					} else if (result.exitCode !== 0) {
						throw new GoExecutionError(
							"command-failure",
							`go ${definition.command} failed (exit ${result.exitCode})${processDiagnostics(result)}${fullOutputReference(result)}`,
						);
					}
				}
			} catch (error) {
				if (error instanceof GoExecutionError) {
					outcome = error.outcome;
					failure = error.message;
					failureKind = error.failureKind;
				} else {
					outcome = "tool-error";
					failure = error instanceof Error ? error.message : String(error);
					failureKind =
						error instanceof AgentFailureError ? error.failureKind : undefined;
				}
			}

			const sourceStable =
				sourceFingerprint === (await workingTreeFingerprint(repositoryRoot));
			if (!sourceStable) {
				failureKind = undefined;
				outcome = "source-changed";
				failure = `${definition.name} changed the source tree during execution${failure ? `; ${failure}` : ""}`;
			}
			const result: GoValidationResult = {
				operation: definition.operation,
				scope,
				commands,
				outcome,
				passed: outcome === "passed",
				sourceFingerprint,
				sourceStable,
				...(selectedFileCount === undefined ? {} : { selectedFileCount }),
				...(unformattedFileCount === undefined ? {} : { unformattedFileCount }),
				...(unformattedFiles === undefined ? {} : { unformattedFiles }),
				...(executedTestCount === undefined ? {} : { executedTestCount }),
				...(failedTestCount === undefined ? {} : { failedTestCount }),
				...(failedTests === undefined ? {} : { failedTests }),
				...(failure ? { failure } : {}),
				...(failureKind ? { failureKind } : {}),
			};
			const metadata = actionRuntime.workflowContext.metadata;
			const previous = metadata.get(GO_COMMAND_RESULTS);
			metadata.set(GO_COMMAND_RESULTS, [
				...(Array.isArray(previous) ? previous : []),
				result,
			]);
			if (outcome !== "passed") {
				const message = `${definition.name} ${outcome}: ${failure ?? "validation failed"}`;
				throw failureKind
					? new AgentFailureError(failureKind, message)
					: new Error(message);
			}
			return null;
		},
	};
	return { name: definition.name, description: definition.description, action };
}

export function createGoSteps(
	runtime: TechnologyCommandRuntime = {},
): Step<GoOptions>[] {
	const steps = operationDefinitions.map((definition) =>
		createGoStep(definition, runtime),
	);
	return steps.map((step, index) => ({
		...step,
		...(steps[index + 1] ? { next: steps[index + 1]!.name } : {}),
	}));
}
