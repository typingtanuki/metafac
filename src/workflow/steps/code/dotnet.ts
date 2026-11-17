import { readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";
import type { CommandRunResult } from "../../../integrations/command-output.js";
import {
	createDotnetCommand,
	createDotnetPropertiesCommand,
	createDotnetSolutionListCommand,
	type DotnetCommand,
	type DotnetOperation,
	resolveDotnetTarget,
} from "../../../integrations/dotnet-commands.js";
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

export const DOTNET_VALIDATION_RESULTS = "dotnetValidationResults";
export type DotnetOptions = {
	repositoryPath: string;
	targetPath: string;
	configuration?: string;
	testFilter?: string;
};
type DotnetOperationName = DotnetOperation | "solution-projects" | "frameworks";
type DotnetOutcome =
	| "passed"
	| "command-failure"
	| "format-failure"
	| "tool-error"
	| "invalid-output"
	| "source-changed";
type DotnetCommandRecord = {
	operation: DotnetOperationName;
	targetPath: string;
	args: string[];
	exitCode: number | null;
	outputFile?: string;
	lineCount?: number;
	failure?: string;
};
type DotnetProjectFrameworks = {
	projectPath: string;
	targetFrameworks: string[];
};
export type DotnetValidationResult = {
	scope: {
		targetPath: string;
		configuration: string;
		targetFrameworks: DotnetProjectFrameworks[];
		testFilter: string | null;
	};
	commands: DotnetCommandRecord[];
	outcome: DotnetOutcome;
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
			.describe(
				"Git repository containing the selected .NET solution or project.",
			),
		targetPath: z
			.string()
			.min(1)
			.describe(
				"Repository-relative .sln, .slnx, .csproj, .fsproj, or .vbproj file.",
			),
		configuration: z
			.string()
			.regex(/^[A-Za-z0-9_-]{1,64}$/u)
			.optional()
			.describe("MSBuild configuration; defaults to Debug."),
		testFilter: z
			.string()
			.min(1)
			.max(2048)
			.refine((value) => value.trim().length > 0)
			.optional()
			.describe(
				"Optional dotnet test filter expression, passed as one argument and recorded in the result.",
			),
	})
	.describe(
		"Explicit .NET solution/project, build configuration, and optional test filter.",
	);
const contextSchema = z
	.object({})
	.describe(".NET validation does not require prior workflow context.");
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_PROJECTS = 256;
const commandOperations = ["build", "test", "format"] as const;

class DotnetExecutionError extends Error {
	constructor(
		readonly outcome: Exclude<DotnetOutcome, "passed" | "source-changed">,
		message: string,
		failureKind?: AgentFailureKind,
	) {
		super(message);
		this.failureKind =
			failureKind ??
			(outcome === "invalid-output" ? "malformed-output" : undefined);
	}
	readonly failureKind?: AgentFailureKind;
}

function isWithin(parent: string, candidate: string): boolean {
	const path = relative(parent, candidate);
	return (
		path === "" ||
		(path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path))
	);
}

async function outputText(result: CommandRunResult): Promise<string> {
	if (result.stdout !== undefined) return result.stdout;
	if (!result.outputFile)
		throw new DotnetExecutionError(
			"invalid-output",
			"The .NET command did not retain output required for framework discovery",
		);
	const output = await readFile(result.outputFile);
	if (output.byteLength > MAX_OUTPUT_BYTES)
		throw new DotnetExecutionError(
			"invalid-output",
			"The .NET discovery output exceeded the 1 MiB safety limit",
		);
	return output.toString("utf8");
}

function commandRecord(
	operation: DotnetOperationName,
	targetPath: string,
	args: string[],
	result: CommandRunResult,
): DotnetCommandRecord {
	return {
		operation,
		targetPath,
		args,
		exitCode: result.exitCode,
		...(result.outputFile ? { outputFile: result.outputFile } : {}),
		...(result.lineCount === undefined ? {} : { lineCount: result.lineCount }),
		...(result.launchErrorCode
			? { failure: `dotnet failed to launch (${result.launchErrorCode})` }
			: {}),
	};
}

