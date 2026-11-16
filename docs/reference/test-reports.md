# Structured test report parsing

`parseTestReports(options)` from `metafac/integrations/test-reports` reads caller-selected report files and returns aggregate counts, durations, bounded failure details, report paths, filters, and scope. It supports `junit-xml`, `trx`, and Go's `go-test-json` event format. Each report selection declares its format explicitly:

```ts
import { parseTestReports } from "metafac/integrations/test-reports";

const result = await parseTestReports({
  reports: [
    { path: "build/test-results/jvmTest/TEST-Sample.xml", format: "junit-xml" },
    { path: "TestResults/run.trx", format: "trx" },
  ],
  filters: ["name~Sample"],
  scope: { target: "JVM", configuration: "Release" },
});
```

The result includes `testCount`, `executedTestCount`, `passedTestCount`, `failedTestCount`, `errorTestCount`, `skippedTestCount`, `failureCount`, and total `durationMs`. `executedTestCount` is always present, including zero when all reported tests were skipped or no tests ran. `failures` identify test names and logical paths, with source file paths when the report contains them. `reportFailures` preserves package-level Go failures that have no test-case event. Full test-case lists are not retained; failure details are capped at 200 and each message at 16 KiB.

`filters` and `scope` are caller-supplied context and are copied into the result; the parser does not verify that reports were produced with those filters or scope. The parser only reads reports; it does not run tests, infer command success, or authorize a workflow gate. Combine the parsed report with the test command's exit code and selected scope.

Report paths are canonicalized, must be regular files, and must be unique. Files larger than 256 MiB, malformed reports, and XML documents containing a DTD are rejected. Parsing uses a streaming XML parser for JUnit/TRX and streams Go JSON events; reports are never evaluated as code.
