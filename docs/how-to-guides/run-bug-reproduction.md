# Reproduce a reported bug before implementation

`runBugReproduction` runs an explicit command/argument array with a bounded timeout, without a shell. The caller supplies a minimal probe file and the expected failure signature. Results bind a probe SHA-256 and working-tree fingerprint to the run, retain the output reference, and report `reproduced`, `not-reproduced`, `blocked`, or `invalidated`.

```ts
import { runBugReproduction } from "metafac/workflow/bug-reproduction";

const result = await runBugReproduction({
  repositoryPath,
  probePath: "test/reproduction.test.ts",
  executable: "node",
  args: ["--test", "test/reproduction.test.ts"],
  expectedFailure: "expected value to be 42",
  timeoutMs: 30_000,
});
if (result.outcome !== "reproduced") requestReproductionReview(result);
```

A nonzero exit alone is not proof: the expected literal must occur in captured output. A timeout/launch failure is blocked; changed source or probe bytes invalidate the evidence. Passing or mismatched failures are routed for human review rather than auto-fixed. The caller authors and reviews the probe, authorizes the command and environment, ensures the failure signature accurately represents the report, and retains the probe/output. This helper does not synthesize a minimal test, sandbox the command, or change source; use an isolated workspace for untrusted project code.
