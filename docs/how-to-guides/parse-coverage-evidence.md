# Parse source-bound LCOV coverage evidence

`parseCoverageEvidence(options)` from `metafac/integrations/coverage-evidence` parses one explicit LCOV report inside the repository. Pass the source fingerprint captured for the test run. The result records the report SHA-256, source fingerprint, covered-file scope, line-total metric, and covered/total/percentage counts. Optional changed-line maps yield a distinct changed-line metric; every selected changed line must exist in the report.

The operation rejects stale source, malformed/duplicate line records, missing changed-line evidence, and report paths outside the repository. It does not run tests, establish report authenticity, or impose a threshold. Thresholds and changed-line selection are caller-owned policy. A zero-line report returns 0% rather than claiming 100% coverage.