function parseJsonOutput(text: string): unknown {
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start < 0 || end < start)
		throw new DotnetExecutionError(
			"invalid-output",
			"MSBuild did not return a JSON property result",
		);
	try {
		return JSON.parse(text.slice(start, end + 1)) as unknown;
	} catch {
		throw new DotnetExecutionError(
			"invalid-output",
			"MSBuild returned malformed JSON for target framework properties",
		);
	}
}

function targetFrameworksFrom(result: unknown): string[] {
	if (
		!result ||
		typeof result !== "object" ||
		!("Properties" in result) ||
		!result.Properties ||
		typeof result.Properties !== "object"
	) {
		throw new DotnetExecutionError(
			"invalid-output",
			"MSBuild JSON did not contain a Properties object",
		);
	}
	const properties = result.Properties as Record<string, unknown>;
	const single =
		typeof properties.TargetFramework === "string"
			? properties.TargetFramework
			: "";
	const multiple =
		typeof properties.TargetFrameworks === "string"
			? properties.TargetFrameworks
			: "";
	return [
		...new Set(
			[single, ...multiple.split(";")]
				.map((value) => value.trim())
				.filter(Boolean),
		),
	];
}

function solutionProjects(text: string): string[] {
	const projects = text
		.split(/\r?\n/u)
		.map((line) => line.trim())
		.filter((line) => /\.(?:csproj|fsproj|vbproj)$/iu.test(line));
	return [...new Set(projects)];
}

async function projectPaths(
	root: string,
	target: string,
	displayPath: string,
	isSolution: boolean,
	runtime: TechnologyCommandRuntime,
	commands: DotnetCommandRecord[],
): Promise<{ path: string; absolute: string }[]> {
	if (!isSolution) return [{ path: displayPath, absolute: target }];
	const command = createDotnetSolutionListCommand(target);
	const result = await executeCommand(
		command,
		displayPath,
		root,
		"solution-projects",
		runtime,
		commands,
	);
	const listed = solutionProjects(await outputText(result));
	if (listed.length === 0 || listed.length > MAX_PROJECTS)
		throw new DotnetExecutionError(
			"invalid-output",
			`Solution project list must contain between 1 and ${MAX_PROJECTS} supported project files`,
		);
	const paths: { path: string; absolute: string }[] = [];
	for (const listedPath of listed) {
		const candidate = resolve(
			dirname(target),
			listedPath.replace(/[\\/]/gu, sep),
		);
		const canonical = await realpath(candidate);
		if (!isWithin(root, canonical))
			throw new DotnetExecutionError(
				"invalid-output",
				`Solution project resolves outside the repository: ${listedPath}`,
			);
		paths.push({
			path: relative(root, canonical).split(sep).join("/"),
			absolute: canonical,
		});
	}
	return paths;
}

async function executeCommand(
	command: DotnetCommand,
	targetPath: string,
	cwd: string,
	operation: DotnetOperationName,
	runtime: TechnologyCommandRuntime,
	commands: DotnetCommandRecord[],
): Promise<CommandRunResult> {
	let result: CommandRunResult;
	try {
		result = await runTechnologyCommand(
			command.file,
			command.args,
			cwd,
			runtime,
		);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const failureKind =
			error instanceof AgentFailureError ? error.failureKind : undefined;
		commands.push({
			operation,
			targetPath,
			args: command.args,
			exitCode: null,
			failure: message,
		});
		throw new DotnetExecutionError("tool-error", message, failureKind);
	}
	commands.push(commandRecord(operation, targetPath, command.args, result));
	if (result.launchErrorCode === "ENOENT")
		throw new DotnetExecutionError(
			"tool-error",
			`dotnet could not be launched (${result.launchErrorCode})${fullOutputReference(result)}`,
			"tool-not-found",
		);
	if (result.exitCode !== 0) {
		const outcome =
			operation === "format" ? "format-failure" : "command-failure";
		const failureKind = operation === "test" ? "test-failure" : undefined;
		throw new DotnetExecutionError(
			outcome,
			`dotnet ${operation} failed (exit ${result.exitCode})${processDiagnostics(result)}${fullOutputReference(result)}`,
			failureKind,
		);
	}
	return result;
}

