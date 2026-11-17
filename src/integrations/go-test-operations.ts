import { execFile as nodeExecFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, lstat, realpath, rm } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { createGoCommand, resolveGoWorkspace } from "./go-commands.js";

const execFile = promisify(nodeExecFile);
const DEFAULT_TIMEOUT_MS = 300_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_COVERAGE_PROFILE_BYTES = 64 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;

export type GoTestPlatform = { goos: string; goarch: string };
export type GoTestOperationOptions = {
  repositoryPath: string;
  workspacePath?: string;
  packagePatterns?: string[];
  buildTags?: string[];
  platform: GoTestPlatform;
  timeoutMs?: number;
};
export type GoTestScope = { workspacePath: string; packagePatterns: string[]; buildTags: string[]; platform: GoTestPlatform };
export type GoTestOperationResult = {
  operation: "race" | "coverage";
  scope: GoTestScope;
  passed: boolean;
  executedTestCount: number;
  failedTestCount: number;
  failure?: "tool-unavailable" | "platform-mismatch" | "timed-out" | "command-failed" | "invalid-output" | "coverage-profile-invalid";
  summary: string;
  coverageProfile?: { path: string; sha256: string; byteLength: number; blockCount: number; coveredBlockCount: number };
};
export type GoCoverageRunSummary = {
	packagePatterns: string[];
	buildTags: string[];
	passed: boolean;
	failure?: GoTestOperationResult["failure"];
	coverageProfile?: NonNullable<
		GoTestOperationResult["coverageProfile"]
	>;
};

export type GoCoverageTargetSummary = {
	workspacePath: string;
	platform: GoTestPlatform;
	runs: GoCoverageRunSummary[];
};
export type GoMutationSummary = {
	killed: number;
	survived: number;
	skipped: number;
	total: number;
	score: number | null;
};

export type GoTestOperationRuntime = {
  run?: (file: string, args: string[], cwd: string, timeoutMs: number, env: { GOOS: string; GOARCH: string }) => Promise<{
    exitCode: number | null;
    stdout?: string;
    stderr?: string;
    timedOut?: boolean;
    launchErrorCode?: string;
  }>;
};

type ProcessResult = { exitCode: number | null; stdout: string; stderr: string; timedOut?: boolean; launchErrorCode?: string };
type TestCounts = { executedTestCount: number; failedTestCount: number };
type CoverageProfile = { sha256: string; byteLength: number; blockCount: number; coveredBlockCount: number };

async function runGo(file: string, args: string[], cwd: string, timeoutMs: number, env: { GOOS: string; GOARCH: string }) {
  try {
    const result = await execFile(file, args, { cwd, timeout: timeoutMs, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true, encoding: "utf8", env: { ...process.env, ...env } });
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { code?: number | string; killed?: boolean; stdout?: string; stderr?: string };
    return {
      exitCode: typeof failure.code === "number" ? failure.code : null,
      stdout: typeof failure.stdout === "string" ? failure.stdout : "",
      stderr: typeof failure.stderr === "string" ? failure.stderr : "",
      ...(failure.killed ? { timedOut: true } : {}),
      ...(failure.code === "ENOENT" ? { launchErrorCode: "ENOENT" } : {}),
    };
  }
}

function timeoutOption(timeoutMs: number | undefined): number {
  const timeout = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT_MS) throw new Error("timeoutMs must be an integer between 1 and 600000");
  return timeout;
}

function validatePlatform(platform: GoTestPlatform): void {
  if (!platform || !/^[a-z0-9]+$/u.test(platform.goos) || !/^[a-z0-9]+$/u.test(platform.goarch)) throw new Error("platform must specify valid GOOS and GOARCH identifiers");
}

