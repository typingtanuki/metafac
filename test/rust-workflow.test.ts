import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { AgentFailureError } from "../src/integrations/process-diagnostics.js";
import { createRustCommand } from "../src/integrations/rust-commands.js";
import { runWorkflow } from "../src/workflow/runner.js";
import {
	createRustSteps,
	RUST_COMMAND_RESULTS,
	type RustOptions,
} from "../src/workflow/steps/code/rust.js";
import type { Workflow, WorkflowContext } from "../src/workflow/types.js";
import { invokeAction } from "./workflow-contract-helpers.js";

const git = promisify(execFile);
const target = "x86_64-unknown-linux-gnu";

async function repository() {
	const root = await mkdtemp(join(tmpdir(), "metafac-rust-workflow-"));
	await mkdir(join(root, "crates"));
	await writeFile(
		join(root, "crates", "Cargo.toml"),
		"[workspace]\nmembers = []\n",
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

function workflow(
	steps: ReturnType<typeof createRustSteps>,
): Workflow<RustOptions> {
	return {
		name: "Rust validation",
		description: "Test Rust tool steps.",
		startStep: steps[0]!.name,
		steps,
	};
}
test("Rust steps run the four bounded Cargo operations with selected scope", async () => {
	const root = await repository();
	try {
		const calls: Array<{ file: string; args: string[]; cwd: string }> = [];
		const steps = createRustSteps({
			run: async (file, args, cwd) => {
				calls.push({ file, args, cwd });
				return { exitCode: 0, outputFile: "/tmp/cargo.log", lineCount: 1 };
			},
		});
		const result = await runWorkflow(
			workflow(steps),
			{
				prompt: "Validate Rust",
				repositoryPath: root,
				workspacePath: "crates",
				packages: ["alpha", "beta"],
				target,
			},
			{ output: "silent" },
		);
		assert.deepEqual(
			calls.map((call) => call.args[0]),
			["check", "test", "fmt", "clippy"],
		);
		assert.ok(
			calls.every((call) => call.file === "cargo" && call.cwd === root),
		);
		const manifest = join(root, "crates", "Cargo.toml");
		for (const call of calls)
			assert.deepEqual(call.args.slice(1, 3), ["--manifest-path", manifest]);
		for (const call of [calls[0]!, calls[1]!, calls[3]!]) {
			assert.ok(
				call.args.includes("--package") &&
					call.args.includes("alpha") &&
					call.args.includes("beta"),
			);
			assert.ok(call.args.includes("--target") && call.args.includes(target));
			assert.ok(call.args.includes("--all-targets"));
		}
		assert.ok(calls[2]!.args.includes("--check"));
		assert.ok(
			calls[2]!.args.includes("--package") && calls[2]!.args.includes("beta"),
		);
		assert.ok(!calls[2]!.args.includes("--target"));
		assert.ok(!calls[2]!.args.includes("--all-targets"));
		const evidence = result.metadata.get(RUST_COMMAND_RESULTS);
		assert.ok(Array.isArray(evidence));
		assert.equal(evidence.length, 4);
		assert.ok(
			evidence.every(
				(entry) =>
					entry.passed &&
					entry.sourceStable &&
					entry.outputFile === "/tmp/cargo.log",
			),
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("Rust command construction rejects traversal and flag-shaped scope values", async () => {
	const root = await repository();
	try {
		await assert.rejects(
			createRustCommand("check", root, { workspacePath: "../outside" }),
			/stay inside the repository/,
		);
		await assert.rejects(
			createRustCommand("test", root, { packages: ["--workspace"] }),
			/package names/,
		);
		await assert.rejects(
			createRustCommand("clippy", root, { target: "--all-targets" }),
			/target triple/,
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("Rust command failures record structured non-passing evidence", async () => {
	const root = await repository();
	try {
		const context: WorkflowContext = {
			id: "rust-run",
			workflowName: "Rust validation",
			startedAt: new Date().toISOString(),
			status: "running",
			steps: [],
			metadata: new Map(),
		};
		const step = createRustSteps({
			run: async () => ({
				exitCode: 2,
				stderr: "Clippy found a warning",
				outputFile: "/tmp/cargo-failed.log",
				lineCount: 1,
			}),
		})[0]!;
		await assert.rejects(
			Promise.resolve(
				invokeAction(step.action!, { repositoryPath: root }, context),
			),
			/Cargo check failed \(exit 2\)/,
		);
		const evidence = context.metadata.get(RUST_COMMAND_RESULTS);
		assert.ok(Array.isArray(evidence));
		assert.deepEqual(evidence[0], {
			operation: "check",
			scope: {
				workspacePath: ".",
				packages: null,
				target: null,
				allTargets: true,
			},
			file: "cargo",
			args: [
				"check",
				"--manifest-path",
				join(root, "Cargo.toml"),
				"--workspace",
				"--all-targets",
			],
			exitCode: 2,
			passed: false,
			sourceFingerprint: evidence[0].sourceFingerprint,
			sourceStable: true,
			outputFile: "/tmp/cargo-failed.log",
			lineCount: 1,
		});
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
test("Rust test failures retain their agent-facing classification", async () => {
	const root = await repository();
	try {
		const context: WorkflowContext = {
			id: "rust-test-failure",
			workflowName: "Rust validation",
			startedAt: new Date().toISOString(),
			status: "running",
			steps: [],
			metadata: new Map(),
		};
		const step = createRustSteps({
			run: async () => ({
				exitCode: 2,
				stderr: "Cargo test reported a failing test",
				outputFile: "/tmp/cargo-test-failed.log",
				lineCount: 1,
			}),
		})[1]!;

		await assert.rejects(
			Promise.resolve(
				invokeAction(step.action!, { repositoryPath: root }, context),
			),
			(error: unknown) => {
				assert.ok(error instanceof AgentFailureError);
				assert.equal(error.failureKind, "test-failure");
				return true;
			},
		);
		const evidence = context.metadata.get(RUST_COMMAND_RESULTS);
		assert.ok(Array.isArray(evidence));
		assert.equal(evidence[0]?.failureKind, "test-failure");
		assert.equal(evidence[0]?.outputFile, "/tmp/cargo-test-failed.log");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
