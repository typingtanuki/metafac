---

id: "create-reviewer-evidence"
title: "Create a source-bound reviewer evidence bundle"
revision: 2
trailingNewlines: 1
description: "How-to for Create a source-bound reviewer evidence bundle; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Create a source-bound reviewer evidence bundle

`metafac::workflow_reviewer_evidence::create_reviewer_evidence_bundle` builds reviewer-facing Markdown tied to a pull-request URL, source revision, and caller-provided source fingerprint. The caller declares expected checks and artifacts; mismatched fingerprints are stale, absent expected items are missing, and artifact digests are shown only when their source matches.

```rust
use metafac::workflow_reviewer_evidence::{
    create_reviewer_evidence_bundle, ArtifactEvidence, CheckEvidence, CheckResultStatus,
    ReviewerEvidenceInput,
};

let input = ReviewerEvidenceInput {
    pull_request_url: "https://github.com/acme/service/pull/42".into(),
    source_revision: commit_sha.into(),
    source_fingerprint: fingerprint.into(),
    checks: vec![CheckEvidence {
        name: "unit-tests".into(),
        status: CheckResultStatus::Passed,
        source_fingerprint: fingerprint.into(),
    }],
    expected_checks: vec!["unit-tests".into(), "lint".into()],
    expected_artifacts: vec!["app.apk".into()],
    artifacts: vec![ArtifactEvidence {
        name: "app.apk".into(),
        digest: apk_sha256.into(),
        source_fingerprint: fingerprint.into(),
    }],
    failures: vec![],
    unresolved_risks: vec!["Publisher identity requires human review".into()],
};
let bundle = create_reviewer_evidence_bundle(&input)?;
println!("{}", bundle.markdown);
```

This is a report formatter, not evidence collection, signature verification, attestation, or PR mutation. The caller must ensure lists are complete, calculate fingerprints and digests from trusted sources, and confirm the revision matches the pull request. Matching fingerprints bind records only if the caller established that mapping correctly. These are direct operations, not workflow-step adapters.
