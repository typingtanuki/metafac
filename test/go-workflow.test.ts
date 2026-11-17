import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { createGoCommand } from "../src/integrations/go-commands.js";
import { runWorkflow } from "../src/workflow/runner.js";
import {
	createGoSteps,
	GO_COMMAND_RESULTS,
	type GoOptions,
} from "../src/workflow/steps/code/go.js";
import type { Workflow, WorkflowContext } from "../src/workflow/types.js";
import { invokeAction } from "./workflow-contract-helpers.js";

const git = promisify(execFile);
const pattern = "./pkg/...";
const tags = ["integration"];

async function repository() {
	const root = await mkdtemp(join(tmpdir(), "metafac-go-workflow-"));
	const module = join(root, "module");
	await mkdir(join(module, "pkg"), { recursive: true });
	await writeFile(
		join(module, "go.mod"),
		"module example.test/sample\n\ngo 1.23\n",
	);
	await writeFile(
		join(module, "pkg", "sample.go"),
		"package sample\n\nfunc Value() int { return 1 }\n",
	);
	await writeFile(
		join(module, "pkg", "sample_test.go"),
		'package sample\n\nimport "testing"\n\nfunc TestValue(t *testing.T) { if Value() != 1 { t.Fatal("wrong value") } }\n',
	);
	await git("git", ["init", "-q"], { cwd: root });
	await git("git", ["add", "."], { cwd: root });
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
	return { root, module, sourceFile: join(module, "pkg", "sample.go") };
}

function workflow(
	steps: ReturnType<typeof createGoSteps>,
): Workflow<GoOptions> {
	return {
		name: "Go validation",
		description: "Test Go tool steps.",
		startStep: steps[0]!.name,
		steps,
	};
}

function testContext(): WorkflowContext {
	return {
		id: "go-run",
		workflowName: "Go validation",
		startedAt: new Date().toISOString(),
		status: "running",
		steps: [],
		metadata: new Map(),
	};
}

