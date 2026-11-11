# Use linter workflow steps

**Use this guide when:** a workflow needs a non-mutating lint check for a project's configured tools.

## Select and run

`runLinter(options, runtime?)` is the directly callable operation and returns a normalized `LintResult`. The workflow adapter `lintProjectStep` stores it in `linterResult`. Supported tools are ESLint, Biome, Prettier, and ktlint. For a standalone step, specify `tool` explicitly if multiple tools are configured. Import the step from `metafac/workflow/steps/code/linters`.

ESLint, Biome, and Prettier run through `npm exec --offline` to avoid implicit network installs; ktlint runs the installed `ktlint` executable. Install tools in the project or on `PATH` before execution. The default timeout is 30 seconds; the maximum is five minutes. No fix or write mode is used.

Lint output is streamed to a retained temporary log. `runLinter` returns `outputFile` and `lineCount` with a concise summary; the workflow adapter surfaces the path and bounded, sanitized failure diagnostics. Inspect the log only when more detail is needed.

## Handle results

A nonzero tool exit is a failed result. Add a gate or conditional graph route if failure must block the next step. Missing tools, invalid timeouts, or ambiguous standalone detection fail explicitly. Use a fake command in tests; [`test/linters.test.ts`](../../test/linters.test.ts) covers detection, invocation, and failure handling.
