---

id: "use-go-test-profiles"
title: "Run Go race tests and collect coverage"
revision: 2
trailingNewlines: 1
description: "How-to for Run Go race tests and collect coverage; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Run Go race tests and collect coverage

Use opt-in Rust operations `metafac::go_test_operations::run_go_race_tests` and `run_go_coverage`, with `GoTestScope` and `GoTestOperationOptions`. They are separate from standard Go validation; the default sequence does not add race or coverage work.

Provide the exact native GOOS and GOARCH to be tested. Before either operation runs tests, it queries `go env GOHOSTOS GOHOSTARCH`; a mismatch returns `platform-mismatch` without invoking `go test`. Go test execution is not cross-compilation. Race support additionally depends on Go's supported OS/architecture combinations, a suitable C compiler, and cgo; unsupported environments return a failed command result. See the [Go race detector requirements](https://go.dev/doc/articles/race_detector#Requirements).

Package patterns default to `./...`; optional build tags and package patterns are validated and passed explicitly. Both commands use `go test -json`; result summaries expose test counts and failure status, not raw output or source paths. A nonzero command, missing Go tool, timeout, unsupported platform, or malformed output fails closed. The maximum timeout is ten minutes, including the host-platform check.

Race detection observes only races that occur in the executed tests and workload; a pass does not prove race freedom. The detector has substantial runtime and memory overhead (Go documentation describes typical increases of 5–10x memory and 2–20x execution time). Select a suitable scope and timeout.

`run_go_coverage` writes a new profile at the requested repository-relative path under an existing directory; the path must not already exist. The retained profile is limited to 64 MiB and returned with relative path, SHA-256, byte length, block count, and covered-block count; it is deleted when empty or invalid. It can contain source filenames, so apply repository privacy rules. Coverage reflects only code executed by selected tests and tags; it does not prove untested behavior. Use Go's [`go tool cover`](https://go.dev/doc/build-cover) to render or summarize it outside this operation.

`summarize_go_coverage` groups coverage runs by workspace and native platform, keeping package-pattern/build-tag runs separate rather than adding potentially overlapping counts. It imposes no threshold. In multi-module `go.work`, invoke coverage for each intended module. Mutation testing is separate: `parse_go_mutation_summary` parses go-mutesting aggregate output but does not run the tool or impose a threshold.

Go commands may download modules, execute module-controlled code, and consume substantial CPU, memory, and disk. Authorize the selected repository/workspace and effects before invocation. See the [Go integration contract](../reference/steps/go.md#race-detection-and-coverage).
