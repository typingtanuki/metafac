import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import {
	checkAndroidMacrobenchmarkBudget,
	checkArtifactSizeBudget,
	comparePerformanceBudget,
	type PerformanceBudgetBaseline,
} from "../src/integrations/performance-budgets.js";

const temporaryRoots: string[] = [];
after(async () => {
	await Promise.all(
		temporaryRoots.map((root) => rm(root, { recursive: true, force: true })),
	);
});

async function temporaryRoot(): Promise<string> {
	const root = await mkdtemp(join(tmpdir(), "metafac-performance-budget-"));
	temporaryRoots.push(root);
	return root;
}

function baseline(
	options: Partial<PerformanceBudgetBaseline> = {},
): PerformanceBudgetBaseline {
	return {
		id: "release-2026-11",
		metricName: "startup-ms",
		unit: "ms",
		value: 100,
		direction: "lower-is-better",
		maximumRegressionPercent: 5,
		environment: {
			"host.platform": process.platform,
			"host.architecture": process.arch,
			"host.nodeVersion": process.versions.node,
			"tool.gradle": "8.14",
		},
		...options,
	};
}

test("requires a non-empty baseline environment", () => {
	assert.throws(
		() =>
			comparePerformanceBudget(
				{ metricName: "startup-ms", unit: "ms", value: 100 },
				baseline({ environment: {} }),
			),
		/Baseline environment must not be empty/u,
	);
});

test("compares explicit performance budgets and records environment variance", () => {
	const result = comparePerformanceBudget(
		{
			metricName: "startup-ms",
			unit: "ms",
			value: 104,
			toolVersions: { gradle: "8.15" },
		},
		baseline(),
	);
	assert.equal(result.passed, true);
	assert.equal(result.regressionPercent, 4);
	assert.deepEqual(result.environmentDifferences, [
		"tool.gradle: 8.14 -> 8.15",
	]);

	const regression = comparePerformanceBudget(
		{ metricName: "startup-ms", unit: "ms", value: 106 },
		baseline(),
	);
	assert.equal(regression.passed, false);
	assert.equal(regression.regressionPercent, 6);

	const higherIsBetter = comparePerformanceBudget(
		{
			metricName: "throughput",
			unit: "ops/s",
			value: 96,
		},
		baseline({
			metricName: "throughput",
			unit: "ops/s",
			value: 100,
			direction: "higher-is-better",
		}),
	);
	assert.equal(higherIsBetter.passed, true);
	assert.equal(higherIsBetter.regressionPercent, 4);
	assert.throws(
		() =>
			comparePerformanceBudget(
				{ metricName: "startup-ms", unit: "bytes", value: 100 },
				baseline(),
			),
		/unit bytes does not match baseline unit ms/u,
	);
});

test("measures a repository artifact and binds its budget result to the file digest", async () => {
	const root = await temporaryRoot();
	const artifact = join(root, "app.apk");
	const bytes = Buffer.from("apk-bytes");
	await writeFile(artifact, bytes);
	const result = await checkArtifactSizeBudget({
		repositoryPath: root,
		artifactPath: "app.apk",
		baseline: baseline({
			metricName: "apk-size",
			unit: "bytes",
			value: bytes.length,
			maximumRegressionPercent: 0,
		}),
	});

	assert.equal(result.passed, true);
	assert.equal(result.measuredValue, bytes.length);
	assert.deepEqual(result.source, {
		kind: "artifact-size",
		artifactPath: "app.apk",
		artifactSha256: createHash("sha256").update(bytes).digest("hex"),
		sizeBytes: bytes.length,
	});
});

