# Create a source-bound reviewer evidence bundle

`createReviewerEvidenceBundle` builds a concise Markdown summary linked to an HTTPS pull request, exact source revision, and caller-provided source fingerprint. The caller declares expected checks and artifacts; evidence with another fingerprint is marked stale, absent expected items are marked missing, and artifact digests are shown only when their source matches. Failures and unresolved risks remain explicit.

```ts
import { createReviewerEvidenceBundle } from "metafac/workflow/reviewer-evidence";

const bundle = createReviewerEvidenceBundle({
  pullRequestUrl,
  sourceRevision: commitSha,
  sourceFingerprint,
  expectedChecks: ["unit-tests", "lint"],
  checks: [
    { name: "unit-tests", status: "passed", sourceFingerprint },
    { name: "lint", status: "failed", sourceFingerprint },
  ],
  expectedArtifacts: ["app.apk"],
  artifacts: [{ name: "app.apk", digest: apkSha256, sourceFingerprint }],
  failures: [],
  unresolvedRisks: ["Publisher identity requires human review"],
});
```

This is a report formatter, not evidence collection, signature verification, attestation, or PR mutation. The host must ensure the changed-path/check/artifact lists are complete, calculate fingerprints and digests from trusted sources, and ensure the revision matches the pull request. A matching fingerprint binds records only if the caller established that mapping correctly; no claim is made about artifact correctness or publisher trust.
