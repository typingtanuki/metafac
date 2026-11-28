---

id: "parse-coverage-evidence"
title: "Parse source-bound LCOV coverage evidence"
revision: 2
trailingNewlines: 1
description: "How-to for Parse source-bound LCOV coverage evidence; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Parse source-bound LCOV coverage evidence

Rust exposes this operation as `metafac::coverage_evidence::parse_coverage_evidence`. Supply `CoverageEvidenceOptions` with the repository path, repository-relative LCOV report path, expected `source_fingerprint`, and optional changed-line map. Capture the fingerprint with `metafac::source_snapshot::working_tree_fingerprint` before parsing.

```rust
use metafac::coverage_evidence::{parse_coverage_evidence, CoverageEvidenceOptions};
use metafac::source_snapshot::working_tree_fingerprint;
use std::collections::BTreeMap;
use std::path::Path;

fn coverage(root: &Path) -> Result<(), String> {
    let fingerprint = working_tree_fingerprint(root)?;
    let options = CoverageEvidenceOptions {
        repository_path: root.to_string_lossy().into_owned(),
        report_path: "coverage/lcov.info".into(),
        source_fingerprint: fingerprint,
        changed_lines: Some(BTreeMap::new()),
    };
    let evidence = parse_coverage_evidence(&options)?;
    // evidence includes source fingerprint, report SHA-256, scope, and metrics.
    let _ = evidence;
    Ok(())
}
```

The report must resolve to a regular repository-contained file no larger than 64 MiB. LCOV source paths and line data are validated; stale fingerprints, report changes during parsing, and missing changed-line records return errors. This produces bound coverage evidence, not a claim that the source or report is trusted.
