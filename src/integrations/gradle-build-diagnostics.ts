import { execFile } from "node:child_process";
import type { Dirent } from "node:fs";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 5_000;
const GIT_OUTPUT_LIMIT = 1024 * 1024;
const MAX_BUILD_FILES = 256;
const MAX_BUILD_FILE_BYTES = 1024 * 1024;
const MAX_TOTAL_BUILD_BYTES = 16 * 1024 * 1024;
const SKIPPED_DIRECTORIES = new Set([".git", ".gradle", ".idea", "build", "node_modules", "out", "target"]);
const LOCKFILE_PATHSPECS = [
	":(glob)**/gradle.lockfile",
	":(glob)**/buildscript-gradle.lockfile",
];

type GitRunnerOptions = Readonly<{
	timeoutMs: number;
	maxOutputBytes: number;
}>;

export type GradleBuildDiagnosticsGitRunner = (
	repositoryPath: string,
	args: readonly string[],
	options: GitRunnerOptions,
) => Promise<string>;

export type GradleLockfileState = Readonly<{
	path: string;
	state: "clean" | "modified" | "untracked" | "ignored" | "deleted";
	gitStatus?: string;
}>;

export type GradleBuildCacheHintKind =
	| "dependency-locking-enabled"
	| "dependency-locking-without-lockfiles"
	| "gradle-caching-enabled"
	| "gradle-caching-disabled"
	| "build-cache-block"
	| "remote-cache-block"
	| "remote-cache-push-enabled"
	| "remote-cache-push-disabled"
	| "remote-cache-untrusted-tls-enabled"
	| "remote-cache-credentials-block";

export type GradleBuildCacheHint = Readonly<{
	kind: GradleBuildCacheHintKind;
	path: string;
	line: number;
}>;

export type GradleBuildDiagnostics = Readonly<{
	projectPath: string;
	lockfiles: Readonly<{
		drift: "detected" | "not-detected";
		files: readonly GradleLockfileState[];
		scanComplete: boolean;
	}>;
	buildCache: Readonly<{
		hints: readonly GradleBuildCacheHint[];
		scanComplete: boolean;
		configuration: "static-hints-only";
		trust: "not-assessed";
		writeAuthorization: "not-assessed";
		cacheHitCorrectness: "not-assessed";
	}>;
}>;

export type GradleBuildDiagnosticsOptions = Readonly<{
	/** Replaces the fixed, read-only git status query in tests or constrained hosts. */
	runGit?: GradleBuildDiagnosticsGitRunner;
}>;

type ProjectFiles = {
	buildFiles: { absolutePath: string; relativePath: string }[];
	lockfiles: string[];
	scanComplete: boolean;
};

type GitLockfileStatus = { path: string; status: string };

const runGit: GradleBuildDiagnosticsGitRunner = async (repositoryPath, args, options) => {
	const result = await execFileAsync("git", ["-C", repositoryPath, ...args], {
		timeout: options.timeoutMs,
		maxBuffer: options.maxOutputBytes,
		windowsHide: true,
	});
	return result.stdout;
};

function isGradleBuildFile(name: string): boolean {
	return /^(?:build|settings)\.gradle(?:\.kts)?$|^gradle\.properties$/u.test(name);
}

function isGradleLockfile(name: string): boolean {
	return name === "gradle.lockfile" || name === "buildscript-gradle.lockfile";
}

