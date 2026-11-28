---

id: "use-go-module-integrity"
title: "Go module integrity and privacy checks"
revision: 2
trailingNewlines: 1
description: "How-to for Go module integrity and privacy checks; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Go module integrity and privacy checks

Use `metafac::go_modules::run_go_module_integrity_check` and `inspect_go_module_privacy` with their Rust options and command-runner APIs.

Both operations run the installed Go tool in a repository-contained workspace, without a shell, with a five-minute maximum timeout. Neither writes retained logs or returns raw command output. The privacy inspection captures `go env -json` only in memory and returns pattern counts and classifications, never module path patterns, proxy endpoints, or embedded credentials. Treat the result as configuration evidence, not policy approval: it cannot determine whether a particular module path matches configured patterns.

`run_go_module_integrity_check` invokes `go mod verify`. It verifies cached module zip files and extracted directories against hashes recorded when downloaded. It does not authenticate the publisher, validate signed provenance, or establish package trust. Building the module list may fetch missing `go.mod` files and add missing `go.sum` entries, so the check is not guaranteed offline or read-only. Treat command failure as generic; raw output may include private module paths.

The privacy summary indicates whether `GOPRIVATE` patterns are configured, whether proxy/checksum bypass comes from `GONOPROXY`/`GONOSUMDB` or defaults, checksum database mode, proxy/direct/off entries, and whether proxy fallback occurs only on 404/410 or on any error. Review actual patterns, private module paths, proxy policy, and checksum policy outside the summary.

See the [Go reference contract](../reference/steps/go.md#module-cache-integrity-and-privacy) and [capability index](../reference/capabilities.md).
