# Compare performance and artifact-size budgets

Use `metafac/integrations/performance-budgets` to compare one measured metric with an explicit baseline. It does not run benchmarks or invent a baseline: run the repository's benchmark/build command separately, then supply the resulting measurement and checked-in baseline.

```ts
import {
  checkArtifactSizeBudget,
  comparePerformanceBudget,
} from "metafac/integrations/performance-budgets";

const baseline = {
  id: "release-2026-11",
  metricName: "apk-size",
  unit: "bytes",
  value: 8_000_000,
  direction: "lower-is-better",
  maximumRegressionPercent: 3,
  environment: {
    "host.platform": "linux",
    "host.architecture": "x64",
    "tool.gradle": "8.14",
  },
} as const;

const apk = await checkArtifactSizeBudget({
  repositoryPath: process.cwd(),
  artifactPath: "app/build/outputs/apk/release/app-release.apk",
  baseline,
  toolVersions: { gradle: "8.14", kotlin: "2.2.0" },
});

const startup = comparePerformanceBudget(
  {
    metricName: "startup-ms",
    unit: "ms",
    value: 310,
    toolVersions: { benchmark: "1.4.1" },
    environment: { commit: "abc123" },
  },
  { ...baseline, metricName: "startup-ms", unit: "ms", value: 300 },
);
```

`checkArtifactSizeBudget` accepts a repository-relative, regular non-symlink file and measures its exact byte length and SHA-256. `comparePerformanceBudget` accepts caller-measured metrics, including benchmark timings and resource values. Both require an explicit metric name, unit, direction, baseline value, maximum regression percentage, baseline ID, and baseline environment. Lower-is-better budgets cover package/binary size, latency, and resource ceilings; higher-is-better supports throughput-like metrics.

## Android Macrobenchmark reports

`checkAndroidMacrobenchmarkBudget` reads one standard Android Macrobenchmark `*-benchmarkData.json` report, selects exactly one benchmark by name (and optionally class), reads the selected metric's reported median and run count, and compares it with the baseline. It hashes the report and records available device context, including model, SDK, CPU count/frequency, and memory. For example, use `metricName: "timeToInitialDisplayMs"` and `unit: "ms"` for Android startup timing.

```ts
import { checkAndroidMacrobenchmarkBudget } from "metafac/integrations/performance-budgets";

const startup = await checkAndroidMacrobenchmarkBudget({
  repositoryPath: process.cwd(),
  reportPath: "macrobenchmark/build/outputs/connected_android_test_additional_output/startup-benchmarkData.json",
  benchmarkName: "startup",
  benchmarkClass: "com.example.StartupBenchmark",
  toolVersions: { gradle: "8.14", macrobenchmark: "1.4.1" },
  baseline: {
    id: "pixel8-cold-start-v3",
    metricName: "timeToInitialDisplayMs",
    unit: "ms",
    value: 320,
    direction: "lower-is-better",
    maximumRegressionPercent: 5,
    environment: {
      "host.platform": "linux",
      "host.architecture": "x64",
      "tool.gradle": "8.14",
      "android.model": "Pixel 8",
      "android.sdk": "35",
    },
  },
});
```

The Macrobenchmark report must be inside the repository, at most 16 MiB, and stable while read. The selected metric must contain a finite non-negative `median` and between 1 and 10,000 finite run values. A report can contain multiple benchmarks with the same name; include `benchmarkClass` to disambiguate them. Android documents the report structure and CI collection in [Benchmark in CI](https://developer.android.com/topic/performance/benchmarking/benchmarking-in-ci).

## Baseline and variance policy

The result records current host OS, architecture, Node version, caller-supplied tool versions, and (for Macrobenchmark) the device context in the report. `environmentDifferences` lists missing or changed fields against the baseline. These differences do **not** alter `passed`; caller policy must decide whether a host/device/toolchain mismatch invalidates a comparison. Keep benchmark mode, device identity, compilation mode, workload, and tool versions in the explicit baseline/environment so results are comparable.

The API validates shape and bounds, but does not verify that the baseline is trusted, that the benchmark command used the claimed configuration, or that a tool version is truthful. It performs no signing, upload, device provisioning, or benchmark execution. Authorization and baseline review remain with the caller. Results are measurements, not a reproducibility guarantee or performance approval.