async function collectProjectFiles(root: string): Promise<ProjectFiles> {
	const buildFiles: ProjectFiles["buildFiles"] = [];
	const lockfiles: string[] = [];
	let scanComplete = true;
	const visit = async (directory: string, depth: number): Promise<void> => {
		if (depth > 8 || buildFiles.length + lockfiles.length >= MAX_BUILD_FILES) {
			scanComplete = false;
			return;
		}
		let entries: Dirent[];
		try {
			entries = await readdir(directory, { withFileTypes: true });
		} catch {
			scanComplete = false;
			return;
		}
		for (const entry of entries) {
			const absolutePath = join(directory, entry.name);
			if (entry.isDirectory() && !SKIPPED_DIRECTORIES.has(entry.name)) {
				await visit(absolutePath, depth + 1);
				continue;
			}
			if (
				entry.isSymbolicLink() &&
				(isGradleBuildFile(entry.name) || isGradleLockfile(entry.name))
			) {
				scanComplete = false;
				continue;
			}
			if (!entry.isFile()) continue;
			const relativePath = relative(root, absolutePath).split(sep).join("/");
			if (isGradleBuildFile(entry.name)) buildFiles.push({ absolutePath, relativePath });
			else if (isGradleLockfile(entry.name)) lockfiles.push(relativePath);
			if (buildFiles.length + lockfiles.length >= MAX_BUILD_FILES) {
				scanComplete = false;
				return;
			}
		}
	};
	await visit(root, 0);
	buildFiles.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
	lockfiles.sort();
	return { buildFiles, lockfiles, scanComplete };
}

function parseGitStatuses(output: string): GitLockfileStatus[] {
	const statuses: GitLockfileStatus[] = [];
	for (const record of output.split("\0")) {
		if (!record) continue;
		if (record.length < 4 || record[2] !== " ") {
			throw new Error("Git returned an invalid lockfile status record");
		}
		const status = record.slice(0, 2);
		const path = record.slice(3);
		if (!path || (status === "  ")) {
			throw new Error("Git returned an invalid lockfile status record");
		}
		statuses.push({ path, status });
	}
	return statuses;
}

function lockfileState(status: string | undefined): GradleLockfileState["state"] {
	if (status === undefined || status === "  ") return "clean";
	if (status === "!!") return "ignored";
	if (status === "??") return "untracked";
	if (status.includes("D")) return "deleted";
	return "modified";
}

function isCommentOrBlank(line: string): boolean {
	const trimmed = line.trim();
	return !trimmed || trimmed.startsWith("//") || trimmed.startsWith("#") || trimmed.startsWith("*");
}

function addHint(
	hints: GradleBuildCacheHint[],
	kind: GradleBuildCacheHintKind,
	path: string,
	line: number,
): void {
	hints.push(Object.freeze({ kind, path, line }));
}

