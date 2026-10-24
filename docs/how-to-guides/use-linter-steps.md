# Use linter workflow steps

`lintProjectStep` runs a non-mutating check and stores a normalized `LintResult` in `linterResult`. It detects ESLint, Biome, Prettier, or ktlint configuration from the project. If more than one is configured, specify `tool` explicitly (`eslint`, `biome`, `prettier`, or `ktlint`) so the workflow's choice is deterministic.

ESLint, Biome, and Prettier run through `npm exec --offline` to prevent implicit network installs; ktlint runs the installed `ktlint` executable. Install the selected tool in the project or on `PATH` before running the workflow. The default timeout is 30 seconds and the maximum is five minutes. No fix/write mode is used.