function testScope(options: GoTestOperationOptions): { scope: GoTestScope; args: string[] } {
  validatePlatform(options.platform);
  const packagePatterns = options.packagePatterns ?? ["./..."];
  const buildTags = options.buildTags ?? [];
  const command = createGoCommand("test", packagePatterns, buildTags);
  return {
    scope: { workspacePath: options.workspacePath ?? ".", packagePatterns: [...packagePatterns], buildTags: [...buildTags], platform: { ...options.platform } },
    args: command.args,
  };
}

async function runCommand(
  args: string[], cwd: string, deadline: number, platform: GoTestPlatform, runtime: GoTestOperationRuntime,
): Promise<ProcessResult> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return { exitCode: null, stdout: "", stderr: "", timedOut: true };
  try {
    const result = await (runtime.run ?? runGo)("go", args, cwd, remaining, { GOOS: platform.goos, GOARCH: platform.goarch });
    return { ...result, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  } catch {
    return { exitCode: null, stdout: "", stderr: "", launchErrorCode: "EXECUTION_FAILED" };
  }
}

function testCounts(output: string): TestCounts | undefined {
  const events = new Map<string, "pass" | "fail" | "skip">();
  let seen = false;
  for (const line of output.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    let event: unknown;
    try { event = JSON.parse(line) as unknown; } catch { return undefined; }
    if (!event || typeof event !== "object" || Array.isArray(event)) return undefined;
    seen = true;
    const value = event as { Action?: unknown; Package?: unknown; Test?: unknown };
    if ((value.Action === "pass" || value.Action === "fail" || value.Action === "skip") && typeof value.Package === "string" && typeof value.Test === "string") {
      events.set(`${value.Package}:${value.Test}`, value.Action);
    }
  }
  if (!seen) return undefined;
  return {
    executedTestCount: events.size,
    failedTestCount: [...events.values()].filter((action) => action === "fail").length,
  };
}

async function coverageProfile(path: string): Promise<CoverageProfile> {
  const hash = createHash("sha256");
  let byteLength = 0;
  let blockCount = 0;
  let coveredBlockCount = 0;
  let headerSeen = false;
  const stats = await lstat(path);
  if (!stats.isFile() || stats.size > MAX_COVERAGE_PROFILE_BYTES) throw new Error("invalid");
  const input = createReadStream(path);
  const lines = createInterface({ input, crlfDelay: Infinity });
  input.on("data", (chunk: Buffer) => { byteLength += chunk.length; hash.update(chunk); });
  for await (const line of lines) {
    if (!headerSeen) {
      if (!/^mode: (?:set|count|atomic)$/u.test(line)) throw new Error("invalid");
      headerSeen = true;
      continue;
    }
    if (!line.trim()) continue;
    const match = /^.+:\d+\.\d+,\d+\.\d+\s+(\d+)\s+(\d+)$/u.exec(line.trim());
    const statements = match?.[1];
    const count = match?.[2];
    if (!statements || !count) throw new Error("invalid");
    blockCount++;
    if (BigInt(count) > 0n) coveredBlockCount++;
  }
  if (!headerSeen) throw new Error("invalid");
  return { sha256: hash.digest("hex"), byteLength, blockCount, coveredBlockCount };
}

async function targetHost(workspaceRoot: string, deadline: number, platform: GoTestPlatform, runtime: GoTestOperationRuntime): Promise<"passed" | "tool-unavailable" | "timed-out" | "command-failed" | "platform-mismatch"> {
  const result = await runCommand(["env", "GOHOSTOS", "GOHOSTARCH"], workspaceRoot, deadline, platform, runtime);
  if (result.launchErrorCode) return "tool-unavailable";
  if (result.timedOut) return "timed-out";
  if (result.exitCode !== 0) return "command-failed";
  const values = result.stdout.trim().split(/\r?\n/u);
  if (values.length !== 2 || values.some((value) => !/^[a-z0-9]+$/u.test(value))) return "command-failed";
  return values[0] === platform.goos && values[1] === platform.goarch ? "passed" : "platform-mismatch";
}