test("reads Android Macrobenchmark medians and reports device variance", async () => {
	const root = await temporaryRoot();
	const reportPath = join(root, "startup-benchmarkData.json");
	const report = {
		context: {
			build: {
				brand: "Google",
				device: "shiba",
				model: "Pixel 8",
				version: { sdk: 35 },
			},
			cpuCoreCount: 8,
			cpuMaxFreqHz: 2803200000,
			memTotalBytes: 8000000000,
			cpuLocked: false,
			sustainedPerformanceModeEnabled: false,
		},
		benchmarks: [
			{
				name: "startup",
				className: "sample.StartupBenchmark",
				metrics: {
					timeToInitialDisplayMs: {
						minimum: 300,
						maximum: 400,
						median: 350,
						runs: [300, 350, 400],
					},
				},
			},
			{
				name: "startup",
				className: "sample.WarmStartupBenchmark",
				metrics: {
					timeToInitialDisplayMs: {
						minimum: 100,
						maximum: 200,
						median: 150,
						runs: [100, 150, 200],
					},
				},
			},
		],
	};
	const reportBytes = Buffer.from(JSON.stringify(report));
	await writeFile(reportPath, reportBytes);
	const result = await checkAndroidMacrobenchmarkBudget({
		repositoryPath: root,
		reportPath: "startup-benchmarkData.json",
		benchmarkName: "startup",
		benchmarkClass: "sample.StartupBenchmark",
		toolVersions: { gradle: "8.14", macrobenchmark: "1.4.1" },
		baseline: baseline({
			metricName: "timeToInitialDisplayMs",
			unit: "ms",
			value: 340,
			environment: {
				"host.platform": process.platform,
				"host.architecture": process.arch,
				"host.nodeVersion": process.versions.node,
				"tool.gradle": "8.14",
				"tool.macrobenchmark": "1.4.1",
				"android.model": "Pixel 7",
			},
		}),
	});

	assert.equal(result.passed, true);
	assert.equal(result.measuredValue, 350);
	assert.deepEqual(result.environmentDifferences, [
		"android.brand: <missing> -> Google",
		"android.cpuCoreCount: <missing> -> 8",
		"android.cpuLocked: <missing> -> false",
		"android.cpuMaxFreqHz: <missing> -> 2803200000",
		"android.device: <missing> -> shiba",
		"android.memTotalBytes: <missing> -> 8000000000",
		"android.model: Pixel 7 -> Pixel 8",
		"android.sdk: <missing> -> 35",
		"android.sustainedPerformanceModeEnabled: <missing> -> false",
	]);
	assert.deepEqual(result.source, {
		kind: "android-macrobenchmark",
		reportPath: "startup-benchmarkData.json",
		reportSha256: createHash("sha256").update(reportBytes).digest("hex"),
		benchmarkName: "startup",
		benchmarkClass: "sample.StartupBenchmark",
		sampleCount: 3,
	});
});

test("rejects ambiguous benchmark selection and artifacts outside the repository", async () => {
	const root = await temporaryRoot();
	const report = {
		benchmarks: [
			{ name: "startup", metrics: { "timeToInitialDisplayMs": { median: 10, runs: [10] } } },
			{ name: "startup", metrics: { "timeToInitialDisplayMs": { median: 20, runs: [20] } } },
		],
	};
	await mkdir(join(root, "build"), { recursive: true });
	await writeFile(join(root, "build", "benchmarkData.json"), JSON.stringify(report));
	await assert.rejects(
		checkAndroidMacrobenchmarkBudget({
			repositoryPath: root,
			reportPath: "build/benchmarkData.json",
			benchmarkName: "startup",
			baseline: baseline({ metricName: "timeToInitialDisplayMs" }),
		}),
		/match exactly one result/u,
	);

	const outside = join(await temporaryRoot(), "outside.apk");
	await writeFile(outside, "no");
	await assert.rejects(
		checkArtifactSizeBudget({
			repositoryPath: root,
			artifactPath: "../outside.apk",
			baseline: baseline({ metricName: "apk-size", unit: "bytes" }),
		}),
		/remain inside the repository/u,
	);
	await symlink(outside, join(root, "link.apk"));
	await assert.rejects(
		checkArtifactSizeBudget({
			repositoryPath: root,
			artifactPath: "link.apk",
			baseline: baseline({ metricName: "apk-size", unit: "bytes" }),
		}),
		/regular non-symlink/u,
	);
});
