---

id: "use-review-risk-policy"
title: "Choose review depth from change risk"
revision: 2
trailingNewlines: 1
description: "How-to for Choose review depth from change risk; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Choose review depth from change risk

`metafac::workflow_review_risk::classify_review_risk` scores repository-relative changed paths against API, dependency, security, and release patterns. It returns matched categories, explanations, score, and review depth; it never authorizes merge.

```rust
use metafac::workflow_review_risk::{classify_review_risk, ReviewRiskPolicy};

let changed_files = vec!["rust/src/lib.rs".to_owned()];
let risk = classify_review_risk(
    &changed_files,
    ReviewRiskPolicy { elevated_at: Some(2), deep_at: Some(5) },
)?;
println!("{:?}: {:?}", risk.depth, risk.explanations);
```

Only supplied paths are considered; the function cannot prove the diff complete, assess semantic impact, or infer hidden risk. Keep thresholds in reviewed host policy, combine results with manual evidence, and never map risk scores to merge permission. Empty or unmatched paths receive standard review; malformed/absolute paths and invalid threshold ordering are rejected.

Each category contributes two points for API/dependency and three for security/release, counted once per change set. Defaults are elevated at 2 and deep at 5. This is a direct classification operation, not a workflow-step adapter.
