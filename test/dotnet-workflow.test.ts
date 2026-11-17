import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import {
	createDotnetCommand,
	createDotnetPropertiesCommand,
	resolveDotnetTarget,
} from "../src/integrations/dotnet-commands.js";
import { AgentFailureError } from "../src/integrations/process-diagnostics.js";
import {
	createDotnetSteps,
	DOTNET_VALIDATION_RESULTS,
	type DotnetOptions,
} from "../src/workflow/steps/code/dotnet.js";
import type { WorkflowContext } from "../src/workflow/types.js";
import { invokeAction } from "./workflow-contract-helpers.js";

const git = promisify(execFile);

async function repository() {
	const root = await mkdtemp(join(tmpdir(), "metafac-dotnet-workflow-"));
	await writeFile(join(root, "Factory.sln"), "solution");
	await writeFile(join(root, "App.csproj"), "<Project />");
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
		id: "dotnet-run",
		workflowName: ".NET validation",
		startedAt: new Date().toISOString(),
		status: "running",
		steps: [],
		metadata: new Map(),
	};
}

test(".NET validation reports selected frameworks and forwards one test filter without a shell", async () => {
	const root = await repository();
	try {
		const calls: { file: string; args: string[]; cwd: string }[] = [];
		const workflowContext = context();
		const runtime = {
			async run(file: string, args: string[], cwd: string) {
				calls.push({ file, args, cwd });
				if (args[0] === "sln")
					return {
						exitCode: 0,
						stdout: "Project(s)\n----------\nApp.csproj\n",
					};
				if (args[0] === "msbuild")
					return {
						exitCode: 0,
						stdout: JSON.stringify({
							Properties: {
								TargetFramework: "",
								TargetFrameworks: "net8.0;net9.0",
							},
						}),
					};
				return { exitCode: 0, stdout: "" };
			},
		};
		await invokeAction(
			createDotnetSteps(runtime)[0]!.action!,
			{
				repositoryPath: root,
				targetPath: "Factory.sln",
				configuration: "Release",
				testFilter: "FullyQualifiedName~Example.Test&Category=fast",
			} satisfies DotnetOptions,
			workflowContext,
		);

		assert.deepEqual(
			calls.map(({ args }) => args[0]),
			["sln", "msbuild", "build", "test", "format"],
		);
		assert.ok(
			calls.every((call) => call.file === "dotnet" && call.cwd === root),
		);
		assert.deepEqual(calls[3]!.args, [
			"test",
			join(root, "Factory.sln"),
			"--configuration",
			"Release",
			"--filter",
			"FullyQualifiedName~Example.Test&Category=fast",
		]);
		assert.deepEqual(calls[4]!.args.slice(2), [
			"--verify-no-changes",
			"--no-restore",
			"--verbosity",
			"quiet",
		]);

		const results = workflowContext.metadata.get(DOTNET_VALIDATION_RESULTS) as {
			scope: {
				targetFrameworks: { projectPath: string; targetFrameworks: string[] }[];
				testFilter: string | null;
			};
			passed: boolean;
		}[];
		assert.equal(results[0]!.passed, true);
		assert.deepEqual(results[0]!.scope.targetFrameworks, [
			{ projectPath: "App.csproj", targetFrameworks: ["net8.0", "net9.0"] },
		]);
		assert.equal(
			results[0]!.scope.testFilter,
			"FullyQualifiedName~Example.Test&Category=fast",
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test(".NET format verification failure is reported and unsafe project paths are rejected", async () => {
	const root = await repository();
	try {
		const workflowContext = context();
		const runtime = {
			async run(_file: string, args: string[]) {
				if (args[0] === "msbuild")
					return {
						exitCode: 0,
						stdout: JSON.stringify({
							Properties: { TargetFramework: "net8.0", TargetFrameworks: "" },
						}),
					};
				return {
					exitCode: args[0] === "format" ? 2 : 0,
					stdout: "Formatting changes required",
				};
			},
		};
		await assert.rejects(
			async () =>
				await invokeAction(
					createDotnetSteps(runtime)[0]!.action!,
					{ repositoryPath: root, targetPath: "App.csproj" },
					workflowContext,
				),
			/\.NET validation format-failure/u,
		);
		const results = workflowContext.metadata.get(DOTNET_VALIDATION_RESULTS) as {
			outcome: string;
			scope: { targetFrameworks: { targetFrameworks: string[] }[] };
		}[];
		assert.equal(results[0]!.outcome, "format-failure");
		assert.deepEqual(results[0]!.scope.targetFrameworks[0]!.targetFrameworks, [
			"net8.0",
		]);
		await assert.rejects(
			resolveDotnetTarget(root, "../outside.csproj"),
			/stay inside the repository/u,
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test(".NET malformed discovery output carries a typed failure classification", async () => {
	const root = await repository();
	try {
		const workflowContext = context();
		const runtime = {
			async run(_file: string, args: string[]) {
				if (args[0] === "msbuild") return { exitCode: 0, stdout: "{malformed" };
				return { exitCode: 0, stdout: "" };
			},
		};
		await assert.rejects(
			Promise.resolve(
				invokeAction(
					createDotnetSteps(runtime)[0]!.action!,
					{ repositoryPath: root, targetPath: "App.csproj" },
					workflowContext,
				),
			),
			(error: unknown) =>
				error instanceof AgentFailureError &&
				error.failureKind === "malformed-output",
		);
		const results = workflowContext.metadata.get(DOTNET_VALIDATION_RESULTS) as {
			failureKind?: string;
		}[];
		assert.equal(results[0]?.failureKind, "malformed-output");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test(".NET command construction validates configurations and keeps filters as arguments", () => {
	const target = "/workspace/Factory.sln";
	assert.deepEqual(
		createDotnetCommand("test", target, "Debug", "FullyQualifiedName~Example"),
		{
			file: "dotnet",
			args: [
				"test",
				target,
				"--configuration",
				"Debug",
				"--filter",
				"FullyQualifiedName~Example",
			],
		},
	);
	assert.throws(
		() => createDotnetCommand("build", target, "Release;touch /tmp/pwned"),
		/configuration/u,
	);
	assert.throws(
		() => createDotnetCommand("test", target, "Debug", "bad\0filter"),
		/testFilter/u,
	);
	assert.deepEqual(
		createDotnetPropertiesCommand("App.csproj", "Release").args.slice(-2),
		[
			"-property:Configuration=Release",
			"-getProperty:TargetFramework,TargetFrameworks",
		],
	);
});