function failureSummary(failure: NonNullable<GoTestOperationResult["failure"]>): string {
  switch (failure) {
    case "tool-unavailable": return "Go tool is unavailable";
    case "platform-mismatch": return "Selected GOOS/GOARCH does not match the Go tool host; Go tests are not cross-platform executables";
    case "timed-out": return "Go test operation timed out";
    case "command-failed": return "Go test command failed; raw output is not returned";
    case "invalid-output": return "Go test returned invalid JSON output";
    case "coverage-profile-invalid": return "Go test did not produce a valid coverage profile";
  }
}

async function runTestOperation(
  operation: "race" | "coverage",
  options: GoTestOperationOptions,
  runtime: GoTestOperationRuntime,
  coverageProfilePath?: string,
): Promise<GoTestOperationResult> {
  const { repositoryRoot, workspaceRoot } = await resolveGoWorkspace(options.repositoryPath, options.workspacePath);
  const { scope, args: baseArgs } = testScope(options);
  const timeoutMs = timeoutOption(options.timeoutMs);
  const deadline = Date.now() + timeoutMs;
  const host = await targetHost(workspaceRoot, deadline, options.platform, runtime);
  if (host !== "passed") return {
    operation, scope, passed: false, executedTestCount: 0, failedTestCount: 0, failure: host,
    summary: host === "command-failed" ? "Go host platform could not be determined" : failureSummary(host),
  };
  const [testCommand, jsonFlag, ...scopeArgs] = baseArgs;
  const args = operation === "race"
    ? [testCommand ?? "test", jsonFlag ?? "-json", "-race", ...scopeArgs]
    : [testCommand ?? "test", jsonFlag ?? "-json", `-coverprofile=${coverageProfilePath}`, ...scopeArgs];
  const result = await runCommand(args, workspaceRoot, deadline, options.platform, runtime);
  const counts = testCounts(result.stdout);
  let failure: GoTestOperationResult["failure"];
  if (result.launchErrorCode) failure = "tool-unavailable";
  else if (result.timedOut) failure = "timed-out";
  else if (counts === undefined && result.exitCode === 0) failure = "invalid-output";
  else if (result.exitCode !== 0) failure = "command-failed";
  let coverage: CoverageProfile | undefined;
  if (operation === "coverage" && coverageProfilePath) {
    try { coverage = await coverageProfile(coverageProfilePath); }
    catch { if (!failure) failure = "coverage-profile-invalid"; }
  }
  const executedTestCount = counts?.executedTestCount ?? 0;
  const failedTestCount = counts?.failedTestCount ?? 0;
  const passed = failure === undefined;
  return {
    operation,
    scope,
    passed,
    executedTestCount,
    failedTestCount,
    ...(failure ? { failure } : {}),
    summary: passed
      ? operation === "race" ? `Go race tests passed (${executedTestCount} test(s))` : `Go coverage profile collected (${coverage?.blockCount ?? 0} block(s))`
      : failureSummary(failure ?? "command-failed"),
    ...(coverage && coverageProfilePath ? { coverageProfile: { path: relative(repositoryRoot, coverageProfilePath).split(sep).join("/"), ...coverage } } : {}),
  };
}

/** Runs go test -race for an explicit package/build-tag set on the selected native Go tool host. */
export async function runGoRaceTests(options: GoTestOperationOptions, runtime: GoTestOperationRuntime = {}): Promise<GoTestOperationResult> {
  return runTestOperation("race", options, runtime);
}

