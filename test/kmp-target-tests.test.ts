import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { AgentFailureError } from "../src/integrations/process-diagnostics.js";
import {
	createKmpTestSteps,
	KMP_TEST_RESULTS,
	type KmpTestTarget,
} from "../src/workflow/steps/code/kmp-tests.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { invokeAction } from "./workflow-contract-helpers.js";

const git = promisify(execFile);

async function repository() {
	const root = await mkdtemp(join(tmpdir(), "metafac-kmp-target-tests-"));
	await writeFile(join(root, "gradlew"), "");
	await writeFile(
		join(root, "build.gradle.kts"),
		'plugins { kotlin("multiplatform") version "2.0.0" }\n',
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
	return root;
}

function context(): WorkflowContext {
	return {
		id: "kmp-test-run",
		workflowName: "KMP tests",
		startedAt: new Date().toISOString(),
		status: "running",
		steps: [],
		metadata: new Map(),
	};
}

const targets: KmpTestTarget[] = [
	{ target: "JVM", task: "jvmTest" },
	{ target: "JS Node", task: "jsNodeTest" },
	{ target: "iOS Simulator", task: ":shared:iosSimulatorArm64Test" },
];

test("KMP tests report caller-selected target execution, skipped, and unavailable status", async () => {
	const root = await repository();
	try {
		const calls: { file: string; args: string[]; cwd: string }[] = [];
		const workflowContext = context();
		const runtime = {
			async run(file: string, args: string[], cwd: string) {
				calls.push({ file, args, cwd });
				const task = args[0];
				if (task === "jvmTest")
					return { exitCode: 0, stdout: "> Task :jvmTest\nBUILD SUCCESSFUL\n" };
				if (task === "jsNodeTest")
					return {
						exitCode: 0,
						stdout: "> Task :jsNodeTest UP-TO-DATE\nBUILD SUCCESSFUL\n",
					};
				return {
					exitCode: 1,
					stdout:
						"Task ':shared:iosSimulatorArm64Test' not found in project ':shared'.\n",
				};
			},
		};
		await invokeAction(
			createKmpTestSteps(targets, runtime)[0]!.action!,
			{ repositoryPath: root },
			workflowContext,
		);

		assert.ok(
			calls.every((call) => call.file === "./gradlew" && call.cwd === root),
		);
		assert.deepEqual(
			calls.map((call) => call.args),
			[
				["jvmTest", "--console=plain"],
				["jsNodeTest", "--console=plain"],
				[":shared:iosSimulatorArm64Test", "--console=plain"],
			],
		);
		const results = workflowContext.metadata.get(KMP_TEST_RESULTS) as {
			outcome: string;
			targets: { target: string; status: string; gradleOutcome?: string }[];
		}[];
		assert.equal(results[0]!.outcome, "passed");
		assert.deepEqual(
			results[0]!.targets.map(({ target, status, gradleOutcome }) => [
				target,
				status,
				gradleOutcome,
			]),
			[
				["JVM", "executed", undefined],
				["JS Node", "skipped", "UP-TO-DATE"],
				["iOS Simulator", "unavailable", undefined],
			],
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("KMP task failures do not suppress later target reports; allTests is rejected", async () => {
	const root = await repository();
	try {
		const workflowContext = context();
		const runtime = {
			async run(_file: string, args: string[]) {
				if (args[0] === "iosTest")
					return {
						exitCode: 1,
						stdout: "> Task :iosTest FAILED\nBUILD FAILED\n",
					};
				return { exitCode: 0, stdout: "> Task :jvmTest\nBUILD SUCCESSFUL\n" };
			},
		};
		const selected = [
			{ target: "iOS", task: "iosTest" },
			{ target: "JVM", task: "jvmTest" },
		];
		await assert.rejects(
			async () =>
				invokeAction(
					createKmpTestSteps(selected, runtime)[0]!.action!,
					{ repositoryPath: root },
					workflowContext,
				),
			/KMP target tests failed/u,
		);
		const results = workflowContext.metadata.get(KMP_TEST_RESULTS) as {
			outcome: string;
			failureKind?: string;
			targets: { status: string }[];
		}[];
		assert.equal(results[0]!.outcome, "failed");
		assert.equal(results[0]!.failureKind, "test-failure");
		assert.deepEqual(
			results[0]!.targets.map(({ status }) => status),
			["failed", "executed"],
		);
		assert.throws(
			() => createKmpTestSteps([{ target: "All", task: "allTests" }]),
			/explicit per-target/u,
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("KMP malformed task output carries a typed failure classification", async () => {
	const root = await repository();
	try {
		const workflowContext = context();
		const runtime = {
			async run() {
				return { exitCode: 0, stdout: "not a Gradle task record" };
			},
		};
		await assert.rejects(
			Promise.resolve(
				invokeAction(
					createKmpTestSteps([{ target: "JVM", task: "jvmTest" }], runtime)[0]!
						.action!,
					{ repositoryPath: root },
					workflowContext,
				),
			),
			(error: unknown) =>
				error instanceof AgentFailureError &&
				error.failureKind === "malformed-output",
		);
		const results = workflowContext.metadata.get(KMP_TEST_RESULTS) as {
			failureKind?: string;
		}[];
		assert.equal(results[0]?.failureKind, "malformed-output");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("KMP target with missing declared toolchain is unavailable without running Gradle", async () => {
	const root = await repository();
	try {
		const workflowContext = context();
		const calls: string[] = [];
		const runtime = {
			async run(file: string) {
				calls.push(file);
				return { exitCode: 127, launchErrorCode: "ENOENT" as const };
			},
		};
		await assert.rejects(
			async () =>
				invokeAction(
					createKmpTestSteps(
						[
							{
								target: "iOS Simulator",
								task: "iosSimulatorArm64Test",
								prerequisites: ["xcodebuild"],
							},
						],
						runtime,
					)[0]!.action!,
					{ repositoryPath: root },
					workflowContext,
				),
			/no-available-targets/u,
		);
		const results = workflowContext.metadata.get(KMP_TEST_RESULTS) as {
			targets: { status: string; prerequisites: { command: string; available: boolean }[] }[];
		}[];
		assert.deepEqual(calls, ["xcodebuild"]);
		assert.equal(results[0]!.targets[0]!.status, "unavailable");
		assert.deepEqual(results[0]!.targets[0]!.prerequisites, [
			{ command: "xcodebuild", available: false, exitCode: null, output: "xcodebuild is not installed" },
		]);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("KMP tests fail rather than pass when every selected target task is unavailable", async () => {
	const root = await repository();
	try {
		const workflowContext = context();
		const runtime = {
			async run() {
				return {
					exitCode: 1,
					stdout: "Task 'jvmTest' not found in root project.\\n",
				};
			},
		};
		const targets = [{ target: "JVM", task: "jvmTest" }];
		await assert.rejects(
			async () =>
				invokeAction(
					createKmpTestSteps(targets, runtime)[0]!.action!,
					{ repositoryPath: root },
					workflowContext,
				),
			/no-available-targets/u,
		);
		const results = workflowContext.metadata.get(KMP_TEST_RESULTS) as {
			outcome: string;
			targets: { status: string }[];
		}[];
		assert.equal(results[0]!.outcome, "no-available-targets");
		assert.deepEqual(
			results[0]!.targets.map(({ status }) => status),
			["unavailable"],
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
