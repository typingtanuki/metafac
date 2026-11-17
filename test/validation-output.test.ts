import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import {
	type CommandRunResult,
	runLoggedCommand,
} from "../src/integrations/command-output.js";
import { runCompiler } from "../src/integrations/compilers.js";
import { runContainerCheck } from "../src/integrations/container-check.js";
import { runLinter } from "../src/integrations/linters.js";
import { AgentFailureError } from "../src/integrations/process-diagnostics.js";
import { runStaticAnalysis } from "../src/integrations/static-analysis.js";
import { runTechnologyCommand } from "../src/integrations/technology-commands.js";
import { runUnitTests } from "../src/integrations/unit-tests.js";
import { runWorkflow } from "../src/workflow/runner.js";
import { createTechnologySteps } from "../src/workflow/steps/code/technology-commands.js";
import type { Workflow } from "../src/workflow/types.js";

const root = await mkdtemp(join(tmpdir(), "metafac-validation-output-"));
const git = promisify(execFile);
await git("git", ["init", "-q"], { cwd: root });
await git(
	"git",
	[
		"-c",
		"user.name=Test",
		"-c",
		"user.email=test@example.test",
		"commit",
		"--allow-empty",
		"-qm",
		"initialize",
	],
	{ cwd: root },
);
const outputDirectories = new Set<string>();
type ValidationResult = {
	passed: boolean;
	exitCode: number;
	summary: string;
	outputFile?: string;
	lineCount?: number;
};
type ValidationIntegration = {
	name: string;
	invoke: () => Promise<ValidationResult>;
};

async function captureStdout<T>(
	action: () => Promise<T>,
): Promise<{ result: T; output: string }> {
	let output = "";
	const originalWrite = process.stdout.write;
	process.stdout.write = ((chunk: string | Uint8Array) => {
		output += chunk.toString();
		return true;
	}) as typeof process.stdout.write;
	try {
		return { result: await action(), output };
	} finally {
		process.stdout.write = originalWrite;
	}
}

function loggedRuntime(script: string): () => Promise<CommandRunResult> {
	return async () => {
		const result = await runLoggedCommand({
			file: process.execPath,
			args: ["-e", script],
			cwd: root,
			tailLines: 30,
			printTail: false,
		});
		outputDirectories.add(dirname(result.outputFile));
		return result;
	};
}

function assertConciseResult(
	result: {
		passed: boolean;
		summary: string;
		outputFile?: string;
		lineCount?: number;
	},
	capturedOutput: string,
	passed: boolean,
	detail: string,
): asserts result is typeof result & { outputFile: string; lineCount: number } {
	assert.equal(result.passed, passed);
	assert.ok(result.outputFile);
	assert.equal(result.lineCount, 1);
	assert.match(result.summary, new RegExp(result.outputFile));
	assert.doesNotMatch(capturedOutput, new RegExp(detail));
	assert.match(
		capturedOutput,
		new RegExp(`Full output: ${result.outputFile} \\(1 lines\\)`),
	);
}

test.after(async () => {
	await rm(root, { recursive: true, force: true });
	await Promise.all(
		[...outputDirectories].map((directory) =>
			rm(directory, { recursive: true, force: true }),
		),
	);
});

test("validation integrations retain successful command output without printing it", async () => {
	const detail = "validation success detail";
	const script = `console.log(${JSON.stringify(detail)})`;
	const run = loggedRuntime(script);
	const integrations: ValidationIntegration[] = [
		{
			name: "compiler",
			invoke: () =>
				runCompiler({ projectPath: root, compiler: "tsc" }, { run }),
		},
		{
			name: "linter",
			invoke: () => runLinter({ projectPath: root, tool: "eslint" }, { run }),
		},
		{
			name: "unit tests",
			invoke: () =>
				runUnitTests({ projectPath: root, framework: "node" }, { run }),
		},
		{
			name: "static analysis",
			invoke: () =>
				runStaticAnalysis(
					root,
					{ name: "Analyzer", file: "unused", args: ["unused"] },
					{ run },
				),
		},
		{
			name: "container check",
			invoke: () =>
				runContainerCheck(
					{
						repositoryPath: root,
						provider: "docker",
						image: "node:22",
						command: ["true"],
					},
					{ run },
				),
		},
	];

	for (const integration of integrations) {
		const captured = await captureStdout(integration.invoke);
		assertConciseResult(captured.result, captured.output, true, detail);
		assert.equal(
			await readFile(captured.result.outputFile, "utf8"),
			`${detail}\n`,
			integration.name,
		);
	}
});

