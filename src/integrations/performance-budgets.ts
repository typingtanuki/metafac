import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

const MAX_CONTEXT_ITEMS = 64;
const MAX_CONTEXT_TEXT_LENGTH = 256;
const MAX_MACROBENCHMARK_REPORT_BYTES = 16 * 1024 * 1024;
const MAX_MACROBENCHMARK_SAMPLES = 10_000;

export type PerformanceBudgetBaseline = Readonly<{
	id: string;
	metricName: string;
	unit: string;
	value: number;
	direction: "lower-is-better" | "higher-is-better";
	maximumRegressionPercent: number;
	environment: Readonly<Record<string, string>>;
}>;

export type PerformanceBudgetMeasurement = Readonly<{
	metricName: string;
	unit: string;
	value: number;
	toolVersions?: Readonly<Record<string, string>>;
	environment?: Readonly<Record<string, string>>;
}>;

export type PerformanceBudgetSource =
	| Readonly<{ kind: "caller-measurement" }>
	| Readonly<{
			kind: "artifact-size";
			artifactPath: string;
			artifactSha256: string;
			sizeBytes: number;
	  }>
	| Readonly<{
			kind: "android-macrobenchmark";
			reportPath: string;
			reportSha256: string;
			benchmarkName: string;
			benchmarkClass?: string;
			sampleCount: number;
	  }>;

export type PerformanceBudgetResult = Readonly<{
	passed: boolean;
	baselineId: string;
	metricName: string;
	unit: string;
	measuredValue: number;
	baselineValue: number;
	maximumRegressionPercent: number;
	regressionPercent: number | null;
	environment: Readonly<Record<string, string>>;
	environmentDifferences: readonly string[];
	source: PerformanceBudgetSource;
}>;

export type ArtifactSizeBudgetOptions = Readonly<{
	repositoryPath: string;
	artifactPath: string;
	baseline: PerformanceBudgetBaseline;
	toolVersions?: Readonly<Record<string, string>>;
}>;

export type AndroidMacrobenchmarkBudgetOptions = Readonly<{
	repositoryPath: string;
	reportPath: string;
	benchmarkName: string;
	benchmarkClass?: string;
	baseline: PerformanceBudgetBaseline;
	toolVersions?: Readonly<Record<string, string>>;
}>;

function requiredText(value: unknown, label: string): string {
	if (
		typeof value !== "string" ||
		!value.trim() ||
		value.length > MAX_CONTEXT_TEXT_LENGTH
	) {
		throw new Error(`${label} must be a non-empty string no longer than ${MAX_CONTEXT_TEXT_LENGTH} characters`);
	}
	return value;
}

function finiteNonNegative(value: unknown, label: string): number {
	if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
		throw new Error(`${label} must be a finite non-negative number`);
	}
	return value;
}

function stringRecord(
	value: Readonly<Record<string, string>> | undefined,
	label: string,
): Readonly<Record<string, string>> {
	if (value === undefined) return Object.freeze({});
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		throw new Error(`${label} must be a string map`);
	}
	const entries = Object.entries(value);
	if (entries.length > MAX_CONTEXT_ITEMS) {
		throw new Error(`${label} has too many entries`);
	}
	return Object.freeze(
		Object.fromEntries(
			entries.map(([key, item]) => [
				requiredText(key, `${label} key`),
				requiredText(item, `${label} value`),
			]),
		),
	);
}

function validateBaseline(
	baseline: PerformanceBudgetBaseline,
): PerformanceBudgetBaseline {
	if (!baseline || typeof baseline !== "object" || Array.isArray(baseline)) {
		throw new Error("Performance budget baseline is required");
	}
	if (baseline.environment === undefined) {
		throw new Error("Baseline environment is required");
	}
	const id = requiredText(baseline.id, "Baseline id");
	const metricName = requiredText(baseline.metricName, "Baseline metricName");
	const unit = requiredText(baseline.unit, "Baseline unit");
	const value = finiteNonNegative(baseline.value, "Baseline value");
	if (
		baseline.direction !== "lower-is-better" &&
		baseline.direction !== "higher-is-better"
	) {
		throw new Error("Baseline direction is invalid");
	}
	if (
		typeof baseline.maximumRegressionPercent !== "number" ||
		!Number.isFinite(baseline.maximumRegressionPercent) ||
		baseline.maximumRegressionPercent < 0 ||
		baseline.maximumRegressionPercent > 1000
	) {
		throw new Error("Baseline maximumRegressionPercent must be between 0 and 1000");
	}
	const environment = stringRecord(baseline.environment, "Baseline environment");
	if (!Object.keys(environment).length) {
		throw new Error("Baseline environment must not be empty");
	}
	return Object.freeze({
		id,
		metricName,
		unit,
		value,
		direction: baseline.direction,
		maximumRegressionPercent: baseline.maximumRegressionPercent,
		environment,
	});
}

function environmentDifferences(
	baseline: Readonly<Record<string, string>>,
	current: Readonly<Record<string, string>>,
): readonly string[] {
	const keys = new Set([...Object.keys(baseline), ...Object.keys(current)]);
	return Object.freeze(
		[...keys]
			.sort()
			.filter((key) => baseline[key] !== current[key])
			.map((key) => `${key}: ${baseline[key] ?? "<missing>"} -> ${current[key] ?? "<missing>"}`),
	);
}

