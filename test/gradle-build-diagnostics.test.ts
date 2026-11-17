import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { test } from "node:test";
import {
	inspectGradleBuildDiagnostics,
	type GradleBuildDiagnosticsGitRunner,
} from "../src/integrations/gradle-build-diagnostics.js";

const execFileAsync = promisify(execFile);

async function withProject(run: (root: string) => Promise<void>): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "metafac-gradle-diagnostics-"));
	try {
		await run(root);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}

function gitStatus(output: string): GradleBuildDiagnosticsGitRunner {
	return async (_root, args, options) => {
		assert.deepEqual(args.slice(0, 6), [
			"status",
			"--porcelain=v1",
			"-z",
			"--untracked-files=all",
			"--ignored=matching",
			"--no-renames",
		]);
		assert.equal(args.at(-2), ":(glob)**/gradle.lockfile");
		assert.equal(args.at(-1), ":(glob)**/buildscript-gradle.lockfile");
		assert.equal(options.timeoutMs, 5_000);
		return output;
	};
}

test("reads lockfile drift from Git without invoking Gradle", async () => {
	await withProject(async (root) => {
		const git = async (...args: string[]) => {
			await execFileAsync("git", args, {
				cwd: root,
				timeout: 5_000,
				windowsHide: true,
			});
		};
		await git("init", "--quiet");
		await git("config", "user.email", "diagnostics@example.invalid");
		await git("config", "user.name", "Diagnostics test");
		await writeFile(join(root, "gradle.lockfile"), "org.example:library:1.0=runtimeClasspath\n");
		await git("add", "gradle.lockfile");
		await git("commit", "--quiet", "-m", "baseline lockfile");
		await writeFile(join(root, "gradle.lockfile"), "org.example:library:2.0=runtimeClasspath\n");
		await mkdir(join(root, "module"), { recursive: true });
		await writeFile(join(root, "module", "gradle.lockfile"), "org.example:plugin:1.0=classpath\n");

		const result = await inspectGradleBuildDiagnostics(root);
		assert.equal(result.lockfiles.drift, "detected");
		assert.deepEqual(result.lockfiles.files, [
			{ path: "gradle.lockfile", state: "modified", gitStatus: " M" },
			{ path: "module/gradle.lockfile", state: "untracked", gitStatus: "??" },
		]);
		assert.deepEqual(result.buildCache.hints, []);
	});
});

test("reports tracked, untracked, ignored, and deleted Gradle lockfile drift", async () => {
	await withProject(async (root) => {
		await mkdir(join(root, "modules"), { recursive: true });
		await writeFile(join(root, "gradle.lockfile"), "com.example:library:1.0=runtimeClasspath\n");
		await writeFile(join(root, "modules", "buildscript-gradle.lockfile"), "com.example:plugin:1.0=classpath\n");
		const result = await inspectGradleBuildDiagnostics(root, {
			runGit: gitStatus([
				" M gradle.lockfile\0",
				"?? modules/buildscript-gradle.lockfile\0",
				" D old/gradle.lockfile\0",
				"!! ignored/gradle.lockfile\0",
			].join("")),
		});

		assert.equal(result.lockfiles.drift, "detected");
		assert.deepEqual(result.lockfiles.files, [
			{ path: "gradle.lockfile", state: "modified", gitStatus: " M" },
			{ path: "ignored/gradle.lockfile", state: "ignored", gitStatus: "!!" },
			{ path: "modules/buildscript-gradle.lockfile", state: "untracked", gitStatus: "??" },
			{ path: "old/gradle.lockfile", state: "deleted", gitStatus: " D" },
		]);
		assert.equal(result.lockfiles.scanComplete, true);
	});
});

test("reports build-cache and locking hints without exposing credentials or granting trust", async () => {
	await withProject(async (root) => {
		await mkdir(join(root, "gradle"), { recursive: true });
		await writeFile(join(root, "gradle.properties"), [
			"# org.gradle.caching=false",
			"org.gradle.caching=true",
		].join("\n"));
		await writeFile(join(root, "settings.gradle.kts"), [
			"dependencyLocking { lockAllConfigurations() }",
			"buildCache {",
			"  local { isEnabled = true }",
			"  remote<HttpBuildCache> {",
			"    url = uri(\"https://cache.internal.invalid/builds\")",
			"    credentials { username = \"cache-user\"; password = \"never-return-this\" }",
			"    isPush = true",
			"    isAllowUntrustedServer = true",
			"  }",
			"}",
		].join("\n"));
		const result = await inspectGradleBuildDiagnostics(root, { runGit: gitStatus("") });

		assert.deepEqual(result.lockfiles, {
			drift: "not-detected",
			files: [],
			scanComplete: true,
		});
		assert.deepEqual(result.buildCache.hints, [
			{ kind: "gradle-caching-enabled", path: "gradle.properties", line: 2 },
			{ kind: "dependency-locking-enabled", path: "settings.gradle.kts", line: 1 },
			{ kind: "build-cache-block", path: "settings.gradle.kts", line: 2 },
			{ kind: "remote-cache-block", path: "settings.gradle.kts", line: 4 },
			{ kind: "remote-cache-credentials-block", path: "settings.gradle.kts", line: 6 },
			{ kind: "remote-cache-push-enabled", path: "settings.gradle.kts", line: 7 },
			{ kind: "remote-cache-untrusted-tls-enabled", path: "settings.gradle.kts", line: 8 },
			{ kind: "dependency-locking-without-lockfiles", path: "settings.gradle.kts", line: 1 },
		]);
		assert.equal(result.buildCache.configuration, "static-hints-only");
		assert.equal(result.buildCache.trust, "not-assessed");
		assert.equal(result.buildCache.writeAuthorization, "not-assessed");
		assert.equal(result.buildCache.cacheHitCorrectness, "not-assessed");
		assert.equal(JSON.stringify(result).includes("never-return-this"), false);
		assert.equal(JSON.stringify(result).includes("cache.internal.invalid"), false);
	});
});

test("does not infer cache correctness or enabled state from absent static hints", async () => {
	await withProject(async (root) => {
		await writeFile(join(root, "settings.gradle"), "settingsEvaluated { configureBuildCacheFromEnvironment() }\n");
		const result = await inspectGradleBuildDiagnostics(root, { runGit: gitStatus("") });
		assert.deepEqual(result.buildCache.hints, []);
		assert.equal(result.buildCache.cacheHitCorrectness, "not-assessed");
		assert.equal(result.buildCache.trust, "not-assessed");
		assert.equal(result.buildCache.writeAuthorization, "not-assessed");
	});
});

test("fails closed when Git status is unavailable or malformed", async () => {
	await withProject(async (root) => {
		await assert.rejects(
			inspectGradleBuildDiagnostics(root, { runGit: async () => { throw new Error("git unavailable"); } }),
			/readable Git working tree/u,
		);
		await assert.rejects(
			inspectGradleBuildDiagnostics(root, { runGit: gitStatus("broken\0") }),
			/invalid lockfile status/u,
		);
	});
});