test("validation integrations sanitize bounded failure diagnostics but preserve raw logs", async () => {
	const rawDiagnostic = "API_TOKEN=validation-secret failure detail";
	const script = `console.error(${JSON.stringify(rawDiagnostic)}); process.exitCode = 9`;
	const run = loggedRuntime(script);
	const integrations: ValidationIntegration[] = [
		{
			name: "compiler",
			invoke: () =>
				runCompiler({ projectPath: root, compiler: "tsc" }, { run }),
		},
		{
			name: "linter",
			invoke: () => runLinter({ projectPath: root, tool: "eslint" }, { run }),
		},
		{
			name: "unit tests",
			invoke: () =>
				runUnitTests({ projectPath: root, framework: "node" }, { run }),
		},
		{
			name: "static analysis",
			invoke: () =>
				runStaticAnalysis(
					root,
					{ name: "Analyzer", file: "unused", args: ["unused"] },
					{ run },
				),
		},
		{
			name: "container check",
			invoke: () =>
				runContainerCheck(
					{
						repositoryPath: root,
						provider: "docker",
						image: "node:22",
						command: ["true"],
					},
					{ run },
				),
		},
	];

	for (const integration of integrations) {
		const captured = await captureStdout(integration.invoke);
		assertConciseResult(
			captured.result,
			captured.output,
			false,
			"failure detail",
		);
		assert.equal(captured.result.exitCode, 9, integration.name);
		assert.match(
			captured.result.summary,
			/API_TOKEN=\[REDACTED\]/,
			integration.name,
		);
		assert.doesNotMatch(
			captured.result.summary,
			/validation-secret/,
			integration.name,
		);
		assert.equal(
			await readFile(captured.result.outputFile, "utf8"),
			`${rawDiagnostic}\n`,
			integration.name,
		);
	}
});

test("validation integrations fail explicitly on timeout and retain its log reference", async () => {
	const timedOut = await captureStdout(() =>
		runLoggedCommand({
			file: process.execPath,
			args: ["-e", "setInterval(() => {}, 1000)"],
			cwd: root,
			timeoutMs: 250,
			printTail: false,
		}),
	);
	outputDirectories.add(dirname(timedOut.result.outputFile));
	assert.equal(timedOut.result.timedOut, true);

	const operations = [
		{
			name: "compiler",
			invoke: () =>
				runCompiler(
					{ projectPath: root, compiler: "tsc" },
					{ run: async () => timedOut.result },
				),
		},
		{
			name: "linter",
			invoke: () =>
				runLinter(
					{ projectPath: root, tool: "eslint" },
					{ run: async () => timedOut.result },
				),
		},
		{
			name: "unit tests",
			invoke: () =>
				runUnitTests(
					{ projectPath: root, framework: "node" },
					{ run: async () => timedOut.result },
				),
		},
		{
			name: "static analysis",
			invoke: () =>
				runStaticAnalysis(
					root,
					{ name: "Analyzer", file: "unused", args: ["unused"] },
					{ run: async () => timedOut.result },
				),
		},
		{
			name: "container check",
			invoke: () =>
				runContainerCheck(
					{
						repositoryPath: root,
						provider: "docker",
						image: "node:22",
						command: ["true"],
					},
					{ run: async () => timedOut.result },
				),
		},
		{
			name: "technology command",
			invoke: () =>
				runTechnologyCommand("test-tool", [], root, {
					run: async () => timedOut.result,
				}),
		},
	];

	for (const operation of operations) {
		await assert.rejects(operation.invoke(), (error: Error) => {
			assert.match(error.message, /timed out/i, operation.name);
			assert.ok(
				error.message.includes(timedOut.result.outputFile),
				operation.name,
			);
			if (operation.name === "technology command") {
				assert.ok(error instanceof AgentFailureError);
				assert.equal(error.failureKind, "timeout");
			}
			return true;
		});
	}
});