function inspectBuildFile(
	contents: string,
	path: string,
	hints: GradleBuildCacheHint[],
): void {
	const lines = contents.split(/\r?\n/u);
	const remoteCacheConfigured = lines.some((line) =>
		/^\s*remote\s*(?:<[^>]+>)?\s*(?:\([^)]*\))?\s*\{/u.test(line),
	);
	for (const [index, line] of lines.entries()) {
		if (isCommentOrBlank(line)) continue;
		if (/\b(?:lockAllConfigurations|activateDependencyLocking)\s*\(/u.test(line)) {
			addHint(hints, "dependency-locking-enabled", path, index + 1);
		}
		if (/^\s*buildCache\s*\{/u.test(line)) {
			addHint(hints, "build-cache-block", path, index + 1);
		}
		if (/^\s*remote\s*(?:<[^>]+>)?\s*(?:\([^)]*\))?\s*\{/u.test(line)) {
			addHint(hints, "remote-cache-block", path, index + 1);
		}
		if (remoteCacheConfigured && /\b(?:isPush|push)\s*=\s*true\b/u.test(line)) {
			addHint(hints, "remote-cache-push-enabled", path, index + 1);
		}
		if (remoteCacheConfigured && /\b(?:isPush|push)\s*=\s*false\b/u.test(line)) {
			addHint(hints, "remote-cache-push-disabled", path, index + 1);
		}
		if (remoteCacheConfigured && /\b(?:isAllowUntrustedServer|allowUntrustedServer)\s*=\s*true\b/u.test(line)) {
			addHint(hints, "remote-cache-untrusted-tls-enabled", path, index + 1);
		}
		if (remoteCacheConfigured && /^\s*credentials\s*(?:\([^)]*\))?\s*\{/u.test(line)) {
			addHint(hints, "remote-cache-credentials-block", path, index + 1);
		}
	}
}

function projectCachingSetting(
	contents: string,
	path: string,
	hints: GradleBuildCacheHint[],
): void {
	let latest: { value: string; line: number } | undefined;
	for (const [index, line] of contents.split(/\r?\n/u).entries()) {
		const match = /^\s*org\.gradle\.caching\s*[=:]\s*([^#!\s]+)\s*(?:[#!].*)?$/u.exec(line);
		if (match?.[1]) latest = { value: match[1].toLowerCase(), line: index + 1 };
	}
	if (latest?.value === "true") addHint(hints, "gradle-caching-enabled", path, latest.line);
	if (latest?.value === "false") addHint(hints, "gradle-caching-disabled", path, latest.line);
}

async function cacheHints(files: ProjectFiles): Promise<GradleBuildCacheHint[]> {
	const hints: GradleBuildCacheHint[] = [];
	let totalBytes = 0;
	for (const file of files.buildFiles) {
		try {
			const info = await lstat(file.absolutePath);
			if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_BUILD_FILE_BYTES || totalBytes + info.size > MAX_TOTAL_BUILD_BYTES) {
				files.scanComplete = false;
				continue;
			}
			const contents = await readFile(file.absolutePath, "utf8");
			totalBytes += info.size;
			inspectBuildFile(contents, file.relativePath, hints);
			if (file.relativePath === "gradle.properties") projectCachingSetting(contents, file.relativePath, hints);
		} catch {
			files.scanComplete = false;
		}
	}
	if (files.lockfiles.length === 0 && hints.some(({ kind }) => kind === "dependency-locking-enabled")) {
		const lockHint = hints.find(({ kind }) => kind === "dependency-locking-enabled");
		if (lockHint) addHint(hints, "dependency-locking-without-lockfiles", lockHint.path, lockHint.line);
	}
	return hints;
}

/** Reports Git-visible Gradle lockfile drift and static build-cache hints without running Gradle. */
export async function inspectGradleBuildDiagnostics(
	projectPath: string,
	options: GradleBuildDiagnosticsOptions = {},
): Promise<GradleBuildDiagnostics> {
	if (typeof projectPath !== "string" || !projectPath.trim() || projectPath.includes("\0")) {
		throw new Error("Gradle project path is required and cannot contain NUL characters");
	}
	let root: string;
	try {
		root = await realpath(projectPath);
	} catch {
		throw new Error("Gradle project path could not be resolved");
	}
	const files = await collectProjectFiles(root);
	let statusOutput: string;
	try {
		statusOutput = await (options.runGit ?? runGit)(root, [
			"status",
			"--porcelain=v1",
			"-z",
			"--untracked-files=all",
			"--ignored=matching",
			"--no-renames",
			"--",
			...LOCKFILE_PATHSPECS,
		], { timeoutMs: GIT_TIMEOUT_MS, maxOutputBytes: GIT_OUTPUT_LIMIT });
	} catch {
		throw new Error("Gradle lockfile drift requires a readable Git working tree");
	}
	const statuses = parseGitStatuses(statusOutput);
	const statusByPath = new Map(statuses.map(({ path, status }) => [path, status]));
	const paths = new Set([...files.lockfiles, ...statusByPath.keys()]);
	const lockfiles = [...paths]
		.sort()
		.map((path) => {
			const status = statusByPath.get(path);
			return Object.freeze({
				path,
				state: lockfileState(status),
				...(status ? { gitStatus: status } : {}),
			});
		});
	const drift = lockfiles.some(({ state }) => state !== "clean") ? "detected" : "not-detected";
	const hints = await cacheHints(files);
	return Object.freeze({
		projectPath: root,
		lockfiles: Object.freeze({
			drift,
			files: Object.freeze(lockfiles),
			scanComplete: files.scanComplete,
		}),
		buildCache: Object.freeze({
			hints: Object.freeze(hints),
			scanComplete: files.scanComplete,
			configuration: "static-hints-only",
			trust: "not-assessed",
			writeAuthorization: "not-assessed",
			cacheHitCorrectness: "not-assessed",
		}),
	});
}
