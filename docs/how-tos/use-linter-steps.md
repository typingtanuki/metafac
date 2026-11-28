---

id: "use-linter-steps"
title: "Run a linter operation"
revision: 2
trailingNewlines: 1
description: "How-to for Run a linter operation; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Run a linter operation

`metafac::linters::run_linter` returns a normalized `LintResult` for an explicitly selected or uniquely detected linter. Supported tools are ESLint, Biome, Prettier, and ktlint. ESLint, Biome, and Prettier run through `npm exec --offline`; ktlint runs the installed `ktlint` executable. Install tools in the project or on `PATH` before execution.

The default timeout is 30 seconds and the maximum is five minutes. The operation does not enable fix/write mode. Lint output is streamed to a retained temporary log; the result includes its path and line count with a concise summary. A nonzero tool exit is a failed result. Missing tools, invalid timeouts, or ambiguous standalone detection fail explicitly.

For workflow composition, call `run_linter` from a caller-owned `WorkflowAction` or evaluate the result in a caller-owned `WorkflowCheck`. The Rust crate does not provide the TypeScript `lintProjectStep` adapter. A caller-owned gate or conditional route can block later work based on the result.