test("validation integrations treat missing executables as failures with retained logs", async () => {
	const missing = await captureStdout(() =>
		runLoggedCommand({
			file: join(root, "missing-executable"),
			args: [],
			cwd: root,
			printTail: false,
		}),
	);
	outputDirectories.add(dirname(missing.result.outputFile));
	assert.equal(missing.result.launchErrorCode, "ENOENT");
	assert.equal(missing.result.exitCode, 127);

	const operations = [
		{
			name: "compiler",
			invoke: () =>
				runCompiler(
					{ projectPath: root, compiler: "tsc" },
					{ run: async () => missing.result },
				),
		},
		{
			name: "linter",
			invoke: () =>
				runLinter(
					{ projectPath: root, tool: "eslint" },
					{ run: async () => missing.result },
				),
		},
		{
			name: "unit tests",
			invoke: () =>
				runUnitTests(
					{ projectPath: root, framework: "node" },
					{ run: async () => missing.result },
				),
		},
		{
			name: "static analysis",
			invoke: () =>
				runStaticAnalysis(
					root,
					{ name: "Analyzer", file: "missing-analyzer", args: ["unused"] },
					{ run: async () => missing.result },
				),
		},
		{
			name: "container check",
			invoke: () =>
				runContainerCheck(
					{
						repositoryPath: root,
						provider: "docker",
						image: "node:22",
						command: ["true"],
					},
					{ run: async () => missing.result },
				),
		},
		{
			name: "technology command",
			invoke: () =>
				runTechnologyCommand("missing-tool", [], root, {
					run: async () => missing.result,
				}),
		},
	];

	for (const operation of operations) {
		await assert.rejects(operation.invoke(), (error: Error) => {
			assert.match(error.message, /not installed/i, operation.name);
			assert.ok(
				error.message.includes(missing.result.outputFile),
				operation.name,
			);
			if (operation.name === "technology command") {
				assert.ok(error instanceof AgentFailureError);
				assert.equal(error.failureKind, "tool-not-found");
			}
			return true;
		});
	}
});

test("technology workflow failures show sanitized diagnostics and the retained-log path", async () => {
	const rawDiagnostic = "API_TOKEN=workflow-secret build failure";
	const step = createTechnologySteps("npm", {
		run: loggedRuntime(
			`console.error(${JSON.stringify(rawDiagnostic)}); process.exitCode = 5`,
		),
	})[0]!;
	const workflow: Workflow<{ repositoryPath: string }> = {
		name: "Logged technology command",
		description: "Ensure actionable logs reach workflow failures.",
		startStep: step.name,
		steps: [step],
	};
	const captured = await captureStdout(async () => {
		await assert.rejects(
			runWorkflow(workflow, { repositoryPath: root }),
			(error: Error) => {
				assert.match(error.message, /npm build failed \(exit 5\)/);
				assert.match(error.message, /API_TOKEN=\[REDACTED\]/);
				assert.doesNotMatch(error.message, /workflow-secret/);
				assert.match(error.message, /Full output: .*output\.log \(1 lines\)/);
				return true;
			},
		);
	});
	assert.doesNotMatch(captured.output, /workflow-secret|build failure/);
});

test("technology command default runner retains output on success and failure", async () => {
	const success = await captureStdout(() =>
		runTechnologyCommand(
			process.execPath,
			["-e", "console.log('technology detail')"],
			root,
		),
	);
	outputDirectories.add(dirname(success.result.outputFile!));
	assert.equal(success.result.exitCode, 0);
	assert.equal(success.result.lineCount, 1);
	assert.equal(
		await readFile(success.result.outputFile!, "utf8"),
		"technology detail\n",
	);
	assert.doesNotMatch(success.output, /technology detail/);
	assert.match(
		success.output,
		new RegExp(
			`Full output: ${success.result.outputFile} \\(1 lines\\)\\. Exit code: 0`,
		),
	);

	const failure = await captureStdout(() =>
		runTechnologyCommand(
			process.execPath,
			["-e", "console.error('technology failure'); process.exitCode = 11"],
			root,
		),
	);
	outputDirectories.add(dirname(failure.result.outputFile!));
	assert.equal(failure.result.exitCode, 11);
	assert.equal(
		await readFile(failure.result.outputFile!, "utf8"),
		"technology failure\n",
	);
	assert.doesNotMatch(failure.output, /technology failure/);
	assert.match(
		failure.output,
		new RegExp(
			`Full output: ${failure.result.outputFile} \\(1 lines\\)\\. Exit code: 11`,
		),
	);
});
