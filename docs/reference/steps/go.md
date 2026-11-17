# Go validation steps

`createGoSteps(runtime?)` from `metafac/workflow/steps/code/go` returns four sequential steps: `go build`, `go test -json`, a read-only `gofmt -l` check, and `go vet`. Input fields are `repositoryPath`, optional repository-relative `workspacePath`, `packagePatterns` (default `./...`), and `buildTags`.

The selected directory is canonicalized and must remain within the Git repository. Go resolves the module or `go.work` workspace from that working directory; the caller's `GOWORK`/`GOFLAGS` environment still applies. Package patterns cannot be command-line flags, absolute paths, or parent-directory escapes. Build tags are validated and passed consistently to build, test, vet, and `go list` file selection. Formatting uses `go list` to select Go, cgo, internal-test, and external-test source files for those patterns/tags, then invokes `gofmt -l` in bounded argument batches; it never rewrites files.

Results are appended to workflow metadata key `GO_COMMAND_RESULTS`. Each record contains the selected module/workspace, package patterns, tags, command arguments/log paths, source fingerprint/stability, and outcome. Test commands use `go test -json`; failing test names/counts are distinguished from package/build failures and missing tools/toolchain components. Zero executed tests are visible as `executedTestCount: 0`. A successful command is not project-validation approval.

Go build, vet, tests, and package discovery execute module-controlled tooling; caller authorization applies to the selected repository/workspace. Go and gofmt must be installed. Use package patterns and build tags that match the intended CI matrix; a single target's success does not establish coverage for every platform or tag combination.

## Race detection and coverage

`runGoRaceTests` and `runGoCoverage` from `metafac/integrations/go-test-operations` are opt-in direct operations; they do not change the four-step `createGoSteps()` sequence. Both require an explicit native `platform: { goos, goarch }`, optional package patterns/build tags, and a timeout of at most ten minutes. They compare the requested platform with `go env GOHOSTOS GOHOSTARCH` before executing tests, and use validated package patterns with `go test -json`.

The race operation adds `-race`; support requires cgo and an installed C compiler on non-Darwin systems. Race detection reports only races that occur in the executed tests/workload and typically increases memory use by 5–10x and execution time by 2–20x. See the [official race detector requirements and overhead](https://go.dev/doc/articles/race_detector#Requirements).

Coverage requires a new repository-relative `coverageProfilePath` under an existing directory. A valid text profile is retained up to 64 MiB and summarized by relative path, SHA-256, byte length, block count, and covered-block count. Existing outputs are never overwritten; empty or invalid outputs are removed. Profiles may contain source filenames. Coverage reflects only the selected tests, packages, and build tags; use `go tool cover` to create HTML or function summaries. See [Go coverage profiling](https://go.dev/doc/build-cover).

`summarizeGoCoverage(results)` groups coverage results by `scope.workspacePath` and native target. It preserves separate package-pattern/build-tag runs; overlapping runs are not summed, and no threshold is imposed. In a multi-module Go workspace, select each intended module/workspace explicitly. Coverage is evidence about the selected execution, not acceptance-test approval.

Mutation testing is a separate, caller-owned operation. High-risk packages can be selected for an optional mutation-testing action in a disposable worktree. `parseGoMutationSummary(output)` parses go-mutesting's aggregate killed/survived/skipped counts and score but does not execute the source-mutating engine or impose a threshold. See the [usage guide](../../how-to-guides/use-go-test-profiles.md) for the isolation and acceptance-test boundary.

Both commands can resolve/download modules and execute module-controlled code. The direct API returns bounded structured results without raw command output or source paths; the coverage file itself remains an artifact that must be handled as potentially sensitive. See the [usage guide](../../how-to-guides/use-go-test-profiles.md).

## Module cache integrity and privacy

`runGoModuleIntegrityCheck` and `inspectGoModulePrivacy` are direct operations exported by `metafac/integrations/go-modules`. `go mod verify` checks downloaded module-cache contents against hashes recorded when downloaded; it is not publisher-signature or provenance verification. Go may need module metadata while calculating the build list, so the operation is not guaranteed offline or read-only.

`inspectGoModulePrivacy` reads `go env -json` for `GOPRIVATE`, `GONOPROXY`, `GONOSUMDB`, `GOPROXY`, and `GOSUMDB`, then returns only pattern counts, effective bypass sources, checksum database mode, and proxy/fallback categories. It never returns raw patterns, endpoints, credentials, or command output. This configuration summary cannot establish that a particular module path is covered by the patterns; review actual paths and organizational policy separately.

Both operations require a repository path and optional contained `workspacePath`; execution has a maximum five-minute timeout. They run Go directly without a shell and do not retain output. Private module paths can appear in raw Go errors, so failures return only generic status.

## Vulnerability analysis

`runGoVulncheck` from `metafac/integrations/go-vulncheck` runs `govulncheck -json` for a repository-contained `workspacePath` and explicit `packagePatterns` (default `./...`). Results preserve that scope, advisory IDs, fixed versions, and aggregate reachability as `dependency-only` or `call-path`; source traces, file paths, raw output, and database URLs are not returned. `passed` means no known vulnerabilities were reported, regardless of whether findings have a call path.

The streaming JSON config's `db_last_modified` timestamp is returned with its age in days. `databaseFreshness: "recent"` uses a seven-day threshold; `"stale"` is older, and `"unknown"` means no valid timestamp or a future timestamp. This describes the database content timestamp, not proof that a remote database/cache was current at scan time. `govulncheck` exits successfully in JSON mode even when findings exist; the result's `passed` value is derived from parsed advisory findings.

The default timeout is two minutes, capped at five. The tool queries Go's vulnerability database; Go documents that requests contain module paths already known to have vulnerabilities, not source code. Consider private-module disclosure before running. Tool failures and unsupported/malformed output fail closed with generic errors that do not expose private paths. See the [govulncheck guide](../../how-to-guides/use-go-vulncheck.md).