function compare(
	measurement: PerformanceBudgetMeasurement,
	baselineInput: PerformanceBudgetBaseline,
	extraEnvironment: Readonly<Record<string, string>>,
	source: PerformanceBudgetSource,
): PerformanceBudgetResult {
	const baseline = validateBaseline(baselineInput);
	if (
		!measurement ||
		typeof measurement !== "object" ||
		Array.isArray(measurement)
	) {
		throw new Error("Performance budget measurement is required");
	}
	const metricName = requiredText(measurement.metricName, "Measurement metricName");
	const unit = requiredText(measurement.unit, "Measurement unit");
	const value = finiteNonNegative(measurement.value, "Measurement value");
	if (metricName !== baseline.metricName) {
		throw new Error(`Measurement metric ${metricName} does not match baseline metric ${baseline.metricName}`);
	}
	if (unit !== baseline.unit) {
		throw new Error(`Measurement unit ${unit} does not match baseline unit ${baseline.unit}`);
	}
	const toolVersions = stringRecord(measurement.toolVersions, "Tool versions");
	const suppliedEnvironment = stringRecord(
		measurement.environment,
		"Measurement environment",
	);
	const additionalEnvironment = stringRecord(
		extraEnvironment,
		"Additional environment",
	);
	const environment = Object.freeze({
		"host.platform": process.platform,
		"host.architecture": process.arch,
		"host.nodeVersion": process.versions.node,
		...Object.fromEntries(
			Object.entries(toolVersions).map(([name, version]) => [
				`tool.${name}`,
				version,
			]),
		),
		...Object.fromEntries(
			Object.entries(suppliedEnvironment).map(([name, value]) => [
				`measurement.${name}`,
				value,
			]),
		),
		...additionalEnvironment,
	});
	const maximumDelta = baseline.value * baseline.maximumRegressionPercent / 100;
	const passed = baseline.direction === "lower-is-better"
		? value <= baseline.value + maximumDelta
		: value >= baseline.value - maximumDelta;
	const regression = baseline.value === 0
		? value === 0 ? 0 : null
		: baseline.direction === "lower-is-better"
			? ((value - baseline.value) / baseline.value) * 100
			: ((baseline.value - value) / baseline.value) * 100;
	return Object.freeze({
		passed,
		baselineId: baseline.id,
		metricName,
		unit,
		measuredValue: value,
		baselineValue: baseline.value,
		maximumRegressionPercent: baseline.maximumRegressionPercent,
		regressionPercent: regression !== null && Number.isFinite(regression)
			? regression
			: null,
		environment,
		environmentDifferences: environmentDifferences(
			baseline.environment,
			environment,
		),
		source,
	});
}

/** Compares an externally measured value with one explicit, environment-labeled baseline. */
export function comparePerformanceBudget(
	measurement: PerformanceBudgetMeasurement,
	baseline: PerformanceBudgetBaseline,
): PerformanceBudgetResult {
	return compare(
		measurement,
		baseline,
		{},
		Object.freeze({ kind: "caller-measurement" }),
	);
}

function within(root: string, candidate: string): boolean {
	const path = relative(root, candidate);
	return path === "" || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
}

async function repositoryFile(
	repositoryPath: string,
	selectedPath: string,
	label: string,
): Promise<{ root: string; absolutePath: string; relativePath: string }> {
	if (
		typeof repositoryPath !== "string" ||
		!repositoryPath.trim() ||
		repositoryPath.includes("\0") ||
		typeof selectedPath !== "string" ||
		!selectedPath.trim() ||
		selectedPath.includes("\0") ||
		isAbsolute(selectedPath)
	) {
		throw new Error(`${label} must be a repository-relative path`);
	}
	const root = await realpath(repositoryPath);
	const candidate = resolve(root, selectedPath);
	if (!within(root, candidate)) throw new Error(`${label} must remain inside the repository`);
	const info = await lstat(candidate);
	if (!info.isFile() || info.isSymbolicLink()) {
		throw new Error(`${label} must be a regular non-symlink file`);
	}
	const absolutePath = await realpath(candidate);
	if (!within(root, absolutePath)) throw new Error(`${label} must remain inside the repository`);
	return {
		root,
		absolutePath,
		relativePath: relative(root, absolutePath).split(sep).join("/"),
	};
}

function sameFileState(
	before: Awaited<ReturnType<typeof lstat>>,
	after: Awaited<ReturnType<typeof lstat>>,
): boolean {
	return before.isFile() && after.isFile() && !after.isSymbolicLink() &&
		before.dev === after.dev && before.ino === after.ino &&
		before.size === after.size && before.mtimeMs === after.mtimeMs;
}

async function sha256File(path: string): Promise<string> {
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(path)) hash.update(chunk);
	return hash.digest("hex");
}

