---

id: "use-issue-triage"
title: "Suggest issue categories and duplicates"
revision: 2
trailingNewlines: 1
description: "How-to for Suggest issue categories and duplicates; documents the relevant operation and its use boundaries."
quadrant: how_to
---

# Suggest issue categories and duplicates

`metafac::workflow_issue_triage::suggest_issue_triage` applies explicit keyword rules and token-set similarity to caller-supplied issue text:

```rust
use metafac::workflow_issue_triage::{
    suggest_issue_triage, IssueRecord, IssueTriageOptions,
};

let issue = IssueRecord {
    id: "new".into(),
    title: "Crash during export".into(),
    body: "Export fails on Android".into(),
};
let suggestion = suggest_issue_triage(&issue, &existing_issues, IssueTriageOptions {
    duplicate_threshold: 0.3,
    low_confidence_threshold: 0.6,
})?;
if suggestion.requires_human_review {
    request_issue_review(&suggestion);
}
```

The deterministic heuristic is not an LLM assessment, semantic duplicate detector, or issue-tracker adapter. Supply an authorized, relevant candidate set; it neither fetches nor mutates issues. Similarity is Jaccard overlap of normalized terms, so synonyms and paraphrases may be missed. Low-confidence results need review, and `closure_authorized` is always false; duplicate closure requires separate host policy and human decision. This is a direct operation, not a workflow-step adapter.
