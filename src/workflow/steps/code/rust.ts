import { resolve } from "node:path";
import { z } from "zod";
import type { CommandRunResult } from "../../../integrations/command-output.js";
import {
	AgentFailureError,
	type AgentFailureKind,
	fullOutputReference,
	processDiagnostics,
} from "../../../integrations/process-diagnostics.js";
import {
	createRustCommand,
	type RustOperation,
} from "../../../integrations/rust-commands.js";
import { workingTreeFingerprint } from "../../../integrations/source-snapshot.js";
import {
	runTechnologyCommand,
	type TechnologyCommandRuntime,
} from "../../../integrations/technology-commands.js";
import type { Action, Step } from "../../types.js";
import type { FactoryOptions } from "../types.js";

export type RustOptions = FactoryOptions & {
	workspacePath?: string;
	packages?: string[];
	target?: string;
	allTargets?: boolean;
};

export const RUST_COMMAND_RESULTS = "rustCommandResults";
const inputSchema = z
	.object({
		repositoryPath: z
			.string()
			.min(1)
			.describe("Git repository containing the Cargo workspace."),
		workspacePath: z
			.string()
			.min(1)
			.optional()
			.describe(
				"Workspace directory relative to the repository; defaults to the repository root.",
			),
		packages: z
			.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u))
			.min(1)
			.max(64)
			.optional()
			.describe(
				"Explicit Cargo packages; omitted means the selected workspace.",
			),
		target: z
			.string()
			.regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u)
			.optional()
			.describe(
				"Rust target triple for check, test, and clippy; formatting is package-scoped.",
			),
		allTargets: z
			.boolean()
			.optional()
			.describe(
				"Include all Cargo target kinds for check, test, and clippy; defaults to true.",
			),
	})
	.describe("Explicit Rust workspace, package, and target scope.");
const contextSchema = z
	.object({})
	.describe("Rust validation commands need no prior workflow context.");
const operations: readonly {
	operation: RustOperation;
	name: string;
	description: string;
}[] = [
	{
		operation: "check",
		name: "Cargo check",
		description: "Type-check the selected Rust workspace or packages.",
	},
	{
		operation: "test",
		name: "Cargo test",
		description: "Run tests for the selected Rust workspace or packages.",
	},
	{
		operation: "fmt",
		name: "Cargo format check",
		description:
			"Check formatting for all source targets in the selected workspace or packages.",
	},
	{
		operation: "clippy",
		name: "Cargo clippy",
		description: "Run Clippy for the selected Rust workspace or packages.",
	},
];

export type RustCommandResult = {
	operation: RustOperation;
	scope: {
		workspacePath: string;
		packages: string[] | null;
		target: string | null;
		allTargets: boolean | null;
	};
	file: string;
	args: string[];
	exitCode: number | null;
	passed: boolean;
	sourceFingerprint: string;
	sourceStable: boolean;
	outputFile?: string;
	lineCount?: number;
	failure?: string;
	failureKind?: AgentFailureKind;
};
function createRustStep(
	operation: RustOperation,
	name: string,
	description: string,
	runtime: TechnologyCommandRuntime,
): Step<RustOptions> {
	const action: Action<RustOptions, typeof inputSchema, typeof contextSchema> =
		{
			id: `run-${operation === "fmt" ? "cargo-fmt-check" : `cargo-${operation}`}`,
			inputSchema,
			contextSchema,
			describe: () => ({
				title: name,
				summary: description,
				description,
				resultSchema: { type: "null" },
				effects: ["local-execution", "local-write"],
				credentials: [],
				requiredTools: [],
			}),
			async run(input, _context, actionRuntime) {
				if (!actionRuntime)
					throw new Error("Rust validation requires workflow runtime context");
				const repositoryPath = resolve(input.repositoryPath);
				const command = await createRustCommand(
					operation,
					repositoryPath,
					input,
				);
				const sourceFingerprint = await workingTreeFingerprint(repositoryPath);
				const recordEvidence = (evidence: RustCommandResult): void => {
					const previous =
						actionRuntime.workflowContext.metadata.get(RUST_COMMAND_RESULTS);
					actionRuntime.workflowContext.metadata.set(RUST_COMMAND_RESULTS, [
						...(Array.isArray(previous) ? previous : []),
						evidence,
					]);
				};
				let result: CommandRunResult;
				try {
					result = await runTechnologyCommand(
						command.file,
						command.args,
						repositoryPath,
						runtime,
					);
				} catch (error) {
					const failure =
						error instanceof Error ? error.message : String(error);
					const failureKind =
						error instanceof AgentFailureError ? error.failureKind : undefined;
					const sourceStable =
						sourceFingerprint ===
						(await workingTreeFingerprint(repositoryPath));
					const evidence: RustCommandResult = {
						operation,
						scope: command.scope,
						file: command.file,
						args: command.args,
						exitCode: null,
						passed: false,
						sourceFingerprint,
						sourceStable,
						failure,
						...(failureKind ? { failureKind } : {}),
					};
					recordEvidence(evidence);
					throw error;
				}
				const sourceStable =
					sourceFingerprint === (await workingTreeFingerprint(repositoryPath));
				const passed = result.exitCode === 0 && sourceStable;
				const testFailure = operation === "test" && result.exitCode !== 0;
				const evidence: RustCommandResult = {
					operation,
					scope: command.scope,
					file: command.file,
					args: command.args,
					exitCode: result.exitCode,
					passed,
					sourceFingerprint,
					sourceStable,
					...(result.outputFile ? { outputFile: result.outputFile } : {}),
					...(result.lineCount === undefined
						? {}
						: { lineCount: result.lineCount }),
					...(testFailure ? { failureKind: "test-failure" as const } : {}),
				};
				recordEvidence(evidence);
				if (!sourceStable)
					throw new Error(
						`${name} changed the source tree during execution; no passing command result was recorded${fullOutputReference(result)}`,
					);
				if (result.exitCode !== 0) {
					const message = `${name} failed (exit ${result.exitCode})${processDiagnostics(result)}${fullOutputReference(result)}`;
					if (testFailure) throw new AgentFailureError("test-failure", message);
					throw new Error(message);
				}
				return null;
			},
		};
	return { name, description, action };
}

export function createRustSteps(
	runtime: TechnologyCommandRuntime = {},
): Step<RustOptions>[] {
	const steps = operations.map(({ operation, name, description }) =>
		createRustStep(operation, name, description, runtime),
	);
	return steps.map((step, index) => ({
		...step,
		...(steps[index + 1] ? { next: steps[index + 1]!.name } : {}),
	}));
}