test("Go steps run scoped build, JSON tests, format check, and vet with build tags", async () => {
	const { root, module, sourceFile } = await repository();
	try {
		const calls: Array<{ file: string; args: string[]; cwd: string }> = [];
		const steps = createGoSteps({
			run: async (file, args, cwd) => {
				calls.push({ file, args, cwd });
				if (file === "go" && args[0] === "list")
					return {
						exitCode: 0,
						stdout: `${sourceFile}\n${join(module, "pkg", "sample_test.go")}\n`,
					};
				if (args[0] === "test")
					return {
						exitCode: 0,
						stdout: JSON.stringify({
							Action: "pass",
							Package: "example.test/sample/pkg",
							Test: "TestValue",
						}),
					};
				return { exitCode: 0, stdout: "" };
			},
		});
		const result = await runWorkflow(
			workflow(steps),
			{
				prompt: "Validate Go",
				repositoryPath: root,
				workspacePath: "module",
				packagePatterns: [pattern],
				buildTags: tags,
			},
			{ output: "silent" },
		);
		assert.deepEqual(
			calls.map((call) => call.args[0]),
			["build", "test", "list", "-l", "vet"],
		);
		assert.ok(calls.every((call) => call.cwd === module));
		assert.ok(
			calls
				.filter((call) => call.file === "go")
				.every((call) => call.args.includes(`-tags=${tags[0]}`)),
		);
		assert.ok(
			calls
				.filter((call) => call.file === "go")
				.every((call) => call.args.includes(pattern)),
		);
		assert.ok(calls[1]!.args.includes("-json"));
		assert.deepEqual(calls[3]!.args.slice(1), [
			sourceFile,
			join(module, "pkg", "sample_test.go"),
		]);
		const evidence = result.metadata.get(GO_COMMAND_RESULTS);
		assert.ok(Array.isArray(evidence));
		assert.deepEqual(
			evidence.map((entry) => entry.outcome),
			["passed", "passed", "passed", "passed"],
		);
		assert.equal(evidence[1].executedTestCount, 1);
		assert.equal(evidence[2].selectedFileCount, 2);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("Go tests distinguish test failures from unavailable tools", async () => {
	const { root } = await repository();
	try {
		const failing = createGoSteps({
			run: async () => ({
				exitCode: 1,
				stdout: [
					JSON.stringify({
						Action: "fail",
						Package: "example.test/sample/pkg",
						Test: "TestValue",
					}),
					JSON.stringify({
						Action: "fail",
						Package: "example.test/sample/pkg",
					}),
				].join("\n"),
			}),
		})[1]!;
		const testRun = testContext();
		await assert.rejects(
			Promise.resolve(
				invokeAction(failing.action!, { repositoryPath: root }, testRun),
			),
			/Go tests test-failure/,
		);
		const failed = testRun.metadata.get(GO_COMMAND_RESULTS);
		assert.ok(Array.isArray(failed));
		assert.equal(failed[0].outcome, "test-failure");
		assert.deepEqual(failed[0].failedTests, [
			"example.test/sample/pkg:TestValue",
		]);
		assert.equal(failed[0].failureKind, "test-failure");

		const unavailable = createGoSteps({
			run: async () => ({ exitCode: 127, launchErrorCode: "ENOENT" }),
		})[0]!;
		const toolRun = testContext();
		await assert.rejects(
			Promise.resolve(
				invokeAction(unavailable.action!, { repositoryPath: root }, toolRun),
			),
			/Go build tool-error.*go is not installed/,
		);
		const toolFailure = toolRun.metadata.get(GO_COMMAND_RESULTS);
		assert.ok(Array.isArray(toolFailure));
		assert.equal(toolFailure[0].outcome, "tool-error");
		assert.equal(toolFailure[0].failureKind, "tool-not-found");
		const incompleteToolchain = createGoSteps({
			run: async () => ({ exitCode: 2, stderr: 'go: no such tool "compile"' }),
		})[0]!;
		const missingCompilerRun = testContext();
		await assert.rejects(
			Promise.resolve(
				invokeAction(
					incompleteToolchain.action!,
					{ repositoryPath: root },
					missingCompilerRun,
				),
			),
			/missing Go toolchain component/,
		);
		const missingCompiler = missingCompilerRun.metadata.get(GO_COMMAND_RESULTS);
		assert.ok(Array.isArray(missingCompiler));
		assert.equal(missingCompiler[0].outcome, "tool-error");
		assert.equal(missingCompiler[0].failureKind, "tool-not-found");

		const timeoutRun = testContext();
		const timedOut = createGoSteps({
			run: async () => ({ exitCode: 124, timedOut: true }),
		})[0]!;
		await assert.rejects(
			Promise.resolve(
				invokeAction(timedOut.action!, { repositoryPath: root }, timeoutRun),
			),
			/timed out/u,
		);
		const timeoutFailure = timeoutRun.metadata.get(GO_COMMAND_RESULTS);
		assert.ok(Array.isArray(timeoutFailure));
		assert.equal(timeoutFailure[0].failureKind, "timeout");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("Go format check reports selected unformatted files and rejects unsafe scope", async () => {
	const { root, sourceFile } = await repository();
	try {
		const step = createGoSteps({
			run: async (file, args) => {
				if (file === "gofmt") assert.equal(args[0], "-l");
				return file === "go"
					? { exitCode: 0, stdout: `${sourceFile}\n` }
					: { exitCode: 0, stdout: `${sourceFile}\n` };
			},
		})[2]!;
		const context = testContext();
		await assert.rejects(
			Promise.resolve(
				invokeAction(
					step.action!,
					{ repositoryPath: root, packagePatterns: [pattern] },
					context,
				),
			),
			/Go format check format-failure/,
		);
		const format = context.metadata.get(GO_COMMAND_RESULTS);
		assert.ok(Array.isArray(format));
		assert.equal(format[0].unformattedFileCount, 1);
		assert.deepEqual(format[0].unformattedFiles, [sourceFile]);
		assert.throws(
			() => createGoCommand("build", ["--help"]),
			/package patterns/,
		);
		assert.throws(
			() => createGoCommand("vet", ["../outside"]),
			/package patterns/,
		);
		assert.throws(
			() => createGoCommand("test", [pattern], ["--tags"]),
			/build-tag identifiers/,
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