/** Measures one repository-contained package or binary and compares its exact byte size. */
export async function checkArtifactSizeBudget(
	options: ArtifactSizeBudgetOptions,
): Promise<PerformanceBudgetResult> {
	const baseline = validateBaseline(options.baseline);
	if (baseline.unit !== "bytes") {
		throw new Error("Artifact size baseline unit must be bytes");
	}
	const artifact = await repositoryFile(
		options.repositoryPath,
		options.artifactPath,
		"Artifact path",
	);
	const before = await lstat(artifact.absolutePath);
	if (!Number.isSafeInteger(before.size)) {
		throw new Error("Artifact size is outside the supported byte range");
	}
	const artifactSha256 = await sha256File(artifact.absolutePath);
	const after = await lstat(artifact.absolutePath);
	if (!sameFileState(before, after)) {
		throw new Error("Artifact changed while measuring its size");
	}
	return compare(
		{
			metricName: baseline.metricName,
			unit: "bytes",
			value: before.size,
			toolVersions: options.toolVersions,
		},
		baseline,
		{},
		Object.freeze({
			kind: "artifact-size",
			artifactPath: artifact.relativePath,
			artifactSha256,
			sizeBytes: before.size,
		}),
	);
}

function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value)
		? value as Record<string, unknown>
		: undefined;
}

function androidEnvironment(report: Record<string, unknown>): Record<string, string> {
	const context = record(report.context);
	const build = record(context?.build);
	const version = record(build?.version);
	const values: Record<string, unknown> = {
		"android.brand": build?.brand,
		"android.device": build?.device,
		"android.model": build?.model,
		"android.sdk": version?.sdk,
		"android.cpuCoreCount": context?.cpuCoreCount,
		"android.cpuMaxFreqHz": context?.cpuMaxFreqHz,
		"android.memTotalBytes": context?.memTotalBytes,
		"android.cpuLocked": context?.cpuLocked,
		"android.sustainedPerformanceModeEnabled": context?.sustainedPerformanceModeEnabled,
	};
	return Object.fromEntries(
		Object.entries(values)
			.filter(([, value]) =>
				typeof value === "string" ||
				typeof value === "number" && Number.isFinite(value) ||
				typeof value === "boolean",
			)
			.map(([key, value]) => [key, String(value)]),
	);
}

/** Reads one Android Macrobenchmark JSON metric median and compares it with an explicit baseline. */
export async function checkAndroidMacrobenchmarkBudget(
	options: AndroidMacrobenchmarkBudgetOptions,
): Promise<PerformanceBudgetResult> {
	const baseline = validateBaseline(options.baseline);
	requiredText(options.benchmarkName, "Benchmark name");
	if (options.benchmarkClass !== undefined) {
		requiredText(options.benchmarkClass, "Benchmark class");
	}
	const reportFile = await repositoryFile(
		options.repositoryPath,
		options.reportPath,
		"Macrobenchmark report path",
	);
	const before = await lstat(reportFile.absolutePath);
	if (before.size > MAX_MACROBENCHMARK_REPORT_BYTES) {
		throw new Error("Macrobenchmark report exceeds the supported size limit");
	}
	const contents = await readFile(reportFile.absolutePath);
	const after = await lstat(reportFile.absolutePath);
	if (!sameFileState(before, after)) {
		throw new Error("Macrobenchmark report changed while reading it");
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(contents.toString("utf8"));
	} catch {
		throw new Error("Macrobenchmark report is not valid JSON");
	}
	const report = record(parsed);
	if (!report) throw new Error("Macrobenchmark report must be an object");
	const benchmarks = report.benchmarks;
	if (!Array.isArray(benchmarks)) {
		throw new Error("Macrobenchmark report has no benchmark results");
	}
	const matches = benchmarks.filter((value) => {
		const benchmark = record(value);
		return benchmark?.name === options.benchmarkName &&
			(options.benchmarkClass === undefined ||
				benchmark.className === options.benchmarkClass);
	});
	if (matches.length !== 1) {
		throw new Error("Macrobenchmark selection must match exactly one result");
	}
	const benchmark = record(matches[0]);
	const metrics = record(benchmark?.metrics);
	const metric = record(metrics?.[baseline.metricName]);
	const value = finiteNonNegative(metric?.median, "Macrobenchmark median");
	const runs = metric?.runs;
	if (
		!Array.isArray(runs) ||
		!runs.length ||
		runs.length > MAX_MACROBENCHMARK_SAMPLES ||
		runs.some((run) => typeof run !== "number" || !Number.isFinite(run) || run < 0)
	) {
		throw new Error("Macrobenchmark metric runs are missing or invalid");
	}
	const environment = androidEnvironment(report);
	return compare(
		{
			metricName: baseline.metricName,
			unit: baseline.unit,
			value,
			toolVersions: options.toolVersions,
		},
		baseline,
		environment,
		Object.freeze({
			kind: "android-macrobenchmark",
			reportPath: reportFile.relativePath,
			reportSha256: createHash("sha256").update(contents).digest("hex"),
			benchmarkName: options.benchmarkName,
			...(options.benchmarkClass ? { benchmarkClass: options.benchmarkClass } : {}),
			sampleCount: runs.length,
		}),
	);
}