function createDotnetStep(
	runtime: TechnologyCommandRuntime,
): Step<DotnetOptions> {
	const description =
		"Build and test a selected .NET solution/project, check formatting, and report target frameworks and test filter.";
	const action: Action<
		DotnetOptions,
		typeof inputSchema,
		typeof contextSchema
	> = {
		id: "run-dotnet-validation",
		inputSchema,
		contextSchema,
		describe: () => ({
			title: "Run .NET validations",
			summary: description,
			description,
			resultSchema: { type: "null" },
			effects: ["local-execution", "local-write"],
			credentials: [],
			requiredTools: [],
		}),
		async run(input, _context, actionRuntime) {
			if (!actionRuntime)
				throw new Error(".NET validation requires workflow runtime context");
			const target = await resolveDotnetTarget(
				input.repositoryPath,
				input.targetPath,
			);
			const configuration = input.configuration ?? "Debug";
			const testFilter = input.testFilter ?? null;
			const sourceFingerprint = await workingTreeFingerprint(
				target.repositoryRoot,
			);
			const commands: DotnetCommandRecord[] = [];
			let targetFrameworks: DotnetProjectFrameworks[] = [];
			let outcome: DotnetOutcome = "passed";
			let failure: string | undefined;
			let failureKind: AgentFailureKind | undefined;

			try {
				const projects = await projectPaths(
					target.repositoryRoot,
					target.target,
					target.targetPath,
					target.kind === "solution",
					runtime,
					commands,
				);
				targetFrameworks = [];
				for (const project of projects) {
					const command = createDotnetPropertiesCommand(
						project.absolute,
						configuration,
					);
					const result = await executeCommand(
						command,
						project.path,
						target.repositoryRoot,
						"frameworks",
						runtime,
						commands,
					);
					targetFrameworks.push({
						projectPath: project.path,
						targetFrameworks: targetFrameworksFrom(
							parseJsonOutput(await outputText(result)),
						),
					});
				}
				for (const operation of commandOperations) {
					const command = createDotnetCommand(
						operation,
						target.target,
						configuration,
						operation === "test" ? input.testFilter : undefined,
					);
					await executeCommand(
						command,
						target.targetPath,
						target.repositoryRoot,
						operation,
						runtime,
						commands,
					);
				}
			} catch (error) {
				if (error instanceof DotnetExecutionError) {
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
				sourceFingerprint ===
				(await workingTreeFingerprint(target.repositoryRoot));
			if (!sourceStable) {
				failureKind = undefined;
				outcome = "source-changed";
				failure = `dotnet validation changed the source tree${failure ? `; ${failure}` : ""}`;
			}
			const result: DotnetValidationResult = {
				scope: {
					targetPath: target.targetPath,
					configuration,
					targetFrameworks,
					testFilter,
				},
				commands,
				outcome,
				passed: outcome === "passed",
				sourceFingerprint,
				sourceStable,
				...(failure ? { failure } : {}),
				...(failureKind ? { failureKind } : {}),
			};
			const metadata = actionRuntime.workflowContext.metadata;
			const previous = metadata.get(DOTNET_VALIDATION_RESULTS);
			metadata.set(DOTNET_VALIDATION_RESULTS, [
				...(Array.isArray(previous) ? previous : []),
				result,
			]);
			if (outcome !== "passed") {
				const message = `.NET validation ${outcome}: ${failure ?? "validation failed"}`;
				throw failureKind
					? new AgentFailureError(failureKind, message)
					: new Error(message);
			}
			return null;
		},
	};
	return { name: "Run .NET validations", description, action };
}

export function createDotnetSteps(
	runtime: TechnologyCommandRuntime = {},
): Step<DotnetOptions>[] {
	return [createDotnetStep(runtime)];
}