/** Runs go test with a caller-selected, new repository-contained coverage profile path. */
export async function runGoCoverage(options: GoTestOperationOptions & { coverageProfilePath: string }, runtime: GoTestOperationRuntime = {}): Promise<GoTestOperationResult> {
  const { repositoryRoot } = await resolveGoWorkspace(options.repositoryPath, options.workspacePath);
  const profilePath = options.coverageProfilePath;
  if (!profilePath.trim() || isAbsolute(profilePath) || profilePath.includes("\0")) throw new Error("coverageProfilePath must be repository-relative");
  timeoutOption(options.timeoutMs);
  testScope(options);
  const absolutePath = resolve(repositoryRoot, profilePath);
  const relativePath = relative(repositoryRoot, absolutePath);
  if (relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) throw new Error("coverageProfilePath must stay inside the repository");
  const parent = await realpath(dirname(absolutePath));
  if (parent !== repositoryRoot && !parent.startsWith(`${repositoryRoot}${sep}`)) throw new Error("coverageProfilePath parent must stay inside the repository");
  let profileExists = false;
  try { await lstat(absolutePath); profileExists = true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("coverageProfilePath cannot be inspected"); }
  if (profileExists) throw new Error("coverageProfilePath already exists; refusing to overwrite it");
  const reservation = await open(absolutePath, "wx", 0o600).catch(() => { throw new Error("coverageProfilePath already exists or cannot be created"); });
  await reservation.close();
  let result: GoTestOperationResult;
  try { result = await runTestOperation("coverage", options, runtime, absolutePath); }
  catch (error) { await rm(absolutePath, { force: true }); throw error; }
  if (!result.coverageProfile || result.coverageProfile.byteLength === 0) await rm(absolutePath, { force: true });
  return result;
}
/**
 * Groups coverage runs by selected workspace and native target without merging
 * profile counts from potentially overlapping package or build-tag scopes.
 * Coverage thresholds remain caller policy.
 */
export function summarizeGoCoverage(
	results: readonly GoTestOperationResult[],
): GoCoverageTargetSummary[] {
	const targets = new Map<string, GoCoverageTargetSummary>();
	for (const result of results) {
		if (result.operation !== "coverage") continue;
		const { workspacePath, platform } = result.scope;
		const key = JSON.stringify([
			workspacePath,
			platform.goos,
			platform.goarch,
		]);
		let summary = targets.get(key);
		if (!summary) {
			summary = {
				workspacePath,
				platform: { ...platform },
				runs: [],
			};
			targets.set(key, summary);
		}
		summary.runs.push({
			packagePatterns: [...result.scope.packagePatterns],
			buildTags: [...result.scope.buildTags],
			passed: result.passed,
			...(result.failure ? { failure: result.failure } : {}),
			...(result.coverageProfile
				? { coverageProfile: { ...result.coverageProfile } }
				: {}),
		});
	}
	return [...targets.values()].sort(
		(left, right) =>
			left.workspacePath.localeCompare(right.workspacePath) ||
			left.platform.goos.localeCompare(right.platform.goos) ||
			left.platform.goarch.localeCompare(right.platform.goarch),
	);
}
/**
 * Parses the aggregate summary emitted by go-mutesting without imposing a
 * mutation-score threshold. Source mutation must run separately in isolation.
 */
export function parseGoMutationSummary(output: string): GoMutationSummary {
	const matches = [
		...output.matchAll(
			/The mutation score is ([0-9]+(?:\.[0-9]+)?) \((\d+) passed, (\d+) failed, (\d+) skipped, total is (\d+)\)/gu,
		),
	];
	if (matches.length !== 1)
		throw new Error("Go mutation output did not contain one valid summary");
	const [, reportedScore, killedText, survivedText, skippedText, totalText] =
		matches[0]!;
	const killed = Number(killedText);
	const survived = Number(survivedText);
	const skipped = Number(skippedText);
	const total = Number(totalText);
	if (
		![killed, survived, skipped, total].every(Number.isSafeInteger) ||
		killed + survived + skipped !== total
	)
		throw new Error("Go mutation summary counts are inconsistent");
	const score = total === 0 ? null : killed / total;
	const expectedScore = score ?? 0;
	if (
		reportedScore === undefined ||
		Math.abs(Number(reportedScore) - expectedScore) > 0.000001
	)
		throw new Error("Go mutation summary score does not match its counts");
	return { killed, survived, skipped, total, score };
}
