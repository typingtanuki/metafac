# Run Go race tests and collect coverage

Use the opt-in direct operations `runGoRaceTests` and `runGoCoverage` from `metafac/integrations/go-test-operations`. They are separate from `createGoSteps()`; the default Go validation sequence does not add race or coverage work.

```ts
import { runGoRaceTests, runGoCoverage } from "metafac/integrations/go-test-operations";

const scope = {
  repositoryPath: "/workspace/project",
  workspacePath: "services/api",
  packagePatterns: ["./internal/...", "./cmd/api"],
  buildTags: ["integration"],
  platform: { goos: "linux", goarch: "amd64" },
  timeoutMs: 300_000,
};

const race = await runGoRaceTests(scope);
const coverage = await runGoCoverage({ ...scope, coverageProfilePath: "artifacts/go-coverage.out" });
```

Provide the exact native `GOOS` and `GOARCH` to be tested. Before either operation runs tests, it queries `go env GOHOSTOS GOHOSTARCH`; a mismatch returns `platform-mismatch` without invoking `go test`. Go test execution is not cross-compilation. Race support additionally depends on Go's supported OS/architecture combinations, a suitable C compiler, and cgo; unsupported environments return a failed command result. See the [Go race detector requirements](https://go.dev/doc/articles/race_detector#Requirements).

`packagePatterns` defaults to `./...`; optional build tags and package patterns are validated and passed explicitly. Both commands use `go test -json`; result summaries expose test counts and failure status, not raw output or source paths. A nonzero command, missing Go tool, timeout, unsupported platform, or malformed output fails closed. The maximum timeout is ten minutes, including the host-platform check.

Race detection observes only memory races that occur in the executed tests and workload; a pass does not prove race freedom. The race detector has substantial runtime and memory overhead (the Go documentation describes typical increases of 5–10x memory and 2–20x execution time). Select a test scope and timeout that fit the runner.

`runGoCoverage` writes a new profile at `coverageProfilePath`, which must be repository-relative, under an existing repository directory, and must not already exist. The profile is retained on successful generation and returned with its relative path, SHA-256, byte length, block count, and covered-block count; it is deleted when empty or invalid. The profile is limited to 64 MiB. It can contain source filenames, so treat the generated artifact according to repository privacy rules. Coverage reflects only code executed by the selected tests and tags; it does not prove untested behavior. Use Go's [`go tool cover`](https://go.dev/doc/build-cover) to render the profile or calculate function-level summaries, outside this operation.

The Go commands may download modules, execute module-controlled code, and consume substantial CPU, memory, and disk. Authorize the selected repository/workspace and account for those effects before invocation. See the [Go integration contract](../reference/steps/go.md#race-detection-and-coverage).
